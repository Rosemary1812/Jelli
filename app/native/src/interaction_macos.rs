//! Process-local AppKit evidence. No input coordinates, keys, window titles or text.
use crate::diagnostics::{active, record};
use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::{MainThreadMarker, rc::Weak};
use objc2_app_kit::{NSEvent, NSEventMask, NSEventType, NSWindow, NSWindowDidUpdateNotification};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSProcessInfo};
use std::{
    cell::RefCell,
    ptr::NonNull,
    sync::{Once, mpsc},
    time::{Duration, Instant},
};

const STALL: Duration = Duration::from_secs(1);
const IDLE: Duration = Duration::from_secs(5);

struct PendingUpdate {
    window: Weak<NSWindow>,
    at: Instant,
    phase: &'static str,
}

thread_local! {
    static UPDATE: RefCell<Option<PendingUpdate>> = const { RefCell::new(None) };
}

/// Safe to call repeatedly, including off the main thread.
pub fn install() {
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        let (wake, clicks) = mpsc::sync_channel(1);
        if std::thread::Builder::new()
            .name("Jelli main queue probe".into())
            .spawn(move || watchdog(clicks))
            .is_err()
        {
            record("monitor", "noProbe", 0);
        }
        DispatchQueue::main().exec_async(move || {
            observe_updates();
            let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
                if active() {
                    // SAFETY: AppKit guarantees the event lives through the callback.
                    observe_mouse(unsafe { event.as_ref() });
                    let _ = wake.try_send(());
                }
                event.as_ptr()
            });
            let mask = NSEventMask::LeftMouseDown
                | NSEventMask::LeftMouseUp
                | NSEventMask::RightMouseDown
                | NSEventMask::RightMouseUp
                | NSEventMask::OtherMouseDown
                | NSEventMask::OtherMouseUp;
            // SAFETY: the handler never consumes or replaces an event. AppKit owns
            // the local monitor until removal, deliberately for this process's lifetime.
            let token =
                unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &handler) };
            record(
                "monitor",
                if token.is_some() {
                    "ready"
                } else {
                    "unavailable"
                },
                0,
            );
        });
    });
}

fn observe_mouse(event: &NSEvent) {
    let at = Instant::now();
    let (down, button) = match event.r#type() {
        NSEventType::LeftMouseDown => (true, "left"),
        NSEventType::LeftMouseUp => (false, "left"),
        NSEventType::RightMouseDown => (true, "right"),
        NSEventType::RightMouseUp => (false, "right"),
        NSEventType::OtherMouseDown => (true, "other"),
        _ => (false, "other"),
    };
    let phase = if down { "down" } else { "up" };
    let stage = if down { "mouseDown" } else { "mouseUp" };
    let now = NSProcessInfo::processInfo().systemUptime();
    match event_delay(now, event.timestamp()) {
        Some(ms) => record(stage, button, ms),
        None => record(stage, "untimed", 0),
    }
    let window = MainThreadMarker::new().and_then(|mtm| event.window(mtm));
    UPDATE.set(window.map(|window| PendingUpdate {
        window: Weak::from(&window),
        at,
        phase,
    }));
    // A subsequent main queue turn is a responsiveness signal. Nested event
    // loops can drain that queue before the original event handler returns.
    DispatchQueue::main().exec_async(move || {
        record("mainQueue", phase, at.elapsed().as_millis() as u64);
    });
}

fn observe_updates() {
    let handler = RcBlock::new(|notification: NonNull<NSNotification>| {
        let Some(pending) = UPDATE.take() else { return };
        if !active() || pending.at.elapsed() > Duration::from_secs(30) {
            return;
        }
        let Some(window) = pending.window.load() else {
            return;
        };
        // SAFETY: the notification is valid for this callback.
        let object = unsafe { notification.as_ref() }.object();
        if object
            .as_deref()
            .is_some_and(|obj| std::ptr::eq(obj, window.as_ref()))
        {
            // This is the next AppKit window update, not proof of GPU presentation.
            record(
                "windowUpdate",
                pending.phase,
                pending.at.elapsed().as_millis() as u64,
            );
        } else {
            UPDATE.set(Some(pending));
        }
    });
    // SAFETY: observer runs on the posting thread, captures no objects, and
    // only touches thread-local state. The notification center retains it.
    unsafe {
        let _ = NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSWindowDidUpdateNotification),
            None,
            None,
            &handler,
        );
    }
}

fn watchdog(clicks: mpsc::Receiver<()>) {
    let (reply, results) = mpsc::sync_channel(1);
    loop {
        if active() {
            let start = Instant::now();
            let tx = reply.clone();
            DispatchQueue::main().exec_async(move || {
                let _ = tx.try_send(start.elapsed());
            });
            match results.recv_timeout(STALL) {
                Ok(delay) if delay >= STALL => {
                    record("mainRecovered", "probe", delay.as_millis() as u64)
                }
                Ok(_) => {}
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    record("mainStall", "probe", start.elapsed().as_millis() as u64);
                    // One pending probe even for a permanently wedged run loop.
                    let Ok(delay) = results.recv() else { return };
                    record("mainRecovered", "probe", delay.as_millis() as u64);
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            }
        }
        if let Err(mpsc::RecvTimeoutError::Disconnected) = clicks.recv_timeout(IDLE) {
            return;
        }
    }
}

// Some synthetic events carry a constant timestamp or a different clock
// origin. Retain receipt, but don't claim hours of queueing. A long stall is
// still recorded independently by the main queue probe.
fn event_delay(now: f64, timestamp: f64) -> Option<u64> {
    let seconds = now - timestamp;
    (timestamp > 0.0 && (0.0..=60.0).contains(&seconds)).then(|| (seconds * 1000.).round() as u64)
}

#[test]
fn synthetic_clicks_do_not_report_uptime_as_delay() {
    assert_eq!(event_delay(156590., 0.605), None);
    assert_eq!(event_delay(15., 0.), None);
    assert_eq!(event_delay(15., 16.), None);
    assert_eq!(event_delay(15., 14.945), Some(55));
}
