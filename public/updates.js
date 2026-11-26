const version = window.__JDRAW_DESKTOP_VERSION__;
const invoke = window.__TAURI_INTERNALS__?.invoke;

export function initDesktopUpdates({ beforeInstall, notify }) {
  if (!version || !invoke) return;
  const button = document.querySelector('#appUpdateButton');
  const changelog = document.querySelector('#appChangelogButton');
  const dialog = document.querySelector('#appChangelogDialog');
  const current = document.querySelector('#appUpdateVersion');
  const status = document.querySelector('#appUpdateStatus');
  const changes = document.querySelector('#appUpdateChanges');
  const changesTitle = document.querySelector('#appUpdateChangesTitle');
  const notes = document.querySelector('#appUpdateNotes');
  const release = document.querySelector('#appUpdateRelease');
  const check = document.querySelector('#appUpdateCheck');
  const releasePage = release.href;
  let latest;
  let operation = '';
  let message = '';

  function render() {
    const available = !!latest?.available;
    const installing = operation === 'install';
    const action = available ? `Update to v${latest.version} and restart` : 'Update and restart jdraw';
    button.hidden = !available;
    button.disabled = Boolean(operation);
    button.setAttribute('aria-busy', String(installing));
    button.setAttribute('aria-label', installing ? message : action);
    button.dataset.tip = installing ? message : action;
    status.textContent = message;
    check.disabled = Boolean(operation);
    release.href = latest?.releaseUrl || releasePage;
    changes.hidden = !latest;
    changesTitle.textContent = latest ? 'v' + latest.version : '';
    notes.textContent = latest?.changelog?.trim()
      .replace(/^#{1,6}[ \t]+/gm, '')
      .replace(/^[ \t]*[-*][ \t]+/gm, '• ')
      .replace(/\*\*(.+?)\*\*/g, '$1') || 'This release has no notes.';
  }

  async function checkForUpdate() {
    if (operation) return;
    operation = 'check';
    message = 'Checking for updates…';
    render();
    try {
      latest = await invoke('check_update');
      message = latest.available ? 'jdraw v' + latest.version + ' is available.' : 'You’re up to date.';
    } catch (error) {
      message = String(error);
    } finally {
      operation = '';
      render();
    }
  }

  async function installUpdate(event) {
    if (!event.isTrusted || operation || !latest?.available) return;
    operation = 'install';
    message = 'Downloading and verifying the update…';
    render();
    try {
      await beforeInstall();
      await invoke('install_update', { version: latest.version });
      message = 'Restarting jdraw…';
    } catch (error) {
      operation = '';
      message = `Update failed. ${error}`;
      notify(message);
    }
    render();
  }

  button.addEventListener('click', installUpdate);
  changelog.addEventListener('click', () => dialog.showModal());
  check.addEventListener('click', checkForUpdate);
  current.textContent = 'Installed version v' + version;
  changelog.hidden = false;
  render();
  if (window.__JDRAW_AUTO_UPDATE_CHECKS__ !== false) {
    checkForUpdate();
    setInterval(checkForUpdate, 4 * 60 * 60 * 1000);
  } else {
    message = 'Automatic update checks are off.';
    render();
  }
}
