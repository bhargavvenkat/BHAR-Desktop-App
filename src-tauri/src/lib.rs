use serde::{Deserialize, Serialize};
use std::fs;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .on_permission_request(|_webview, kind| {
            use tauri::webview::{PermissionKind, PermissionResponse};
            match kind {
                PermissionKind::Microphone | PermissionKind::Camera => PermissionResponse::Allow,
                _ => PermissionResponse::Default,
            }
        })
        .setup(|app| {
            let mut builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::App("index.html".into()),
            )
            .title("BHAR — Music Research")
            .inner_size(1280.0, 800.0)
            .min_inner_size(360.0, 500.0)
            .resizable(true)
            .center();

            #[cfg(target_os = "macos")]
            {
                builder = builder.with_webview_configuration(macos_webview_config());
            }

            #[allow(unused_variables)]
            let window = builder.build()?;

            // WebKitGTK disables getUserMedia unless media streams are turned on
            // in its settings. Tauri's permission handler alone is not enough.
            #[cfg(target_os = "linux")]
            {
                use webkit2gtk::{SettingsExt, WebViewExt};
                window.with_webview(|webview| {
                    if let Some(settings) = webview.inner().settings() {
                        settings.set_enable_media_stream(true);
                        settings.set_enable_webrtc(true);
                    }
                })?;
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            get_app_data_dir,
            save_settings,
            load_settings,
            open_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running BHAR");
}

#[cfg(target_os = "macos")]
fn macos_webview_config() -> objc2::rc::Retained<objc2_web_kit::WKWebViewConfiguration> {
    use objc2::MainThreadMarker;
    use objc2_foundation::{ns_string, NSNumber, NSObjectNSKeyValueCoding};
    use objc2_web_kit::WKWebViewConfiguration;

    let mtm = MainThreadMarker::new().expect("webview must be created on the main thread");
    let config = unsafe { WKWebViewConfiguration::new(mtm) };

    // WKWebView hides navigator.mediaDevices unless media capture is enabled on
    // its configuration. This is the same private switch Safari/WKWebView uses.
    let yes = NSNumber::numberWithBool(true);
    unsafe {
        config.setValue_forKey(Some(&yes), ns_string!("mediaCaptureEnabled"));
    }

    config
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! Welcome to BHAR.", name)
}

#[tauri::command]
fn get_app_data_dir(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

#[derive(Debug, Serialize, Deserialize, Default)]
struct AppSettings {
    lang: Option<String>,
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: AppSettings) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("settings.json");
    let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn load_settings(app: AppHandle) -> Result<AppSettings, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let path = dir.join("settings.json");
    if !path.exists() {
        return Ok(AppSettings::default());
    }
    let content = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let settings: AppSettings = serde_json::from_str(&content).map_err(|e| e.to_string())?;
    Ok(settings)
}

#[tauri::command]
async fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())?;
    Ok(())
}
