# Setting up Kaspr

## For a person

Two ways, same result:

- **On your own (Windows):** double-click **Install Kaspr.cmd**. It checks for [Node.js](https://nodejs.org) 22 or newer (and offers to install it), downloads the speech model, adds the `/kaspr` command, then opens your browser's extensions page with the extension folder on your clipboard. You only have to turn on Developer mode, click **Load unpacked** and paste.
- **With your agent:** give it this folder and say **"Set up Kaspr using SETUP.md."**

Without the double-click file, install Node.js 22 or newer and run `node install.mjs` in this folder.

If you have a zip, unzip it first, somewhere the folder can stay.

## For the agent

Kaspr is a browser extension plus a local helper: the user talks, points and draws on a web prototype, and the notes arrive in an agent session. Set it up like this.

1. **Check the folder is in a permanent place** (not a temporary or Downloads folder that gets cleared). `/kaspr` stores its absolute path. If it needs to move, ask the user where, and move it first.
2. **Check Node.js** with `node --version`. It must be 22 or newer. If it is missing or older, ask the user before installing anything (on Windows: `winget install OpenJS.NodeJS.LTS`), then use a new shell.
3. **Run the installer** from this folder: `node install.mjs`
   It installs the helper's packages, downloads the speech model if it is not already there (about 740 MB from huggingface.co, checksum verified), checks that it loads, runs the tests, and adds the `/kaspr` command to `~/.claude/skills/kaspr/`.
   Tell the user about the download before you start, and allow several minutes (use a long timeout or run it in the background).
4. **Walk the user through loading the extension.** You cannot do this for them: browsers require a person. Give them the steps the installer prints, with the full path of the `extension` folder, one step at a time.
5. **Verify together.** Ask the user to type `/kaspr` (or link this session yourself by following `~/.claude/skills/kaspr/SKILL.md`), open any web page they are working on, click the Kaspr icon, allow the microphone, record one sentence and press Send. Confirm the notes arrived.

### If something fails

- **Speech engine does not load on Windows:** install the current [Visual C++ runtime](https://aka.ms/vs/17/release/vc_redist.x64.exe) (ask first), then run the installer again.
- **`koffi` tries to compile and asks for CMake:** `helper/package.json` pins a version that avoids this. Run `npm ci`, not `npm update`.
- **The panel says "Run /kaspr first":** no session is listening. Link one.
- **Port 47600 in use:** another session is listening; linking a new one takes over.

### Not Claude Code?

The `/kaspr` command is specific to Claude Code. The helper itself is `node helper/src/listen.js <project folder>`: it waits for one recording, prints the notes and exits. An agent that can run it in the background and react when it exits can use it the same way. This has not been tried.

Developed and tried on Windows only.
