// Private GitHub Releases auto-updater for jdraw desktop (macOS).
//
// Authenticates via JDRAW_GITHUB_TOKEN / GITHUB_TOKEN / GH_TOKEN or the local
// `gh auth token` login, pulls down and SHA-256-verifies the latest release
// tarball in the background, and atomically swaps the running .app bundle
// when the user chooses to restart.
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::menu::MenuItem;
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const DEFAULT_REPO: &str = "jabreeflor/jdraw";
const TARBALL_ASSET: &str = "jdraw-darwin-aarch64.app.tar.gz";
const MANIFEST_ASSET: &str = "latest.json";
const PLATFORM_KEY: &str = "darwin-aarch64";
const INITIAL_DELAY: Duration = Duration::from_secs(3);
const CHECK_INTERVAL: Duration = Duration::from_secs(4 * 60 * 60);

pub const CHECK_UPDATES_MENU_ID: &str = "check-updates";

#[derive(Clone)]
pub struct ReadyUpdate {
    pub version: String,
    pub notes: String,
    pub tarball_path: PathBuf,
    pub sha256: String,
}

#[derive(Default)]
struct InnerState {
    busy: bool,
    ready: Option<ReadyUpdate>,
    prompted_version: Option<String>,
    menu_item: Option<MenuItem<Wry>>,
}

pub struct UpdaterState(Mutex<InnerState>);

impl Default for UpdaterState {
    fn default() -> Self {
        Self(Mutex::new(InnerState::default()))
    }
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

#[derive(Deserialize)]
struct GithubAsset {
    name: String,
    url: String,
}

#[derive(Deserialize)]
struct UpdateManifest {
    version: String,
    #[serde(default)]
    notes: String,
    platforms: HashMap<String, PlatformEntry>,
}

#[derive(Deserialize)]
struct PlatformEntry {
    asset: String,
    sha256: String,
}

enum CheckOutcome {
    UpToDate(String),
    Ready(ReadyUpdate),
    NoAuth,
    Error(String),
}

pub fn current_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

fn repo_slug() -> String {
    std::env::var("JDRAW_UPDATE_REPO")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_REPO.to_string())
}

fn log(msg: &str) {
    let dir = crate::data_dir();
    let _ = fs::create_dir_all(&dir);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut f) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("updater.log"))
    {
        let _ = writeln!(f, "[{ts}] {msg}");
    }
}

pub fn set_menu_item(app: &AppHandle, item: MenuItem<Wry>) {
    let state = app.state::<UpdaterState>();
    state.0.lock().unwrap().menu_item = Some(item);
}

fn update_menu_label(app: &AppHandle, text: &str, enabled: bool) {
    let item = app.state::<UpdaterState>().0.lock().unwrap().menu_item.clone();
    if let Some(item) = item {
        let _ = item.set_text(text);
        let _ = item.set_enabled(enabled);
    }
}

fn restore_menu_label(app: &AppHandle) {
    let ready = app.state::<UpdaterState>().0.lock().unwrap().ready.clone();
    match ready {
        Some(u) => update_menu_label(app, &format!("Restart to Update (v{})…", u.version), true),
        None => update_menu_label(app, "Check for Updates…", true),
    }
}

/// Start background update polling (initial check shortly after launch, then periodically).
pub fn spawn_background_loop(app: AppHandle) {
    if std::env::var("JDRAW_DISABLE_UPDATER").ok().as_deref() == Some("1") {
        log("background updater disabled via JDRAW_DISABLE_UPDATER=1");
        return;
    }
    thread::spawn(move || {
        thread::sleep(INITIAL_DELAY);
        loop {
            run_check(app.clone(), false);
            thread::sleep(CHECK_INTERVAL);
        }
    });
}

/// Trigger an interactive check from the macOS application menu.
pub fn check_interactive(app: AppHandle) {
    // If an update is already staged and verified, prompt immediately.
    if let Some(ready) = app.state::<UpdaterState>().0.lock().unwrap().ready.clone() {
        prompt_install(&app, ready);
        return;
    }
    thread::spawn(move || {
        run_check(app, true);
    });
}

