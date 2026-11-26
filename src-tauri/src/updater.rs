//! Update the desktop bundle from the private GitHub Releases channel introduced in v0.2.1.
use std::collections::HashMap;
use std::ffi::CString;
use std::fs::File;
use std::io::{self, Write};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::ipc::CapabilityBuilder;
use tauri::menu::{Menu, MenuEvent, MenuItem, MenuItemKind};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};

const REPO: &str = "jabreeflor/jdraw";
const APP_NAME: &str = "jdraw.app";
const MANIFEST: &str = "latest.json";
const RELEASE_LIMIT: u64 = 4 * 1024 * 1024;
const ARCHIVE_LIMIT: u64 = 512 * 1024 * 1024;
const MENU_ID: &str = "check-updates";
const RESTART_LABEL: &str = "Restart & Update";

#[derive(Default)]
pub struct InstallInProgress(AtomicBool);

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    body: Option<String>,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    id: u64,
    name: String,
    digest: Option<String>,
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
    notes: Option<String>,
    platforms: HashMap<String, Platform>,
}

#[derive(Deserialize)]
struct Platform {
    asset: String,
    sha256: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    version: String,
    available: bool,
    changelog: String,
    release_url: String,
}

struct CheckedRelease {
    status: UpdateStatus,
    archive: Option<(u64, String)>,
}

pub fn allow_canvas_commands(app: &AppHandle, port: u16) -> tauri::Result<()> {
    app.add_capability(
        CapabilityBuilder::new("canvas-updates")
            .local(false)
            .webview("main")
            .remote(format!("http://localhost:{port}/*"))
            .permission("allow-check-update")
            .permission("allow-install-update"),
    )
}

pub fn add_menu_item(app: &tauri::App) -> tauri::Result<()> {
    let menu = Menu::default(app.handle())?;
    let check = MenuItem::with_id(
        app.handle(),
        MENU_ID,
        "Check for Updates…",
        true,
        None::<&str>,
    )?;
    if let Some(MenuItemKind::Submenu(section)) = menu.items()?.first() {
        section.insert(&check, 1)?;
    }
    app.set_menu(menu)?;
    Ok(())
}

pub fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    if event.id() != MENU_ID {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let result =
            github_token().and_then(|token| check_latest(&app.package_info().version, &token));
        match result {
            Ok(release) if release.status.available => {
                let notes: String = release.status.changelog.trim().chars().take(800).collect();
                let version = &release.status.version;
                let download = app
                    .dialog()
                    .message(format!("jdraw v{version} is available.\n\n{notes}"))
                    .title("Update available")
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        "Download Update".into(),
                        "Later".into(),
                    ))
                    .blocking_show();
                if download {
                    if let Err(error) = install(&app, version) {
                        show_message(&app, "Could not install update", &error);
                    }
                }
            }
            Ok(_) => show_message(
                &app,
                "jdraw is up to date",
                &format!("You’re using jdraw v{}.", app.package_info().version),
            ),
            Err(error) => show_message(&app, "Could not check for updates", &error),
        }
    });
}

fn show_message(app: &AppHandle, title: &str, message: &str) {
    app.dialog().message(message).title(title).show(|_| {});
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<UpdateStatus, String> {
    let current = app.package_info().version.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let token = github_token()?;
        Ok(check_latest(&current, &token)?.status)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || install(&app, &version))
        .await
        .map_err(|e| e.to_string())?
}

fn install(app: &AppHandle, version: &str) -> Result<bool, String> {
    let state = app.state::<InstallInProgress>();
    let busy = &state.0;
    busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
        .map_err(|_| "An update is already in progress.")?;
    let result = prepare_install(app, version);
    busy.store(false, Ordering::Release);
    result
}

fn version(value: &str) -> Result<Version, String> {
    Version::parse(value.strip_prefix('v').unwrap_or(value))
        .map_err(|_| "GitHub returned an invalid release version.".into())
}

fn platform() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "darwin-aarch64",
        _ => "darwin-x86_64",
    }
}

