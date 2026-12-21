//! A WebView with security configuration nsh's generic WebView does not expose.
use block2::Block;
use nsh_platform_macos::{
    ComponentContext, NativeComponent,
    objc2::{
        DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
        rc::{Allocated, Retained},
        runtime::{AnyClass, AnyObject, Bool},
        sel,
    },
    objc2_app_kit::NSView,
    objc2_foundation::{NSObject, NSObjectProtocol, NSRect, NSString, NSURL},
};
use serde_json::{Value, json};
use std::rc::Rc;

#[link(name = "WebKit", kind = "framework")]
unsafe extern "C" {}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = ComponentContext]
    #[name = "JelliGenUIHandler"]
    struct Handler;
    unsafe impl NSObjectProtocol for Handler {}
    impl Handler {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn receive(&self, _controller: &AnyObject, message: &AnyObject) {
            // SAFETY: WebKit supplies WKScriptMessage and WKFrameInfo here.
            unsafe {
                let frame: Retained<AnyObject> = msg_send![message, frameInfo];
                let main: Bool = msg_send![&frame, isMainFrame];
                if !main.as_bool() { return; }
                let body: Retained<AnyObject> = msg_send![message, body];
                let is_string: Bool = msg_send![&body, isKindOfClass: AnyClass::get(c"NSString").unwrap()];
                if !is_string.as_bool() { return; }
                let text: Retained<NSString> = msg_send![&body, description];
                let text = text.to_string();
                if text.len() <= 32768 { self.ivars().emit("message", json!({"data":text})); }
            }
        }
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn navigate(&self, _web: &AnyObject, action: &AnyObject, decide: &Block<dyn Fn(isize)>) {
            // SAFETY: WKNavigationAction's request and optional target frame.
            let allowed = unsafe {
                let target: Option<Retained<AnyObject>> = msg_send![action, targetFrame];
                let request: Retained<AnyObject> = msg_send![action, request];
                let url: Option<Retained<NSURL>> = msg_send![&request, URL];
                let url = url.and_then(|u| u.absoluteString()).map(|s| s.to_string()).unwrap_or_default();
                target.is_some() && matches!(url.as_str(), "about:blank" | "about:srcdoc")
            };
            decide.call((if allowed { 1 } else { 0 },));
        }
        #[unsafe(method(webView:didFinishNavigation:))]
        fn loaded(&self, _web: &AnyObject, _navigation: Option<&AnyObject>) {
            self.ivars().emit("load", json!({}));
        }
        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn failed(&self, _web: &AnyObject, _navigation: Option<&AnyObject>, _error: &AnyObject) {
            self.ivars().emit("error", json!({"message":"交互页面加载失败"}));
        }
        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn failed_start(&self, _web: &AnyObject, _navigation: Option<&AnyObject>, _error: &AnyObject) {
            self.ivars().emit("error", json!({"message":"交互页面无法加载"}));
        }
        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn terminated(&self, _web: &AnyObject) {
            self.ivars().emit("error", json!({"message":"页面进程已结束，请收起后重新打开"}));
        }
        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn files(&self, _web: &AnyObject, _parameters: &AnyObject, _frame: &AnyObject, complete: &Block<dyn Fn(*mut AnyObject)>) {
            complete.call((std::ptr::null_mut(),));
        }
    }
);

struct PageView {
    view: Retained<NSView>,
    web: Option<Retained<AnyObject>>,
    handler: Retained<Handler>,
}
impl PageView {
    fn new(context: ComponentContext) -> Self {
        let mtm = MainThreadMarker::new().expect("native components mount on the UI thread");
        let allocated = Handler::alloc(mtm).set_ivars(context);
        // SAFETY: NSObject initialization and documented WebKit configuration APIs.
        unsafe {
            let handler: Retained<Handler> = msg_send![super(allocated), init];
            let config: Retained<AnyObject> =
                msg_send![AnyClass::get(c"WKWebViewConfiguration").unwrap(), new];
            let preferences: Retained<AnyObject> = msg_send![&config, defaultWebpagePreferences];
            let supported: Bool =
                msg_send![&preferences, respondsToSelector: sel!(setLockdownModeEnabled:)];
            if !supported.as_bool() {
                return Self {
                    view: NSView::initWithFrame(NSView::alloc(mtm), NSRect::ZERO),
                    web: None,
                    handler,
                };
            }
            let _: () = msg_send![&preferences, setLockdownModeEnabled: Bool::YES];
            let store: Retained<AnyObject> = msg_send![
                AnyClass::get(c"WKWebsiteDataStore").unwrap(),
                nonPersistentDataStore
            ];
            let _: () = msg_send![&config, setWebsiteDataStore: &*store];
            let content: Retained<AnyObject> = msg_send![&config, userContentController];
            let _: () = msg_send![&content, addScriptMessageHandler: &*handler, name: &*NSString::from_str("genui")];
            let script_alloc: Allocated<AnyObject> =
                msg_send![AnyClass::get(c"WKUserScript").unwrap(), alloc];
            let script: Retained<AnyObject> = msg_send![script_alloc, initWithSource: &*NSString::from_str("window.nsh={postMessage:data=>window.webkit.messageHandlers.genui.postMessage(String(data))}"), injectionTime: 0isize, forMainFrameOnly: Bool::YES];
            let _: () = msg_send![&content, addUserScript: &*script];
            let allocated: Allocated<AnyObject> =
                msg_send![AnyClass::get(c"WKWebView").unwrap(), alloc];
            let web: Retained<AnyObject> =
                msg_send![allocated, initWithFrame: NSRect::ZERO, configuration: &*config];
            let _: () = msg_send![&web, setNavigationDelegate: &*handler];
            let _: () = msg_send![&web, setUIDelegate: &*handler];
            // WKWebView is an NSView. Retain the same object for the component container.
            let view: Retained<NSView> = msg_send![&web, self];
            Self {
                view,
                web: Some(web),
                handler,
            }
        }
    }
}
impl NativeComponent for PageView {
    fn view(&self) -> Retained<NSView> {
        self.view.clone()
    }
    fn set_prop(&mut self, name: &str, value: Option<&Value>) {
        if name != "html" {
            return;
        }
        let Some(web) = &self.web else {
            self.handler
                .ivars()
                .emit("error", json!({"message":"当前 WebKit 不支持所需隔离模式"}));
            return;
        };
        // SAFETY: Load only the app-built wrapper, with no local or remote base URL.
        unsafe {
            let _: Option<Retained<AnyObject>> = msg_send![web, loadHTMLString: &*NSString::from_str(value.and_then(Value::as_str).unwrap_or("")), baseURL: std::ptr::null::<NSURL>()];
        }
    }
}
impl Drop for PageView {
    fn drop(&mut self) {
        if let Some(web) = &self.web {
            // Break WebKit's retained handler reference and stop work before releasing the view.
            unsafe {
                let _: () = msg_send![web, stopLoading];
                let config: Retained<AnyObject> = msg_send![web, configuration];
                let content: Retained<AnyObject> = msg_send![&config, userContentController];
                let _: () = msg_send![&content, removeScriptMessageHandlerForName: &*NSString::from_str("genui")];
                let _: () = msg_send![web, setNavigationDelegate: std::ptr::null::<AnyObject>()];
                let _: () = msg_send![web, setUIDelegate: std::ptr::null::<AnyObject>()];
            }
        }
    }
}
pub fn register(components: &nsh_platform_macos::Components) {
    components.register(
        "jelli.genui",
        Rc::new(|context| Box::new(PageView::new(context))),
    );
}
