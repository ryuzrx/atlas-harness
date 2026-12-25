//! Atlas IDE. A small native window around the Atlas engine, which only listens on this computer.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod dialogs;
mod engine;

use engine::{Engine, Parts};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_notification::NotificationExt;

#[derive(Default)]
struct Shell {
    engine: Mutex<Option<Engine>>,
    port: AtomicU16,
    unsaved: AtomicBool,
    asking: AtomicBool,
    quitting: AtomicBool,
}

fn is_web(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

/// The window stays on this computer: Atlas itself, and the user's own app in the preview.
fn stays(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "about" | "blob" => true,
        "http" => matches!(url.host_str(), Some("127.0.0.1" | "tauri.localhost")),
        _ => false,
    }
}

fn open_outside(url: &str) {
    if Url::parse(url).is_ok_and(|u| is_web(&u)) {
        let _ = tauri_plugin_opener::open_url(url, None::<&str>);
    }
}

fn picture(path: &std::path::Path) -> Value {
    use base64::Engine as _;
    let kind = match path.extension().and_then(|e| e.to_str()).map(str::to_lowercase).as_deref() {
        Some("png") => "png",
        Some("jpg" | "jpeg") => "jpeg",
        Some("webp") => "webp",
        _ => return json!({"error": "Choose a PNG, JPEG or WebP picture."}),
    };
    match std::fs::read(path) {
        Ok(b) if b.len() <= 1_000_000 => json!(format!("data:image/{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(b))),
        Ok(_) => json!({"error": "Choose a picture smaller than 1 MB."}),
        Err(e) => json!({"error": e.to_string()}),
    }
}

/// Everything the page may ask the window to do. Only the page served by our own engine can call
/// this: `allow_page` gives the permission to that exact port, so an app in the preview has none.
#[tauri::command]
async fn native(window: WebviewWindow, kind: String, data: Value) -> Value {
    let text = |key: &str| data[key].as_str().unwrap_or_default().to_string();
    match kind.as_str() {
        "drag" => drop(window.start_dragging()),
        "zoom" => drop(if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() }),
        "pageZoom" => {
            if let Some(v) = data["value"].as_f64().filter(|v| (0.5..=2.0).contains(v)) {
                let _ = window.set_zoom(v);
            }
        }
        "unsaved" => window.state::<Shell>().unsaved.store(data["on"].as_bool().unwrap_or(false), Ordering::Relaxed),
        "quit" => {
            window.state::<Shell>().asking.store(false, Ordering::Relaxed);
            if data["yes"].as_bool() == Some(true) {
                leave(window.app_handle());
            }
        }
        "openURL" | "browser" => open_outside(&text("url")),
        "reveal" => drop(tauri_plugin_opener::reveal_item_in_dir(text("path"))),
        "notify" => drop(window.app_handle().notification().builder().title(text("title")).body(text("body")).show()),
        "pickFolder" => {
            let title = data["message"].as_str().unwrap_or("Choose a project folder").to_string();
            let picked = rfd::AsyncFileDialog::new().set_parent(&window).set_title(title).pick_folder().await;
            return json!(picked.map(|f| f.path().to_string_lossy().into_owned()));
        }
        "pickImage" => {
            let picked = rfd::AsyncFileDialog::new().set_parent(&window).add_filter("Pictures", &["png", "jpg", "jpeg", "webp"]).pick_file().await;
            return picked.map_or(Value::Null, |f| picture(f.path()));
        }
        "computer" => return json!({"error": "Computer use works in the main Atlas app, not in Atlas IDE."}),
        _ => return Value::Null,
    }
    json!(true)
}

fn allow_page(app: &AppHandle, port: u16) -> tauri::Result<()> {
    app.add_capability(CapabilityBuilder::new("page").local(false).remote(format!("http://127.0.0.1:{port}/*")).window("main").permission("allow-native"))
}

/// Show a message over the window, then run `then` with the button that was pressed.
fn ask(app: &AppHandle, dialog: rfd::AsyncMessageDialog, then: impl FnOnce(&AppHandle, rfd::MessageDialogResult) + Send + 'static) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let dialog = match handle.get_webview_window("main") {
            Some(w) => dialog.set_parent(&w),
            None => dialog,
        };
        let answer = dialog.show();
        tauri::async_runtime::spawn(async move { then(&handle, answer.await) });
    });
}

fn fail(app: &AppHandle, title: &str, detail: &str) {
    let dialog = rfd::AsyncMessageDialog::new().set_level(rfd::MessageLevel::Error).set_title(title).set_description(detail);
    ask(app, dialog, |app, _| {
        app.state::<Shell>().quitting.store(true, Ordering::Relaxed);
        app.exit(1);
    });
}

