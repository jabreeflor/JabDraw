// Desktop updates. The app checks on launch and every few hours, downloads and
// verifies new releases in the background, and installs them when you quit. Once
// a newer release is available, the top bar shows an "Update" pill to apply it now.
const version = window.__JDRAW_DESKTOP_VERSION__;
const invoke = window.__TAURI_INTERNALS__?.invoke;
const CHECK_EVERY = 4 * 60 * 60 * 1000;
const SEEN_KEY = 'jdraw:seen-version';

export function initDesktopUpdates({ beforeInstall, notify }) {
  if (!version || !invoke) return;
  const $ = (s) => document.querySelector(s);
  const button = $('#appUpdateButton'), buttonLabel = button?.querySelector('.update-pill-label');
  const whatsNew = $('#appChangelogButton'), dialog = $('#appChangelogDialog');
  const banner = $('#appUpdateBanner'), headline = $('#appUpdateHeadline'), status = $('#appUpdateStatus');
  const restart = $('#appUpdateRestart'), check = $('#appUpdateCheck'), auto = $('#appUpdateAuto');
  const changesTitle = $('#appUpdateChangesTitle'), notes = $('#appUpdateNotes'), release = $('#appUpdateRelease');
  const autoUpdates = window.__JDRAW_AUTO_UPDATE_CHECKS__ !== false;

  // idle → checking → current | downloading → ready | available (download failed) → installing
  let phase = 'idle', latest = null, error = '';

  function render() {
    const v = latest?.version ? `v${latest.version}` : '';
    const offer = phase === 'ready' || phase === 'available' || phase === 'installing';
    button.hidden = !offer;
    button.dataset.state = phase;
    button.disabled = phase === 'installing';
    button.setAttribute('aria-busy', String(phase === 'installing'));
    const tip = phase === 'installing'
      ? (latest?.ready ? 'Restarting jdraw…' : `Downloading ${v}…`)
      : phase === 'ready' ? `Restart to update to ${v}` : `Update to ${v} and restart`;
    if (buttonLabel) {
      buttonLabel.textContent = phase === 'installing'
        ? (latest?.ready ? 'Restarting…' : 'Updating…')
        : 'Update';
    }
    button.setAttribute('aria-description', tip);
    button.dataset.tip = tip;
    whatsNew.classList.toggle('has-update', offer);

    banner.dataset.phase = phase;
    banner.hidden = phase === 'idle';
    headline.textContent = {
      checking: 'Checking for updates…',
      current: 'jdraw is up to date',
      downloading: `Downloading ${v}…`,
      ready: `${v} is ready to install`,
      available: `${v} is available`,
      installing: latest?.ready ? 'Restarting…' : `Downloading ${v}…`,
      error: 'Couldn’t check for updates',
    }[phase] || '';
    status.textContent = {
      checking: '', current: `You’re on the latest version, v${version}.`,
      downloading: 'You can keep working. It installs when you quit.',
      ready: 'Installs automatically when you quit.',
      available: error || 'Restart to download and install it.',
      installing: 'Your boards are saved.',
      error,
    }[phase] || '';
    restart.hidden = !offer;
    restart.disabled = phase === 'installing';
    restart.textContent = phase === 'available' ? 'Update & restart' : 'Restart now';
    check.disabled = ['checking', 'downloading', 'installing'].includes(phase);
    auto.textContent = autoUpdates
      ? 'Updates install automatically.'
      : 'Automatic updates are off (JDRAW_DISABLE_UPDATER).';

    changesTitle.textContent = latest?.available ? `v${latest.version} · you have v${version}` : `v${version} · installed`;
    release.href = latest?.releaseUrl || 'https://github.com/jabreeflor/jdraw/releases';
    renderNotes(notes, latest?.changelog);
  }

  let checking = false;
  async function checkForUpdate({ quiet = false } = {}) {
    if (checking || phase === 'downloading' || phase === 'installing') return;
    checking = true;
    const before = phase;
    if (!quiet) { phase = 'checking'; error = ''; render(); }
    try {
      const result = await invoke('check_update');
      if (phase === 'installing') return;
      latest = result; error = '';
      if (!latest.available) phase = 'current';
      else if (latest.ready) phase = 'ready';
      else if (autoUpdates) return download();
      else phase = 'available';
    } catch (e) {
      if (phase === 'installing') return;
      error = String(e);
      // A failed background check keeps whatever the rail was already offering.
      phase = quiet && before !== 'idle' ? before : 'error';
    } finally {
      checking = false;
    }
    render();
  }

  async function download() {
    phase = 'downloading';
    render();
    try {
      latest = await invoke('download_update', { version: latest.version });
      phase = latest.ready ? 'ready' : 'available';
    } catch (e) {
      error = String(e);
      phase = 'available';
    }
    render();
  }

  async function install(event) {
    if (!event.isTrusted || !['ready', 'available'].includes(phase)) return;
    phase = 'installing';
    render();
    try {
      await beforeInstall();
      await invoke('install_update', { version: latest.version });
      latest.ready = true;
    } catch (e) {
      error = String(e);
      phase = 'available';
      notify(`Update failed. ${error}`);
    }
    render();
  }

  function openSheet() {
    if (!dialog.open) dialog.showModal();
  }

  button.addEventListener('click', install);
  restart.addEventListener('click', install);
  whatsNew.addEventListener('click', openSheet);
  check.addEventListener('click', () => checkForUpdate());
  // jdraw → Check for Updates… in the native menu.
  addEventListener('jdraw:check-updates', () => { openSheet(); checkForUpdate(); });
  whatsNew.hidden = false;
  render();

  const seen = localStorage.getItem(SEEN_KEY);
  localStorage.setItem(SEEN_KEY, version);
  if (seen && seen !== version) notify(`Updated to jdraw v${version}`, openSheet);

  if (autoUpdates) {
    checkForUpdate({ quiet: true });
    setInterval(() => checkForUpdate({ quiet: true }), CHECK_EVERY);
  }
}

// Release notes are Markdown from GitHub. Build DOM nodes (never innerHTML) for
// headings, bullets, bold, code, and links, and shorten PR URLs to "#12".
function renderNotes(el, markdown) {
  el.replaceChildren();
  const text = (markdown || '').replace(/<!--[\s\S]*?-->/g, '').trim();
  if (!text) {
    el.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'No release notes yet.' }));
    return;
  }
  let list = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    const bullet = line.match(/^[-*+]\s+(.*)$/);
    if (!line) { list = null; continue; }
    if (bullet) {
      if (!list) el.append(list = document.createElement('ul'));
      list.append(inline(document.createElement('li'), bullet[1]));
      continue;
    }
    list = null;
    el.append(inline(document.createElement(heading ? 'h5' : 'p'), heading ? heading[1] : line));
  }
}

const TOKEN = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:(?:pull|issues)\/(\d+)|(?:compare|commits|releases\/tag)\/([\w.-]+)))|(https?:\/\/[^\s)]+)/g;

function inline(node, text) {
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    node.append(text.slice(at, m.index));
    at = m.index + m[0].length;
    const [, bold, code, label, href, gh, num, range, url] = m;
    if (bold) node.append(Object.assign(document.createElement('strong'), { textContent: bold }));
    else if (code) node.append(Object.assign(document.createElement('code'), { textContent: code }));
    else node.append(link(href || gh || url, label || (num ? `#${num}` : range || url)));
  }
  node.append(text.slice(at));
  return node;
}

function link(href, text) {
  return Object.assign(document.createElement('a'), { href, textContent: text, target: '_blank', rel: 'noopener noreferrer' });
}
