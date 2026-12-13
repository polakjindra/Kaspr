// Records the microphone as 16 kHz mono and streams it to the helper while you
// speak, so a crash or a closed tab never loses what was already said.
const HELPER = 'http://127.0.0.1:47600';
let active = null;

async function start(id) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const context = new AudioContext({ sampleRate: 16000 });
  await context.audioWorklet.addModule('pcm-worklet.js');
  const node = new AudioWorkletNode(context, 'pcm');
  context.createMediaStreamSource(stream).connect(node);

  const session = { stream, context, node, uploads: Promise.resolve(), first: true, flushed: null };

  node.port.onmessage = ({ data }) => {
    if (data === 'flushed') return session.flushed?.();
    const pcm = new Int16Array(data.length);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = Math.max(-1, Math.min(1, data[i]));
      pcm[i] = v * 32767;
      sum += v * v;
    }
    chrome.runtime.sendMessage({ to: 'background', cmd: 'level', level: Math.sqrt(sum / data.length) });

    const headers = { 'content-type': 'application/octet-stream' };
    // Wall-clock time of the first sample ties the words to the pointer log.
    if (session.first) headers['x-start-ms'] = String(Math.round(Date.now() - data.length / 16));
    session.first = false;
    session.uploads = session.uploads
      .then(() => fetch(`${HELPER}/sessions/${id}/audio`, { method: 'POST', headers, body: pcm }))
      .catch((e) => console.warn(e));
  };

  stream.getAudioTracks()[0].onended = () => chrome.runtime.sendMessage({ to: 'background', cmd: 'miclost' });
  active = session;
}

async function stop() {
  const session = active;
  if (!session) return;
  active = null;
  await new Promise((resolve) => {
    session.flushed = resolve;
    session.node.port.postMessage('flush');
    setTimeout(resolve, 500);
  });
  session.stream.getTracks().forEach((t) => t.stop());
  await session.context.close();
  await session.uploads;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.to !== 'offscreen') return false;
  const work = message.cmd === 'start' ? start(message.id) : stop();
  work.then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.message }));
  return true;
});
