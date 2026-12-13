// Coordinates the dock and recordings. The service worker can be stopped at any time, so
// the only state is `rec` and `dock` in session storage; recordings live on disk in the helper.
const HELPER = 'http://127.0.0.1:47600';

const getRec = async () => (await chrome.storage.session.get('rec')).rec ?? null;
const setRec = (rec) => (rec ? chrome.storage.session.set({ rec }) : chrome.storage.session.remove('rec'));
// The tab the dock is open on, so it can be put back after a page load.
const getDock = async () => (await chrome.storage.session.get('dock')).dock ?? null;
const setDock = (dock) => (dock ? chrome.storage.session.set({ dock }) : chrome.storage.session.remove('dock'));

async function api(path, body, type = 'application/json') {
  const res = await fetch(`${HELPER}${path}`, {
    method: 'POST',
    headers: body ? { 'content-type': type } : {},
    body,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

async function inject(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['probe.js'], world: 'MAIN' });
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
}

const toTab = (tabId, message) => chrome.tabs.sendMessage(tabId, { to: 'content', ...message }).catch(() => {});
const toOffscreen = (message) => chrome.runtime.sendMessage({ to: 'offscreen', ...message });

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Record the spoken feedback.',
  });
}

function badge(text) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color: '#E5484D' });
}

async function showReady(tabId, greet = false) {
  const health = await api('/health').catch(() => null);
  if (!health) return toTab(tabId, { cmd: 'state', state: 'nohelper' });
  if (!health.model) return toTab(tabId, { cmd: 'state', state: 'error', text: 'No speech model', detail: 'The speech model was not found. Run node install.mjs' });
  return toTab(tabId, { cmd: 'state', state: 'ready', project: health.project, greet });
}

/** Opens the dock. Never starts a recording by itself. */
async function openDock(tab, greet = false) {
  try {
    await inject(tab.id);
  } catch {
    // Browser pages and the web store do not allow extensions.
    badge('×');
    setTimeout(() => badge(''), 2000);
    return false;
  }
  await setDock({ tabId: tab.id });
  await showReady(tab.id, greet);
  return true;
}

async function closeDock(tabId) {
  await setDock(null);
  toTab(tabId, { cmd: 'close' });
}

async function start(tab) {
  const health = await api('/health').catch(() => null);
  if (!health?.model) return showReady(tab.id);

  const permission = await navigator.permissions.query({ name: 'microphone' });
  if (permission.state !== 'granted') {
    toTab(tab.id, { cmd: 'state', state: 'error', text: 'Allow the mic', detail: 'Allow the microphone, then press Record again' });
    return chrome.tabs.create({ url: 'mic.html' });
  }

  const startedAt = Date.now();
  const { id } = await api('/sessions', JSON.stringify({
    url: tab.url,
    title: tab.title,
    viewport: { w: tab.width, h: tab.height },
    startedAt,
  }));
  await setRec({ id, tabId: tab.id, windowId: tab.windowId, startedAt, project: health.project, marks: 0, shots: 0 });
  await ensureOffscreen();
  const mic = await toOffscreen({ cmd: 'start', id });
  if (!mic?.ok) {
    await setRec(null);
    await api(`/sessions/${id}/discard`);
    return toTab(tab.id, { cmd: 'state', state: 'error', text: 'Mic failed', detail: mic?.error });
  }
  badge('REC');
  toTab(tab.id, { cmd: 'state', state: 'listening', project: health.project, startedAt, marks: 0 });
}

async function stopMic() {
  if (await chrome.offscreen.hasDocument()) {
    await toOffscreen({ cmd: 'stop' });
    await chrome.offscreen.closeDocument();
  }
}

async function finish() {
  const rec = await getRec();
  if (!rec || rec.finishing) return;
  await setRec({ ...rec, finishing: true });
  badge('…');
  toTab(rec.tabId, { cmd: 'state', state: 'thinking' });
  try {
    await stopMic();
    const result = await api(`/sessions/${rec.id}/finish`);
    toTab(rec.tabId, { cmd: 'state', state: 'sent', project: rec.project, remarks: result.remarks });
  } catch (error) {
    // The audio stays in the project's .kaspr folder.
    toTab(rec.tabId, { cmd: 'state', state: 'error', text: 'Not sent', detail: `Could not send: ${error.message}` });
  }
  await setRec(null);
  badge('');
}

