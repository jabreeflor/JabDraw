const version = window.__JDRAW_DESKTOP_VERSION__;
const invoke = window.__TAURI_INTERNALS__?.invoke;

if (version && invoke) {
  const button = document.querySelector('#appUpdateButton');
  const dialog = document.querySelector('#appUpdateDialog');
  const current = document.querySelector('#appUpdateVersion');
  const status = document.querySelector('#appUpdateStatus');
  const changes = document.querySelector('#appUpdateChanges');
  const changesTitle = document.querySelector('#appUpdateChangesTitle');
  const notes = document.querySelector('#appUpdateNotes');
  const release = document.querySelector('#appUpdateRelease');
  const check = document.querySelector('#appUpdateCheck');
  const install = document.querySelector('#appUpdateInstall');
  const releasePage = release.href;
  let latest;
  let busy = false;
  let message = '';

  function render() {
    const available = !!latest?.available;
    button.toggleAttribute('data-available', available);
    button.querySelector('span').textContent = available ? 'Update to v' + latest.version : 'v' + version;
    status.textContent = message;
    check.disabled = busy;
    install.disabled = busy;
    install.hidden = !available;
    install.textContent = available ? 'Download Update' : '';
    release.href = latest?.releaseUrl || releasePage;
    changes.hidden = !latest;
    changesTitle.textContent = latest ? 'Changelog for v' + latest.version : 'Changelog';
    notes.textContent = latest?.changelog?.trim()
      .replace(/^#{1,6}[ \t]+/gm, '')
      .replace(/^[ \t]*[-*][ \t]+/gm, '• ')
      .replace(/\*\*(.+?)\*\*/g, '$1') || 'This release has no notes.';
  }

  async function checkForUpdate() {
    if (busy) return;
    busy = true;
    message = 'Checking for updates…';
    render();
    try {
      latest = await invoke('check_update');
      message = latest.available ? 'jdraw v' + latest.version + ' is available.' : 'You’re up to date.';
    } catch (error) {
      message = String(error);
    } finally {
      busy = false;
      render();
    }
  }

  async function downloadUpdate() {
    if (busy || !latest?.available) return;
    busy = true;
    message = 'Downloading and verifying the update…';
    render();
    try {
      const installing = await invoke('install_update', { version: latest.version });
      message = installing ? 'Restarting jdraw…' : 'Update postponed.';
    } catch (error) {
      message = String(error);
    } finally {
      busy = false;
      render();
    }
  }

  button.addEventListener('click', () => dialog.showModal());
  check.addEventListener('click', checkForUpdate);
  install.addEventListener('click', downloadUpdate);
  current.textContent = 'Installed version v' + version;
  button.hidden = false;
  render();
  if (window.__JDRAW_AUTO_UPDATE_CHECKS__ !== false) {
    checkForUpdate();
    setInterval(checkForUpdate, 4 * 60 * 60 * 1000);
  } else {
    status.textContent = 'Automatic update checks are off.';
  }
}