fn run_check(app: AppHandle, interactive: bool) {
    {
        let state = app.state::<UpdaterState>();
        let mut st = state.0.lock().unwrap();
        if st.busy {
            return;
        }
        st.busy = true;
    }

    if interactive {
        update_menu_label(&app, "Checking for Updates…", false);
    }

    let outcome = check_and_download(&app);

    {
        let state = app.state::<UpdaterState>();
        let mut st = state.0.lock().unwrap();
        st.busy = false;
        if let CheckOutcome::Ready(ref u) = outcome {
            st.ready = Some(u.clone());
        }
    }

    restore_menu_label(&app);

    match outcome {
        CheckOutcome::Ready(update) => {
            let should_prompt = {
                let state = app.state::<UpdaterState>();
                let mut st = state.0.lock().unwrap();
                if interactive || st.prompted_version.as_deref() != Some(update.version.as_str()) {
                    st.prompted_version = Some(update.version.clone());
                    true
                } else {
                    false
                }
            };
            if should_prompt {
                prompt_install(&app, update);
            }
        }
        CheckOutcome::UpToDate(v) => {
            log(&format!("up to date (v{v})"));
            if interactive {
                show_info(
                    &app,
                    "You're up to date",
                    &format!("jdraw v{v} is the latest version."),
                );
            }
        }
        CheckOutcome::NoAuth => {
            log("no GitHub token available (set GITHUB_TOKEN or run `gh auth login`)");
            if interactive {
                show_info(
                    &app,
                    "GitHub login required",
                    "This repository is private. Run `gh auth login` in Terminal (or set GITHUB_TOKEN) so jdraw can check for releases.",
                );
            }
        }
        CheckOutcome::Error(err) => {
            log(&format!("update check error: {err}"));
            if interactive {
                show_error(&app, "Could not check for updates", &err);
            }
        }
    }
}

fn check_and_download(app: &AppHandle) -> CheckOutcome {
    let Some(token) = resolve_github_token() else {
        return CheckOutcome::NoAuth;
    };

    let repo = repo_slug();
    let api_url = format!("https://api.github.com/repos/{repo}/releases/latest");
    log(&format!("checking {api_url} (current v{})", current_version()));

    let release_bytes = match curl_get(&api_url, &token, "application/vnd.github+json", None) {
        Ok(b) => b,
        Err(e) => {
            if e.contains("404") {
                return CheckOutcome::UpToDate(current_version().to_string());
            }
            return CheckOutcome::Error(e);
        }
    };

    let release: GithubRelease = match serde_json::from_slice(&release_bytes) {
        Ok(r) => r,
        Err(e) => return CheckOutcome::Error(format!("Invalid GitHub release response: {e}")),
    };

    let current = match Version::parse(current_version()) {
        Ok(v) => v,
        Err(e) => return CheckOutcome::Error(format!("Invalid current version: {e}")),
    };

    let remote_str = release.tag_name.trim().trim_start_matches('v');
    let remote = match Version::parse(remote_str) {
        Ok(v) => v,
        Err(e) => {
            return CheckOutcome::Error(format!(
                "Invalid release tag `{}`: {e}",
                release.tag_name
            ));
        }
    };

    if remote <= current {
        return CheckOutcome::UpToDate(current.to_string());
    }

    let Some(manifest_asset) = release.assets.iter().find(|a| a.name == MANIFEST_ASSET) else {
        return CheckOutcome::Error(format!(
            "Release {} is missing {MANIFEST_ASSET} (build may still be in progress).",
            release.tag_name
        ));
    };

    let manifest_bytes = match curl_get(
        &manifest_asset.url,
        &token,
        "application/octet-stream",
        None,
    ) {
        Ok(b) => b,
        Err(e) => return CheckOutcome::Error(format!("Could not download {MANIFEST_ASSET}: {e}")),
    };

    let manifest: UpdateManifest = match serde_json::from_slice(&manifest_bytes) {
        Ok(m) => m,
        Err(e) => return CheckOutcome::Error(format!("Invalid {MANIFEST_ASSET}: {e}")),
    };

    let manifest_ver = manifest.version.trim().trim_start_matches('v');
    if manifest_ver != remote.to_string() {
        return CheckOutcome::Error(format!(
            "Version mismatch: release tag is v{remote} but {MANIFEST_ASSET} says v{manifest_ver}."
        ));
    }

    let Some(platform) = manifest.platforms.get(PLATFORM_KEY) else {
        return CheckOutcome::Error(format!(
            "Release v{remote} has no build for {PLATFORM_KEY}."
        ));
    };

    let expected_sha = platform.sha256.trim().to_ascii_lowercase();
    if !is_valid_sha256(&expected_sha) {
        return CheckOutcome::Error(format!("Invalid SHA-256 digest in {MANIFEST_ASSET}."));
    }

    let asset_name = if platform.asset.is_empty() {
        TARBALL_ASSET
    } else {
        platform.asset.as_str()
    };
    let Some(tarball_asset) = release.assets.iter().find(|a| a.name == asset_name) else {
        return CheckOutcome::Error(format!(
            "Release {} is missing {asset_name}.",
            release.tag_name
        ));
    };

    let stage_dir = updates_root().join(format!("v{remote}"));
    if let Err(e) = fs::create_dir_all(&stage_dir) {
        return CheckOutcome::Error(format!("Could not create update staging folder: {e}"));
    }

    let tarball_path = stage_dir.join(asset_name);
    let already_verified = tarball_path.exists()
        && file_sha256(&tarball_path)
            .map(|h| h == expected_sha)
            .unwrap_or(false);

    if !already_verified {
        update_menu_label(app, &format!("Downloading v{remote}…"), false);
        log(&format!("downloading {asset_name} for v{remote}"));

        let part_path = stage_dir.join(format!("{asset_name}.part"));
        let _ = fs::remove_file(&part_path);
        if let Err(e) = curl_get(
            &tarball_asset.url,
            &token,
            "application/octet-stream",
            Some(&part_path),
        ) {
            let _ = fs::remove_file(&part_path);
            return CheckOutcome::Error(format!("Could not download {asset_name}: {e}"));
        }

        let got_sha = match file_sha256(&part_path) {
            Ok(h) => h,
            Err(e) => {
                let _ = fs::remove_file(&part_path);
                return CheckOutcome::Error(format!("Could not hash downloaded update: {e}"));
            }
        };

        if got_sha != expected_sha {
            let _ = fs::remove_file(&part_path);
            return CheckOutcome::Error(format!(
                "SHA-256 mismatch for {asset_name} (expected {expected_sha}, got {got_sha})."
            ));
        }

        if let Err(e) = fs::rename(&part_path, &tarball_path) {
            let _ = fs::remove_file(&part_path);
            return CheckOutcome::Error(format!("Could not stage downloaded update: {e}"));
        }
        cleanup_old_staging(&stage_dir);
        log(&format!("verified and staged v{remote}"));
    } else {
        log(&format!("v{remote} already staged and verified"));
    }

    let notes = if !manifest.notes.trim().is_empty() {
        manifest.notes
    } else {
        release.body
    };

    CheckOutcome::Ready(ReadyUpdate {
        version: remote.to_string(),
        notes,
        tarball_path,
        sha256: expected_sha,
    })
}

