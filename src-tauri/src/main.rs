// jdraw desktop: a native window around the jdraw canvas.
//
// On launch it reuses a jdraw server already listening on JDRAW_PORT (default
// 4747), e.g. one an agent started, or starts the bundled one with the bundled
// Node. A server the app started is stopped when the app quits.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod updater;

use std::fs::{self, OpenOptions};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::webview::NewWindowResponse;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

struct Server(Mutex<Option<Child>>);

fn port() -> u16 {
    std::env::var("JDRAW_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(4747)
}

fn listening(port: u16) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

fn data_dir() -> PathBuf {
    std::env::var_os("JDRAW_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".jdraw"))
}

fn home() -> PathBuf {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default()
}

/// Apps opened from Finder get a bare PATH, so agent CLIs (claude, codex, pi)
/// wouldn't be found. Ask the user's login shell for the PATH they really use.
#[cfg(unix)]
fn user_path() -> Option<String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let out = Command::new(shell)
        .args(["-ilc", "printf '__JDRAW_PATH__%s__JDRAW_PATH__' \"$PATH\""])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let s = String::from_utf8_lossy(&out.stdout);
    let start = s.find("__JDRAW_PATH__")? + "__JDRAW_PATH__".len();
    let end = start + s[start..].find("__JDRAW_PATH__")?;
    Some(s[start..end].to_string()).filter(|p| !p.is_empty())
}

#[cfg(not(unix))]
fn user_path() -> Option<String> {
    None
}

fn start_server(app: &tauri::AppHandle, port: u16) -> Result<Child, String> {
    let res = app.path().resource_dir().map_err(|e| e.to_string())?;
    let root = res.join("app");
    let exe_dir = std::env::current_exe().map_err(|e| e.to_string())?.parent().unwrap().to_path_buf();
    let node = exe_dir.join(if cfg!(windows) { "node.exe" } else { "node" });
    if !node.exists() {
        return Err(format!("Bundled Node not found at {}", node.display()));
    }
    let data = data_dir();
    let _ = fs::create_dir_all(&data);
    let log = OpenOptions::new().create(true).append(true).open(data.join("server.log")).map_err(|e| e.to_string())?;
    let mut cmd = Command::new(node);
    cmd.arg(root.join("server.mjs"))
        .current_dir(&root)
        .env("JDRAW_PORT", port.to_string())
        .stdin(Stdio::null())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log);
    if let Some(path) = user_path() {
        cmd.env("PATH", path);
    }
    cmd.spawn().map_err(|e| format!("Could not start the jdraw server: {e}"))
}

fn stop_server(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<Server>() else { return };
    let Some(mut child) = state.0.lock().unwrap().take() else { return };
    // Ask politely first so the server can flush boards to disk.
    #[cfg(unix)]
    unsafe {
        libc::kill(child.id() as i32, libc::SIGTERM);
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            return;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
}

fn show_error(win: &WebviewWindow, msg: &str) {
    let js = format!(
        "document.getElementById('msg').textContent='jdraw could not start.';document.getElementById('err').textContent={};",
        serde_json_string(msg)
    );
    let _ = win.eval(&js);
}

fn serde_json_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn open_external(url: &str) {
    #[cfg(target_os = "macos")]
    let _ = Command::new("open").arg(url).spawn();
    #[cfg(target_os = "linux")]
    let _ = Command::new("xdg-open").arg(url).spawn();
    #[cfg(windows)]
    let _ = Command::new("cmd").args(["/C", "start", "", url]).spawn();
}

fn main() {
    let builder = tauri::Builder::default()
        .manage(Server(Mutex::new(None)));
    #[cfg(target_os = "macos")]
    let builder = builder
        .manage(updater::Updater::default())
        .invoke_handler(tauri::generate_handler![
            updater::check_update,
            updater::download_update,
            updater::install_update
        ])
        .on_menu_event(updater::on_menu_event);

    let app = builder
        .setup(|app| {
            let port = port();
            let board_download_origin = format!("blob:http://localhost:{port}/");
            #[cfg(target_os = "macos")]
            {
                updater::allow_canvas_commands(app.handle(), port)?;
                updater::add_menu_item(app)?;
                thread::spawn(updater::clean_stale_stages);
            }
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("jdraw")
                .inner_size(1440.0, 900.0)
                .min_inner_size(640.0, 480.0)
                .on_download(move |_webview, event| match event {
                    tauri::webview::DownloadEvent::Requested { url, .. } => {
                        url.as_str().starts_with(&board_download_origin)
                    }
                    _ => true,
                })
                // Links and "open in new tab" go to the default browser.
                .on_new_window(|url, _features| {
                    open_external(url.as_str());
                    NewWindowResponse::Deny
                });
            #[cfg(target_os = "macos")]
            let win = win.initialization_script(format!(
                "if (location.origin === 'http://localhost:{port}') {{ window.__JDRAW_DESKTOP_VERSION__ = '{}'; window.__JDRAW_AUTO_UPDATE_CHECKS__ = {}; }}",
                app.package_info().version,
                std::env::var("JDRAW_DISABLE_UPDATER").ok().as_deref() != Some("1")
            ));
            let win = win.build()?;

            let handle = app.handle().clone();
            thread::spawn(move || {
                if !listening(port) {
                    match start_server(&handle, port) {
                        Ok(child) => *handle.state::<Server>().0.lock().unwrap() = Some(child),
                        Err(e) => return show_error(&win, &e),
                    }
                }
                let deadline = Instant::now() + Duration::from_secs(20);
                while !listening(port) {
                    if Instant::now() > deadline {
                        let log = data_dir().join("server.log");
                        return show_error(&win, &format!("The server did not answer on port {port}. See {}", log.display()));
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                let url = url::Url::parse(&format!("http://localhost:{port}/")).unwrap();
                let _ = win.navigate(url);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building jdraw");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            stop_server(handle);
            #[cfg(target_os = "macos")]
            updater::install_on_quit(handle);
        }
    });
}