async function cancel() {
  const rec = await getRec();
  if (!rec) return;
  await setRec(null);
  badge('');
  await stopMic();
  await api(`/sessions/${rec.id}/discard`).catch(() => {});
  await showReady(rec.tabId);
}

let starting = false;

/** One start at a time, however often the button is pressed. */
async function startOnce(tab) {
  if (starting) return;
  starting = true;
  try {
    if (!(await getRec())) await start(tab);
  } finally {
    starting = false;
  }
}

// The toolbar icon only opens and closes the dock.
chrome.action.onClicked.addListener(async (tab) => {
  const rec = await getRec();
  if (rec) {
    if (rec.tabId !== tab.id) return chrome.tabs.update(rec.tabId, { active: true }).catch(cancel);
    await inject(tab.id);
    return toTab(tab.id, { cmd: 'state', state: 'listening', project: rec.project, startedAt: rec.startedAt, marks: rec.marks });
  }
  const dock = await getDock();
  if (dock?.tabId === tab.id) {
    // After a page load on another site the dock is gone although we think it is open.
    const visible = await chrome.tabs.sendMessage(tab.id, { to: 'content', cmd: 'ping' }).catch(() => false);
    if (visible) return closeDock(tab.id);
  }
  return openDock(tab, true);
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'record') return;
  if (await getRec()) return finish();
  if (await openDock(tab)) await startOnce(tab);
});

// A full page load throws the overlay away; put it back.
chrome.tabs.onUpdated.addListener(async (tabId, change, tab) => {
  if (change.status !== 'complete') return;
  const rec = await getRec();
  if (rec?.tabId === tabId && !rec.finishing) {
    try {
      await inject(tabId);
      toTab(tabId, { cmd: 'state', state: 'listening', project: rec.project, startedAt: rec.startedAt, marks: rec.marks });
      await api(`/sessions/${rec.id}/events`, JSON.stringify([{ type: 'page', t: Date.now(), url: tab.url }]));
    } catch {
      // Moved to another site, where the one-time page access no longer applies.
      badge('!');
      chrome.action.setTitle({ title: 'Recording continues. Click to show the panel.' });
    }
  } else if (!rec && (await getDock())?.tabId === tabId) {
    await inject(tabId).then(() => showReady(tabId), () => setDock(null));
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if ((await getDock())?.tabId === tabId) await setDock(null);
  if ((await getRec())?.tabId === tabId) await finish();
});

async function fontData(subset) {
  const bytes = new Uint8Array(await (await fetch(`fonts/geist-${subset}-wght-normal.woff2`)).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

// Serialise uploads so events reach disk in order.
let uploads = Promise.resolve();
const upload = (work) => (uploads = uploads.then(work).catch((e) => console.warn(e)));

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.to !== 'background') return false;
  (async () => {
    const rec = await getRec();
    if (message.cmd === 'font') return fontData(message.subset === 'latin-ext' ? 'latin-ext' : 'latin');
    if (message.cmd === 'finish') return finish();
    if (message.cmd === 'cancel') return cancel();
    if (message.cmd === 'start') return startOnce(sender.tab);
    if (message.cmd === 'closeDock') return closeDock(sender.tab.id);
    if (message.cmd === 'options') return chrome.runtime.openOptionsPage();
    if (!rec) return null;
    if (message.cmd === 'level') return toTab(rec.tabId, { cmd: 'level', level: message.level });
    if (message.cmd === 'miclost') return toTab(rec.tabId, { cmd: 'miclost' });
    if (sender.tab?.id !== rec.tabId) return null;
    if (message.cmd === 'events') {
      return upload(() => api(`/sessions/${rec.id}/events`, JSON.stringify(message.events)));
    }
    if (message.cmd === 'capture') {
      return chrome.tabs.captureVisibleTab(rec.windowId, { format: 'jpeg', quality: 85 }).catch(() => null);
    }
    if (message.cmd === 'image') {
      const blob = await (await fetch(message.dataUrl)).blob();
      return upload(() => api(`/sessions/${rec.id}/image?name=${message.name}`, blob, 'image/jpeg'));
    }
    if (message.cmd === 'count') {
      return setRec({ ...rec, marks: message.marks });
    }
    return null;
  })().then(reply, () => reply(null));
  return true;
});