fn prompt_install(app: &AppHandle, update: ReadyUpdate) {
    let mut body = format!(
        "jdraw v{} has been downloaded and verified (you're on v{}).\n\nRestart now to finish updating?",
        update.version,
        current_version()
    );
    let snippet = summarize_notes(&update.notes, 320);
    if !snippet.is_empty() {
        body.push_str("\n\nWhat's new:\n");
        body.push_str(&snippet);
    }

    let handle = app.clone();
    app.dialog()
        .message(body)
        .title(format!("jdraw v{} is ready", update.version))
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Restart & Update".into(),
            "Later".into(),
        ))
        .show(move |confirmed| {
            if confirmed {
                let h = handle.clone();
                let u = update.clone();
                thread::spawn(move || {
                    if let Err(e) = install_and_relaunch(&h, &u) {
                        log(&format!("install failed: {e}"));
                        show_error(&h, "Could not install update", &e);
                    }
                });
            }
        });
}

fn install_and_relaunch(app: &AppHandle, update: &ReadyUpdate) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, update);
        return Err("In-app auto-update is currently supported on macOS only.".into());
    }

    #[cfg(target_os = "macos")]
    {
        let current_app = current_app_bundle().ok_or_else(|| {
            "jdraw is not running from a .app bundle (for example, cargo tauri dev). Install the built jdraw.app to use auto-updates.".to_string()
        })?;

        let parent_dir = current_app
            .parent()
            .ok_or_else(|| "Could not determine parent folder of jdraw.app.".to_string())?;

        // Re-verify the staged archive right before extraction.
        let got_sha = file_sha256(&update.tarball_path)
            .map_err(|e| format!("Could not read staged update: {e}"))?;
        if got_sha != update.sha256 {
            return Err("Staged update checksum no longer matches. Please check for updates again.".into());
        }

        // Extract into a fresh directory inside the staging folder first.
        let extract_dir = updates_root().join(format!("extract-{}", std::process::id()));
        let _ = fs::remove_dir_all(&extract_dir);
        fs::create_dir_all(&extract_dir)
            .map_err(|e| format!("Could not create temp extract folder: {e}"))?;

        let tar_status = Command::new("/usr/bin/tar")
            .args([
                "-xzf",
                &update.tarball_path.to_string_lossy(),
                "-C",
                &extract_dir.to_string_lossy(),
            ])
            .status()
            .map_err(|e| format!("Could not run tar: {e}"))?;
        if !tar_status.success() {
            let _ = fs::remove_dir_all(&extract_dir);
            return Err("Failed to extract the update archive.".into());
        }

        let extracted_app = extract_dir.join("jdraw.app");
        if !extracted_app.join("Contents/MacOS/jdraw").exists() {
            let _ = fs::remove_dir_all(&extract_dir);
            return Err("Update archive does not contain a valid jdraw.app bundle.".into());
        }

        // Copy into the same parent directory as the installed app using ditto
        // (handles cross-volume / APFS firmlink moves cleanly and preserves permissions/symlinks).
        let new_app = parent_dir.join(".jdraw.app.new");
        let backup_app = parent_dir.join(".jdraw.app.old");
        let _ = fs::remove_dir_all(&new_app);
        let _ = fs::remove_dir_all(&backup_app);

        let ditto = Command::new("/usr/bin/ditto")
            .arg(&extracted_app)
            .arg(&new_app)
            .output()
            .map_err(|e| format!("Could not copy update into {}: {e}", parent_dir.display()))?;
        let _ = fs::remove_dir_all(&extract_dir);
        if !ditto.status.success() {
            let _ = fs::remove_dir_all(&new_app);
            let stderr = String::from_utf8_lossy(&ditto.stderr);
            return Err(format!(
                "Could not write to {} ({}). Make sure you have write permission for the app folder.",
                parent_dir.display(),
                stderr.trim()
            ));
        }

        // Strip quarantine attribute if macOS applied one.
        let _ = Command::new("/usr/bin/xattr")
            .args(["-dr", "com.apple.quarantine"])
            .arg(&new_app)
            .status();

        log(&format!(
            "stopping server and swapping {} with v{}",
            current_app.display(),
            update.version
        ));

        // Stop the bundled Node server cleanly before replacing the bundle.
        crate::stop_server(app);

        // Atomic swap inside parent_dir with rollback on failure.
        if let Err(e) = fs::rename(&current_app, &backup_app) {
            let _ = fs::remove_dir_all(&new_app);
            return Err(format!(
                "Could not move existing {} out of the way: {e}",
                current_app.display()
            ));
        }

        if let Err(e) = fs::rename(&new_app, &current_app) {
            let _ = fs::rename(&backup_app, &current_app);
            let _ = fs::remove_dir_all(&new_app);
            return Err(format!(
                "Could not activate new jdraw.app (rolled back): {e}"
            ));
        }

        let _ = fs::remove_dir_all(&backup_app);
        if let Some(stage_dir) = update.tarball_path.parent() {
            let _ = fs::remove_dir_all(stage_dir);
        }

        // Wait for this process to finish exiting, then launch the updated bundle.
        let pid = std::process::id().to_string();
        let app_path = current_app.to_string_lossy().to_string();
        Command::new("/bin/sh")
            .args([
                "-c",
                "while kill -0 \"$1\" 2>/dev/null; do sleep 0.1; done; open \"$2\"",
                "_",
                &pid,
                &app_path,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Updated jdraw.app, but could not relaunch it: {e}"))?;

        log(&format!("relaunching v{} ({app_path})", update.version));
        app.exit(0);
        Ok(())
    }
}

fn show_info(app: &AppHandle, title: &str, message: &str) {
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Info)
        .show(|_| {});
}

