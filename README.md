# Kaspr

Talk, point and draw on a live web prototype, and your coding agent gets the feedback as notes it can act on.

Say "make this button green" while pointing at it, and Claude Code receives your words together with the element you meant, its component and source file, and a small picture where one helps. No video is sent. Speech is transcribed on your own computer.

## Requirements

- Windows (the only system it has been tried on)
- [Node.js](https://nodejs.org) 22 or newer
- [Claude Code](https://claude.com/claude-code)
- A Chromium browser: Brave, Chrome or Edge
- About 740 MB for the speech model. A graphics card is optional but much faster

## Install

Download this repository (**Code → Download ZIP**, then unzip) or clone it, and put the folder somewhere it can stay. Then do one of these:

- Double-click **Install Kaspr.cmd**
- Or give the folder to your coding agent and say "Set up Kaspr using SETUP.md"

Either way you finish by loading the `extension` folder in your browser yourself: open the extensions page, turn on **Developer mode**, click **Load unpacked**. Details are in [SETUP.md](SETUP.md).

### By hand

If you would rather not run the installer (install [Node.js](https://nodejs.org) 22 or newer first):

1. Put the folder where it will stay. `/kaspr` remembers its path.
2. In a terminal, go to the `helper` folder and run:

   ```
   npm ci
   node src/install-command.js
   ```

3. Download the speech model, [parakeet-tdt-0.6b-v3-Q8_0.gguf](https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/main/parakeet-tdt-0.6b-v3-Q8_0.gguf) (about 740 MB), and put it in `.kaspr\models` inside your user folder (`C:\Users\<you>\.kaspr\models`). Create the folders if they are not there.
4. Open `brave://extensions` (or `chrome://extensions`, `edge://extensions`), turn on **Developer mode**, click **Load unpacked** and choose the `extension` folder.

## Use

1. In a Claude Code session, type `/kaspr` (add your prototype's folder if the session is not in it).
2. Open your prototype and click the Kaspr icon (**Alt+Shift+F**). The first time, allow the microphone.
3. Press **Record** and talk.
4. Press **Send**. The notes arrive in your session.

| Action | How |
|---|---|
| Point at something | **V**, or hold **Alt**, then click |
| Draw | **P**, or hold **Shift** |
| Record, then send | **R**, or **Alt+Shift+R** |
| Back to the normal pointer | **Esc** |
| Discard or close | **×**, beside the panel when your pointer is on it |
| Move the panel | Drag the cat; double-click it to send it back |

Marker colour and the V / P / R keys can be changed in the extension's **Options**.

## Privacy

- Audio is transcribed locally. It is saved, with the notes and pictures, in a `.kaspr` folder inside your project, which is git-ignored.
- The notes and any pictures your agent opens go to that agent, like anything else in your session.
- Pictures show whatever is on screen there, including anything typed or private, so do not record over real customer data or passwords shown in plain text. The text of a form field you point at is not read.
- The local helper only answers requests that identify themselves as this extension, which web pages cannot fake. Another program already running on your computer could.

## Limits

- Websites only.
- Source file paths need a development build of React, Vue or Svelte. Vue and Svelte are untested.
- Drawings such as underlines and arrows are often reported only as "a line from X to Y".
- This is an early version, developed on one computer.

## Licence

[MIT](LICENSE). The bundled Geist font has its own licence (`extension/fonts/LICENSE.txt`).

## Credits

Speech: NVIDIA Parakeet TDT v3 through [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp). Font: Geist (see `extension/fonts/LICENSE.txt`).