fn check_latest(current: &Version, token: &str) -> Result<CheckedRelease, String> {
    let release: Release =
        serde_json::from_slice(&github_get("releases/latest", token, false, None)?)
            .map_err(|_| "GitHub returned invalid release information.")?;
    let latest = version(&release.tag_name)?;
    let mut status = UpdateStatus {
        version: latest.to_string(),
        available: latest.cmp_precedence(current).is_gt(),
        changelog: release.body.unwrap_or_default(),
        release_url: format!(
            "https://github.com/{REPO}/releases/tag/{}",
            release.tag_name
        ),
    };
    if !status.available {
        return Ok(CheckedRelease {
            status,
            archive: None,
        });
    }

    let manifest_asset = release
        .assets
        .iter()
        .find(|a| a.name == MANIFEST)
        .ok_or("The latest release is missing its update manifest.")?;
    let bytes = github_get(&asset_api(manifest_asset.id), token, true, None)?;
    let manifest: Manifest = serde_json::from_slice(&bytes)
        .map_err(|_| "The latest release has an invalid update manifest.")?;
    if version(&manifest.version)? != latest {
        return Err("The update manifest version does not match its GitHub release.".into());
    }
    let entry = manifest
        .platforms
        .get(platform())
        .ok_or("The latest release has no update for this Mac.")?;
    let asset = release
        .assets
        .iter()
        .find(|a| a.name == entry.asset)
        .ok_or("The latest release is missing the macOS update archive.")?;
    let sha = entry.sha256.trim().to_ascii_lowercase();
    verify_manifest_digest(&sha, asset.digest.as_deref())?;
    if let Some(notes) = manifest.notes.filter(|n| !n.trim().is_empty()) {
        status.changelog = notes;
    }
    Ok(CheckedRelease {
        status,
        archive: Some((asset.id, sha)),
    })
}

fn verify_manifest_digest(sha: &str, github_digest: Option<&str>) -> Result<(), String> {
    if sha.len() != 64 || !sha.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("The update manifest has an invalid SHA-256 checksum.".into());
    }
    if github_digest
        .is_some_and(|published| !published.eq_ignore_ascii_case(&format!("sha256:{sha}")))
    {
        return Err("The update manifest checksum differs from GitHub's asset checksum.".into());
    }
    Ok(())
}

fn asset_api(id: u64) -> String {
    format!("releases/assets/{id}")
}

fn github_token() -> Result<String, String> {
    for key in ["JDRAW_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] {
        if let Ok(value) = std::env::var(key) {
            if let Some(token) = valid_token(&value) {
                return Ok(token);
            }
        }
    }
    for bin in ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "gh"] {
        if let Ok(output) = gh(bin).output() {
            if output.status.success() {
                if let Some(token) = valid_token(&String::from_utf8_lossy(&output.stdout)) {
                    return Ok(token);
                }
            }
        }
    }
    Err("Sign in with the GitHub CLI (gh auth login) using an account that can access jdraw, then check again.".into())
}

fn gh(bin: &str) -> Command {
    let mut command = Command::new(bin);
    command
        .args(["auth", "token", "--hostname", "github.com"])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    if bin == "gh" {
        if let Some(path) = crate::user_path() {
            command.env("PATH", path);
        }
    }
    command
}