fn show_error(app: &AppHandle, title: &str, message: &str) {
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Error)
        .show(|_| {});
}

fn updates_root() -> PathBuf {
    crate::data_dir().join("updates")
}

fn cleanup_old_staging(keep: &Path) {
    let root = updates_root();
    let Ok(entries) = fs::read_dir(&root) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p != keep {
            let _ = fs::remove_dir_all(&p);
        }
    }
}

#[cfg(target_os = "macos")]
fn current_app_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let macos_dir = exe.parent()?;
    if macos_dir.file_name()?.to_str()? != "MacOS" {
        return None;
    }
    let contents_dir = macos_dir.parent()?;
    if contents_dir.file_name()?.to_str()? != "Contents" {
        return None;
    }
    let bundle = contents_dir.parent()?;
    if bundle.extension()?.to_str()? != "app" {
        return None;
    }
    if !contents_dir.join("Info.plist").exists() {
        return None;
    }
    Some(bundle.to_path_buf())
}

fn resolve_github_token() -> Option<String> {
    for key in ["JDRAW_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() && !trimmed.contains('\n') && !trimmed.contains('\r') {
                return Some(trimmed.to_string());
            }
        }
    }

    // Try common Homebrew / system locations first so we don't always have to spawn a login shell.
    for candidate in ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"] {
        if Path::new(candidate).exists() {
            if let Some(tok) = run_gh_auth_token(candidate, None) {
                return Some(tok);
            }
        }
    }

    let path = crate::user_path();
    run_gh_auth_token("gh", path.as_deref())
}

