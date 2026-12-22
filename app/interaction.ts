// Never derive a target from a label, test ID, request, or error. They may
// contain a person's name, message text or a local path.
export type InteractionTarget = "action" | "send" | "stop" | "reconnect" | "reply" | "settings" | "search"
  | "add" | "collapse" | "github" | "agent" | "profile" | "edit" | "channel"
  | "permission" | "approval" | "engine" | "task" | "tab" | "snapshot" | "attach" | "hit";
export type TracePress = (target: InteractionTarget, run: () => void) => void;
type Reason = "ready" | "refresh" | "sending" | "empty" | "setup" | "loading";
type Stage = "availability" | "replyAvailability" | "press" | "return" | "throw" | "frame" | "state" | "blocked" | "failed" | "stale";
type Sink = (stage: Stage, detail: InteractionTarget | Reason, ms: number) => void;

export function createInteraction(sink?: Sink) {
  function record(stage: Stage, detail: InteractionTarget | Reason, start?: number) {
    if (!sink) return;
    try {
      sink(stage, detail, start === undefined ? 0 : Math.min(0xffffffff, Math.max(0, Math.round(performance.now() - start))));
    } catch {
      // A diagnostic failure must not prevent an action or mask its error.
    }
  }

  // A frame callback proves NSH advanced, not that pixels reached the screen.
  function nextFrame(target: InteractionTarget, start: number) {
    try {
      requestAnimationFrame(() => record("frame", target, start));
    } catch {
      // Some hosts may no longer have a window to schedule a frame on.
    }
  }

  function press(target: InteractionTarget, run: () => void) {
    if (!sink) return run();
    const start = performance.now();
    record("press", target);
    try {
      run();
    } catch (error) {
      record("throw", target, start);
      throw error;
    }
    // Only the synchronous part of the handler has returned. The native
    // request and the resulting state change are separate milestones.
    record("return", target, start);
    nextFrame(target, start);
  }

  function applied(target: InteractionTarget) {
    if (!sink) return;
    record("state", target);
    nextFrame(target, performance.now());
  }

  return { record, press, applied };
}
