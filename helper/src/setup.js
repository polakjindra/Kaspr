// Connects a project to kaspr:  node helper/src/setup.js <project folder>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const target = process.argv[2];
if (!target || !fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
  console.error('Usage: node helper/src/setup.js <your project folder>');
  process.exit(1);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const forward = (p) => p.replaceAll('\\', '/');

function updateJson(file, change) {
  // A file that exists but does not parse is left alone: JSON.parse throws first.
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  change(data);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`updated ${file}`);
}

updateJson(path.join(target, '.mcp.json'), (data) => {
  data.mcpServers ??= {};
  data.mcpServers.kaspr = { command: 'node', args: [forward(path.join(here, 'channel.js'))] };
});

updateJson(path.join(target, '.claude', 'settings.local.json'), (data) => {
  const command = `node "${forward(path.join(here, 'hook.js'))}"`;
  data.hooks ??= {};
  data.hooks.UserPromptSubmit ??= [];
  if (!JSON.stringify(data.hooks.UserPromptSubmit).includes('hook.js')) {
    data.hooks.UserPromptSubmit.push({ hooks: [{ type: 'command', command }] });
  }
});

console.log(`
Done. In ${path.resolve(target)} start Claude Code with:

  claude --dangerously-load-development-channels server:kaspr
`);