fn start(app: AppHandle) {
    let data = match app.path().app_data_dir() {
        Ok(d) => std::env::var_os("ATLAS_DATA_DIR").map_or(d, Into::into),
        Err(e) => return fail(&app, "Atlas IDE couldn't start", &e.to_string()),
    };
    let parts = Parts::find(&app.path().resource_dir().unwrap_or_default());
    let engine = match Engine::start(&parts, &data) {
        Ok(e) => e,
        Err(e) => return fail(&app, "Atlas IDE couldn't start", &e),
    };
    let (port, url, log) = (engine.port, engine.url(), engine.log.clone());
    let shell = app.state::<Shell>();
    shell.port.store(port, Ordering::Relaxed);
    *shell.engine.lock().unwrap() = Some(engine);
    let shown = allow_page(&app, port).and_then(|_| app.get_webview_window("main").map_or(Ok(()), |w| w.navigate(url.parse().expect("our own address"))));
    if let Err(e) = shown {
        return fail(&app, "Atlas IDE couldn't start", &e.to_string());
    }
    loop {
        std::thread::sleep(Duration::from_secs(1));
        if shell.quitting.load(Ordering::Relaxed) {
            return;
        }
        let gone = shell.engine.lock().unwrap().as_mut().and_then(Engine::stopped);
        if let Some(code) = gone {
            return fail(&app, "Atlas IDE's engine stopped", &format!("{code}\n\n{}", engine::tail(&log)));
        }
    }
}

fn leave(app: &AppHandle) {
    app.state::<Shell>().quitting.store(true, Ordering::Relaxed);
    app.exit(0);
}

/// Quit, but let the page ask first if a file isn't saved. It answers with `quit`.
fn quit(app: &AppHandle) {
    let shell = app.state::<Shell>();
    match app.get_webview_window("main") {
        Some(w) if shell.unsaved.load(Ordering::Relaxed) && !shell.quitting.load(Ordering::Relaxed) => {
            if !shell.asking.swap(true, Ordering::Relaxed) {
                let _ = w.eval("window.__atlasQuit()");
            }
        }
        _ => leave(app),
    }
}

/// Like the standard menu, but without Close Window: that shortcut closes a tab here.
#[cfg(target_os = "macos")]
fn menu(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    let quit_item = MenuItemBuilder::with_id("quit", "Quit Atlas IDE").accelerator("Cmd+Q").build(app)?;
    let own = SubmenuBuilder::new(app, "Atlas IDE").about(None).separator().hide().hide_others().show_all().separator().item(&quit_item).build()?;
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().fullscreen().build()?;
    app.set_menu(MenuBuilder::new(app).items(&[&own, &edit, &window]).build()?)?;
    app.on_menu_event(|app, e| if e.id() == "quit" { quit(app) });
    Ok(())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .manage(Shell::default())
        .invoke_handler(tauri::generate_handler![native])
        .setup(|app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Atlas IDE").inner_size(1440.0, 900.0).min_inner_size(900.0, 560.0).center()
                .background_color(tauri::window::Color(0, 0, 0, 255))
                .initialization_script(include_str!("page.js"))
                .on_navigation(|url| {
                    if !stays(url) {
                        open_outside(url.as_str());
                    }
                    stays(url)
                })
                .on_new_window(|url, _| {
                    open_outside(url.as_str());
                    tauri::webview::NewWindowResponse::Deny
                });
            #[cfg(target_os = "macos")]
            let window = window.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).traffic_light_position(tauri::LogicalPosition::new(14.0, 18.0));
            let window = window.build()?;
            #[cfg(target_os = "macos")]
            window.with_webview(|w| dialogs::install(w.inner()))?;
            #[cfg(not(target_os = "macos"))]
            let _ = window;
            #[cfg(target_os = "macos")]
            menu(app.handle())?;
            let handle = app.handle().clone();
            std::thread::spawn(move || start(handle));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                quit(window.app_handle());
            }
        })
        .build(tauri::generate_context!())
        .expect("Atlas IDE couldn't start");
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<Shell>().quitting.store(true, Ordering::Relaxed);
            if let Some(mut engine) = app.state::<Shell>().engine.lock().unwrap().take() {
                engine.stop();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_this_computer_opens_in_the_window() {
        let ok = |u: &str| stays(&Url::parse(u).unwrap());
        assert!(ok("http://127.0.0.1:4321/#token=x"));
        assert!(ok("tauri://localhost/"));
        for bad in ["https://example.com/", "http://127.0.0.1.example.com/", "file:///etc/passwd", "http://10.0.0.2/", "data:text/html,hi", "javascript:alert(1)"] {
            assert!(!ok(bad), "{bad}");
        }
    }
}
