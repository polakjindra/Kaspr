// Adds the /kaspr command for every Claude Code session:  node src/install-command.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const listen = fileURLToPath(new URL('./listen.js', import.meta.url)).split(path.sep).join('/');
const file = path.join(os.homedir(), '.claude', 'skills', 'kaspr', 'SKILL.md');

fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, `---
name: kaspr
description: Link this session to Kaspr, so design feedback the user records in the browser arrives here.
argument-hint: "[project folder]"
disable-model-invocation: true
---

Link this session to Kaspr.

Run this with the Bash tool and \`run_in_background: true\`:

    node "${listen}" "<project folder>"

The project folder is "$ARGUMENTS" if that is not empty, otherwise the current working directory.

Then tell the user in one line that you are listening, and for which folder. Do not wait or poll: you are woken when the command exits.

When it exits with "KASPR FEEDBACK", first start the same command again in the background, then handle the feedback as its output describes. Keep doing this until the user asks you to stop (stop the background command then).
`);
console.log(`installed ${file}`);