fn valid_token(value: &str) -> Option<String> {
    let value = value.trim();
    (!value.is_empty()
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_'))
    .then(|| value.to_string())
}

fn github_get(
    endpoint: &str,
    token: &str,
    asset: bool,
    output: Option<&Path>,
) -> Result<Vec<u8>, String> {
    let accept = if asset {
        "application/octet-stream"
    } else {
        "application/vnd.github+json"
    };
    let (limit, timeout) = if output.is_some() {
        (ARCHIVE_LIMIT, "300")
    } else {
        (RELEASE_LIMIT, "20")
    };
    let mut command = Command::new("/usr/bin/curl");
    command
        .args([
            "--disable",
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--connect-timeout",
            "10",
            "--max-time",
            timeout,
            "--max-filesize",
            &limit.to_string(),
            "--config",
            "-",
        ])
        .arg(format!("https://api.github.com/repos/{REPO}/{endpoint}"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(path) = output {
        command.arg("--output").arg(path);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("Could not check GitHub Releases: {e}"))?;
    // Keep credentials out of argv and let curl drop them on redirects to the asset CDN.
    if let Some(mut stdin) = child.stdin.take() {
        let _ = write!(stdin, "header = \"Authorization: Bearer {token}\"\nheader = \"Accept: {accept}\"\nheader = \"X-GitHub-Api-Version: 2022-11-28\"\n");
    }
    let result = child
        .wait_with_output()
        .map_err(|e| format!("Could not check GitHub Releases: {e}"))?;
    if !result.status.success() {
        let message = String::from_utf8_lossy(&result.stderr);
        if ["401", "403", "404"]
            .iter()
            .any(|code| message.contains(&format!("error: {code}")))
        {
            return Err("GitHub denied access to the private release. Check your GitHub CLI login and repository access.".into());
        }
        return Err(format!(
            "Could not retrieve the GitHub release. {}",
            message.trim()
        ));
    }
    Ok(result.stdout)
}

fn prepare_install(app: &AppHandle, expected: &str) -> Result<bool, String> {
    let installed = current_app_bundle()?;
    let token = github_token()?;
    let release = check_latest(&app.package_info().version, &token)?;
    if release.status.version != expected {
        return Err("The latest release changed. Check for updates again.".into());
    }
    let (asset_id, expected_sha) = release.archive.ok_or("jdraw is already up to date.")?;
    let stage = tempfile::Builder::new()
        .prefix("jdraw-update-")
        .tempdir()
        .map_err(|e| format!("Could not prepare the update download: {e}"))?;
    let archive = stage.path().join("update.tar.gz");
    github_get(&asset_api(asset_id), &token, true, Some(&archive))?;
    if file_sha256(&archive).map_err(|e| format!("Could not verify the downloaded update: {e}"))?
        != expected_sha
    {
        return Err("The downloaded update failed its SHA-256 check.".into());
    }

    // No files in the running installation change until the user confirms.
    // Use a window-attached sheet. A parentless dialog on macOS can fall back
    // to a system alert whose default response is unsuitable for installation.
    let window = app
        .get_webview_window("main")
        .ok_or("Open the jdraw window to confirm the update.")?;
    let response = app
        .dialog()
        .message(format!(
            "jdraw v{expected} is downloaded and verified. Restart jdraw and install it now?"
        ))
        .title("jdraw update ready")
        .parent(&window)
        .buttons(MessageDialogButtons::OkCancelCustom(
            RESTART_LABEL.into(),
            "Later".into(),
        ))
        .blocking_show_with_result();
    if !matches!(response, MessageDialogResult::Custom(label) if label == RESTART_LABEL) {
        return Ok(false);
    }

    run(
        Command::new("/usr/bin/tar")
            .arg("-xzf")
            .arg(&archive)
            .arg("-C")
            .arg(stage.path()),
        "Could not unpack the update",
    )?;
    let extracted = stage.path().join(APP_NAME);
    let installed_id = app.config().identifier.as_str();
    verify_bundle(&extracted, installed_id, expected)?;
    let parent = installed
        .parent()
        .ok_or("Could not find the installation folder.")?;
    let swap = tempfile::Builder::new()
        .prefix(".jdraw-replace-")
        .tempdir_in(parent)
        .map_err(|e| format!("Cannot update jdraw in this folder: {e}"))?;
    let replacement = swap.path().join(APP_NAME);
    run(
        Command::new("/usr/bin/ditto")
            .arg(&extracted)
            .arg(&replacement),
        "Could not copy the updated app into the installation folder",
    )?;
    verify_bundle(&replacement, installed_id, expected)?;

    // Both bundles are on the same filesystem. A single atomic swap keeps the
    // installed path present even if the process is interrupted.
    swap_bundles(&installed, &replacement).map_err(|e| format!("Could not replace jdraw: {e}"))?;
    if let Err(error) = relaunch(&installed, swap.path()) {
        if let Err(rollback) = swap_bundles(&installed, &replacement) {
            let path = swap.keep();
            return Err(format!("Could not restart jdraw ({error}) or roll back ({rollback}). The original app is in {}.", path.display()));
        }
        return Err(format!(
            "Could not restart jdraw. The original app was restored. {error}"
        ));
    }
    let _ = swap.keep();
    crate::stop_server(app);
    app.exit(0);
    Ok(true)
}

fn file_sha256(path: &Path) -> io::Result<String> {
    let mut digest = Sha256::new();
    io::copy(&mut File::open(path)?, &mut digest)?;
    Ok(format!("{:x}", digest.finalize()))
}

fn current_app_bundle() -> Result<PathBuf, String> {
    let error = "Install jdraw.app from a release to enable in-app updates.";
    let exe = std::env::current_exe().map_err(|_| error)?;
    let macos = exe.parent().filter(|p| p.ends_with("MacOS")).ok_or(error)?;
    let contents = macos
        .parent()
        .filter(|p| p.ends_with("Contents"))
        .ok_or(error)?;
    let bundle = contents
        .parent()
        .filter(|p| p.extension().is_some_and(|e| e == "app"))
        .ok_or(error)?;
    Ok(bundle.to_path_buf())
}

fn verify_bundle(bundle: &Path, identifier: &str, version: &str) -> Result<(), String> {
    let info = bundle.join("Contents/Info.plist");
    for (key, expected) in [
        ("CFBundleIdentifier", identifier),
        ("CFBundleShortVersionString", version),
    ] {
        let out = Command::new("/usr/libexec/PlistBuddy")
            .arg("-c")
            .arg(format!("Print :{key}"))
            .arg(&info)
            .output()
            .map_err(|e| format!("Could not verify the new app's metadata: {e}"))?;
        if !out.status.success() || String::from_utf8_lossy(&out.stdout).trim() != expected {
            return Err(
                "The downloaded app's identifier or version does not match the release.".into(),
            );
        }
    }
    run(
        Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(bundle),
        "The downloaded app has an invalid code signature",
    )
}

fn run(command: &mut Command, context: &str) -> Result<(), String> {
    let output = command.output().map_err(|e| format!("{context}: {e}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "{context}: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

fn swap_bundles(installed: &Path, replacement: &Path) -> io::Result<()> {
    let a = CString::new(installed.as_os_str().as_bytes())?;
    let b = CString::new(replacement.as_os_str().as_bytes())?;
    let result = unsafe {
        libc::renameatx_np(
            libc::AT_FDCWD,
            a.as_ptr(),
            libc::AT_FDCWD,
            b.as_ptr(),
            libc::RENAME_SWAP,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn relaunch(installed: &Path, swap: &Path) -> io::Result<()> {
    // Wait for the old WebView and its server to quit before Launch Services
    // starts the replacement. If launch fails, retain the old bundle for recovery.
    Command::new("/bin/sh")
        .args([
            "-c",
            r#"
        while kill -0 "$1" 2>/dev/null; do sleep 0.1; done
        if /usr/bin/open "$2"; then
            /bin/rm -rf -- "$3"
        else
            /usr/bin/open -R "$3/jdraw.app"
        fi
    "#,
            "jdraw-relaunch",
            &std::process::id().to_string(),
        ])
        .arg(installed)
        .arg(swap)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn compares_release_versions_semantically() {
        assert!(version("v0.10.0").unwrap() > version("0.9.0").unwrap());
        assert!(version("v0.2.1").unwrap() > version("v0.2.1-rc.1").unwrap());
        assert!(version("main").is_err());
    }

    #[test]
    fn checks_manifest_and_release_digests_match() {
        let digest = "a".repeat(64);
        assert!(verify_manifest_digest(&digest, None).is_ok());
        assert!(verify_manifest_digest(&digest, Some(&format!("sha256:{digest}"))).is_ok());
        assert!(verify_manifest_digest(&digest, Some("sha256:wrong")).is_err());
        assert!(verify_manifest_digest("bad", None).is_err());
    }

    #[test]
    fn hashes_files_and_swaps_bundles() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.app");
        let b = dir.path().join("b.app");
        fs::create_dir(&a).unwrap();
        fs::create_dir(&b).unwrap();
        fs::write(a.join("value"), b"abc").unwrap();
        fs::write(b.join("value"), b"123").unwrap();
        swap_bundles(&a, &b).unwrap();
        assert_eq!(fs::read(a.join("value")).unwrap(), b"123");
        assert_eq!(
            file_sha256(&b.join("value")).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
