// Sets Kaspr up on this computer:  node install.mjs
// Safe to run again; finished steps are skipped.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const helper = path.join(root, 'helper');

// Parakeet TDT v3 (NVIDIA, CC-BY-4.0), converted for transcribe.cpp. The revision
// and checksum are pinned so the download cannot change underneath us.
const MODEL = {
  file: 'parakeet-tdt-0.6b-v3-Q8_0.gguf',
  url: 'https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/85ac09ea12fc4b1112fa76810059364bc6adc9de/parakeet-tdt-0.6b-v3-Q8_0.gguf',
  bytes: 739508576,
  sha256: '5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7',
};

const step = (text) => console.log(`\n== ${text}`);
const fail = (text) => {
  console.error(`\nSETUP STOPPED: ${text}`);
  process.exit(1);
};
function run(command, cwd) {
  const result = spawnSync(command, { cwd, shell: true, stdio: 'inherit' });
  if (result.status !== 0) fail(`"${command}" failed. Its output is above.`);
}

step('Node.js');
if (Number(process.versions.node.split('.')[0]) < 22) fail(`Node.js 22 or newer is needed; this is ${process.version}.`);
console.log(`${process.version} is fine`);

step('Helper packages');
run('npm ci --no-audit --no-fund', helper);

step('Speech model');
const { findModel, warmUp } = await import(pathToFileURL(path.join(helper, 'src', 'speech.js')).href);
if (findModel()) {
  console.log(`already on this computer: ${findModel()}`);
} else {
  const folder = path.join(os.homedir(), '.kaspr', 'models');
  const target = path.join(folder, MODEL.file);
  const partial = `${target}.part`;
  fs.mkdirSync(folder, { recursive: true });
  console.log(`downloading ${Math.round(MODEL.bytes / 1e6)} MB from huggingface.co`);
  const response = await fetch(MODEL.url);
  if (!response.ok) fail(`The download answered ${response.status}.`);
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(partial);
  let done = 0;
  let shown = -10;
  for await (const chunk of Readable.fromWeb(response.body)) {
    hash.update(chunk);
    if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
    done += chunk.length;
    const percent = Math.floor((done / MODEL.bytes) * 100);
    if (percent >= shown + 10) console.log(`  ${(shown = percent - (percent % 10))}%`);
  }
  await new Promise((resolve) => out.end(resolve));
  if (hash.digest('hex') !== MODEL.sha256) {
    fs.rmSync(partial, { force: true });
    fail('The downloaded model does not match its checksum, so it was deleted. Run this again.');
  }
  fs.renameSync(partial, target);
  console.log(`saved to ${target}`);
}

step('Speech engine check');
try {
  await warmUp();
  console.log('the model loads');
} catch (error) {
  fail(`${error.message}\nOn Windows, a common cause is an old Visual C++ runtime: https://aka.ms/vs/17/release/vc_redist.x64.exe`);
}

step('Tests');
run('npm test', helper);

step('/kaspr command for Claude Code');
run('node src/install-command.js', helper);

step('Almost done: one thing only a person can do');
const extensionFolder = path.join(root, 'extension');

// Windows only, and only when a person is at the keyboard (not an agent running
// this in the background): put the folder on the clipboard and open the browser's
// extensions page, so the last step is "Load unpacked" and paste.
let helped = false;
if (process.platform === 'win32' && process.stdin.isTTY && process.stdout.isTTY && !process.argv.includes('--no-open')) {
  const copied = spawnSync('clip', { input: extensionFolder, shell: true }).status === 0;
  const local = process.env.LOCALAPPDATA || '';
  const programs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  const browsers = [
    { name: 'Brave', page: 'brave://extensions', exe: [path.join(local, 'BraveSoftware/Brave-Browser/Application/brave.exe'), ...programs.map((p) => path.join(p, 'BraveSoftware/Brave-Browser/Application/brave.exe'))] },
    { name: 'Chrome', page: 'chrome://extensions', exe: [path.join(local, 'Google/Chrome/Application/chrome.exe'), ...programs.map((p) => path.join(p, 'Google/Chrome/Application/chrome.exe'))] },
    { name: 'Edge', page: 'edge://extensions', exe: programs.map((p) => path.join(p, 'Microsoft/Edge/Application/msedge.exe')) },
  ];
  for (const browser of browsers) {
    const exe = browser.exe.find((file) => fs.existsSync(file));
    if (!exe) continue;
    spawnSync(`start "" "${exe}" ${browser.page}`, { shell: true });
    helped = true;
    console.log(`Opened ${browser.name} on ${browser.page}.${copied ? ' The extension folder is on your clipboard.' : ''}`);
    break;
  }
  if (!helped && copied) console.log('The extension folder is on your clipboard.');
}

console.log(`Add the extension to your browser (Brave, Chrome or Edge):
  1. Open brave://extensions (or chrome://extensions, edge://extensions)${helped ? ' (done, it is open)' : ''}
  2. Turn on Developer mode
  3. Click "Load unpacked" and choose: ${extensionFolder}
     (paste it into the folder box if your clipboard has it)
  4. Pin Kaspr to the toolbar

Then type /kaspr in a Claude Code session, open your prototype and press Alt+Shift+F.
Keep this folder where it is: /kaspr remembers its path.`);
process.exit(0);
