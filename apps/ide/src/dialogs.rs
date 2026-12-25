//! `alert` and `confirm` for the page. WebKit leaves both to the app on a Mac, and without this
//! every "Are you sure?" would quietly answer no.
use std::ffi::c_void;

use block2::Block;
use objc2::ffi::class_addMethod;
use objc2::runtime::{AnyObject, Bool, Imp, Sel};
use objc2::{sel, MainThreadMarker};
use objc2_app_kit::{NSAlert, NSAlertFirstButtonReturn};
use objc2_foundation::{ns_string, NSString};
use objc2_web_kit::WKWebView;

fn show(message: &NSString, cancel: bool) -> bool {
    let Some(main) = MainThreadMarker::new() else { return false };
    let alert = NSAlert::new(main);
    alert.setMessageText(message);
    alert.addButtonWithTitle(ns_string!("OK"));
    if cancel {
        alert.addButtonWithTitle(ns_string!("Cancel"));
    }
    alert.runModal() == NSAlertFirstButtonReturn
}

unsafe extern "C-unwind" fn alert(_: &AnyObject, _: Sel, _: &AnyObject, message: &NSString, _: &AnyObject, done: &Block<dyn Fn()>) {
    show(message, false);
    done.call(());
}

unsafe extern "C-unwind" fn confirm(_: &AnyObject, _: Sel, _: &AnyObject, message: &NSString, _: &AnyObject, done: &Block<dyn Fn(Bool)>) {
    done.call((Bool::new(show(message, true)),));
}

/// Add the two missing methods to the web view's delegate, then set it again so WebKit sees them.
pub fn install(webview: *mut c_void) {
    // SAFETY: Tauri passes its live WKWebView on the main thread. The signatures match WKUIDelegate:
    // (id self, SEL, WKWebView *, NSString *, WKFrameInfo *, block), returning nothing.
    unsafe {
        let Some(webview) = webview.cast::<WKWebView>().as_ref() else { return };
        let Some(delegate) = webview.UIDelegate() else { return };
        let object: &AnyObject = (*delegate).as_ref();
        let class = object.class() as *const _ as *mut _;
        let types = c"v@:@@@@?".as_ptr();
        let alert: Imp = std::mem::transmute(alert as unsafe extern "C-unwind" fn(_, _, _, _, _, _));
        let confirm: Imp = std::mem::transmute(confirm as unsafe extern "C-unwind" fn(_, _, _, _, _, _));
        class_addMethod(class, sel!(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:), alert, types);
        class_addMethod(class, sel!(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:), confirm, types);
        webview.setUIDelegate(None);
        webview.setUIDelegate(Some(&delegate));
    }
}
