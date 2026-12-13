// Localhost API used by the browser extension. Everything is a POST so the browser
// always sends an Origin header, and only our own extension's origin is accepted:
// otherwise any web page could feed text straight into the coding agent.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPack, toWords } from './pack.js';
import { transcribe, warmUp, findModel } from './speech.js';

export const PORT = 47600;
const MAX_BODY = 8 * 1024 * 1024;

export function extensionOrigin() {
  const manifestPath = fileURLToPath(new URL('../../extension/manifest.json', import.meta.url));
  const { key } = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const hex = crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  const id = [...hex].map((h) => 'abcdefghijklmnop'[parseInt(h, 16)]).join('');
  return `chrome-extension://${id}`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Body too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function wavHeader(bytes) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + bytes, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(bytes, 40);
  return h;
}

/**
 * @param {{ projectDir: string, deliver: (pack: {id: string, dir: string, markdown: string}) => Promise<void>, log?: (m: string) => void }} options
 */
export function createServer({ projectDir, deliver, onRelease = () => {}, log = () => {} }) {
  const root = path.join(projectDir, '.kaspr');
  const allowedOrigin = extensionOrigin();

  const sessionDir = (id) => {
    if (!/^[\w-]+$/.test(id)) throw Object.assign(new Error('Bad session id'), { status: 400 });
    const dir = path.join(root, id);
    if (!fs.existsSync(path.join(dir, 'meta.json'))) throw Object.assign(new Error('Unknown session'), { status: 404 });
    return dir;
  };

  async function handle(req) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const [first, id, action] = url.pathname.split('/').filter(Boolean);

    if (first === 'health') {
      return { ok: true, project: path.basename(projectDir), model: Boolean(findModel()) };
    }
    // A newly linked session asks the current one to give up the port.
    if (first === 'release') {
      setTimeout(onRelease, 100);
      return { ok: true };
    }
    if (first !== 'sessions') throw Object.assign(new Error('Not found'), { status: 404 });

    if (!id) {
      const meta = JSON.parse((await readBody(req)).toString() || '{}');
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
      const newId = `${stamp}-${crypto.randomBytes(2).toString('hex')}`;
      fs.mkdirSync(path.join(root, newId), { recursive: true });
      fs.writeFileSync(path.join(root, '.gitignore'), '*\n');
      fs.writeFileSync(path.join(root, newId, 'meta.json'), JSON.stringify(meta));
      warmUp().catch((e) => log(`speech model: ${e.message}`));
      return { id: newId };
    }

    const dir = sessionDir(id);
    if (action === 'audio') {
      const start = Number(req.headers['x-start-ms']);
      const startFile = path.join(dir, 'audio-start');
      if (start && !fs.existsSync(startFile)) fs.writeFileSync(startFile, String(start));
      fs.appendFileSync(path.join(dir, 'audio.pcm'), await readBody(req));
      return { ok: true };
    }
    if (action === 'events') {
      const events = JSON.parse((await readBody(req)).toString());
      fs.appendFileSync(path.join(dir, 'events.jsonl'), events.map((e) => `${JSON.stringify(e)}\n`).join(''));
      return { ok: true };
    }
    if (action === 'image') {
      const name = url.searchParams.get('name') ?? '';
      if (!/^[\w-]+\.jpg$/.test(name)) throw Object.assign(new Error('Bad image name'), { status: 400 });
      fs.writeFileSync(path.join(dir, name), await readBody(req));
      return { ok: true };
    }
    if (action === 'discard') {
      fs.rmSync(dir, { recursive: true, force: true });
      return { ok: true };
    }
    if (action === 'finish') return finish(id, dir);
    throw Object.assign(new Error('Not found'), { status: 404 });
  }

  async function finish(id, dir) {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    const pcmFile = path.join(dir, 'audio.pcm');
    const raw = fs.existsSync(pcmFile) ? fs.readFileSync(pcmFile) : Buffer.alloc(0);
    const eventsFile = path.join(dir, 'events.jsonl');
    const events = fs.existsSync(eventsFile)
      ? fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];

    // Image names in the log are relative to the pack; the agent needs openable paths.
    const relative = `.kaspr/${id}`;
    for (const e of events) if (e.image) e.image = `${relative}/${path.basename(e.image)}`;

    let words = [];
    if (raw.length >= 3200) {
      fs.writeFileSync(path.join(dir, 'audio.wav'), Buffer.concat([wavHeader(raw.length), raw]));
      const pcm = new Float32Array(Math.floor(raw.length / 2));
      for (let i = 0; i < pcm.length; i++) pcm[i] = raw.readInt16LE(i * 2) / 32768;
      const startFile = path.join(dir, 'audio-start');
      const start = fs.existsSync(startFile) ? Number(fs.readFileSync(startFile, 'utf8')) : meta.startedAt;
      words = toWords(await transcribe(pcm), start);
    }

    const pack = buildPack({ words, events, meta });
    fs.writeFileSync(path.join(dir, 'feedback.md'), pack.markdown);
    fs.rmSync(pcmFile, { force: true });
    await deliver({ id, dir: relative, markdown: pack.markdown });
    return { ok: true, remarks: pack.remarks, elements: pack.elements, file: `${relative}/feedback.md` };
  }

  return http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const host = req.headers.host;
    const port = req.socket.localPort;
    if (host !== `127.0.0.1:${port}` || req.headers.origin !== allowedOrigin || req.method !== 'POST') {
      return send(403, { error: 'Forbidden' });
    }
    try {
      send(200, await handle(req));
    } catch (error) {
      log(error.stack ?? error.message);
      send(error.status ?? 500, { error: error.message });
    }
  });
}