fn run_gh_auth_token(gh_bin: &str, path_env: Option<&str>) -> Option<String> {
    let mut cmd = Command::new(gh_bin);
    cmd.args(["auth", "token"])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    if let Some(p) = path_env {
        cmd.env("PATH", p);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let tok = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if tok.is_empty() || tok.contains('\n') || tok.contains('\r') {
        None
    } else {
        Some(tok)
    }
}

/// Perform an authenticated GET via /usr/bin/curl.
/// Passes the Authorization header via stdin (`-K -`) so the token never appears in `ps` output.
/// curl's `-L` automatically drops the Authorization header on cross-host redirects (e.g. to S3).
fn curl_get(
    url: &str,
    token: &str,
    accept: &str,
    out_file: Option<&Path>,
) -> Result<Vec<u8>, String> {
    let mut cfg = String::new();
    cfg.push_str(&format!("url = \"{}\"\n", escape_curl_config(url)));
    cfg.push_str(&format!(
        "header = \"Authorization: Bearer {}\"\n",
        escape_curl_config(token)
    ));
    cfg.push_str(&format!("header = \"Accept: {}\"\n", escape_curl_config(accept)));
    cfg.push_str("header = \"X-GitHub-Api-Version: 2022-11-28\"\n");
    cfg.push_str(&format!(
        "header = \"User-Agent: jdraw-updater/{}\"\n",
        current_version()
    ));
    if let Some(path) = out_file {
        cfg.push_str(&format!(
            "output = \"{}\"\n",
            escape_curl_config(&path.to_string_lossy())
        ));
    }

    let mut child = Command::new("/usr/bin/curl")
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--connect-timeout",
            "15",
            "--max-time",
            "300",
            "--config",
            "-",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run curl: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(cfg.as_bytes())
            .map_err(|e| format!("Could not configure curl: {e}"))?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("curl failed: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("HTTP request failed ({})", output.status)
        } else {
            stderr
        });
    }

    Ok(output.stdout)
}

fn escape_curl_config(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' | '\r' => {}
            _ => out.push(c),
        }
    }
    out
}

fn file_sha256(path: &Path) -> Result<String, std::io::Error> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    Ok(hex)
}

fn is_valid_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn summarize_notes(notes: &str, max_chars: usize) -> String {
    let cleaned = notes.trim();
    if cleaned.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    for ch in cleaned.chars() {
        if out.chars().count() >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_sha256_format() {
        assert!(is_valid_sha256(
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        ));
        assert!(!is_valid_sha256("abc123"));
        assert!(!is_valid_sha256(
            "z3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        ));
    }

    #[test]
    fn hashes_file_correctly() {
        let tmp = std::env::temp_dir().join(format!("jdraw-sha-test-{}", std::process::id()));
        fs::write(&tmp, b"abc").unwrap();
        let got = file_sha256(&tmp).unwrap();
        let _ = fs::remove_file(&tmp);
        assert_eq!(
            got,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn escapes_curl_config_values() {
        assert_eq!(escape_curl_config("a\"b\\c\nd"), "a\\\"b\\\\cd");
    }

    #[test]
    fn truncates_release_notes_on_char_boundary() {
        let s = "hello 🚀 world";
        assert_eq!(summarize_notes(s, 7), "hello 🚀…");
        assert_eq!(summarize_notes("short", 100), "short");
    }
}
