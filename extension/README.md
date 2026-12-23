# Sayreel for Chrome

Notices when you join a call in Google Meet, Zoom or Teams, and records it with the Sayreel app when you press Record. It needs the free [Sayreel app](https://github.com/ShishirShastry/sayreel). It also works in Edge, Brave and Chromium.

## Add it by hand

1. In Sayreel, open Settings and turn on **Chrome extension**.
2. In the browser, open `chrome://extensions` and turn on **Developer mode**.
3. Press **Load unpacked** and choose this folder (`extension`).
4. Reload call pages that were already open.

## What it does with the page

On call pages it looks for the Leave button, the title of the meeting, and who is talking while you record. It gives these to the app on your computer and to nobody else. It doesn't read the chat or captions, and it never records by itself. Tell the others that you are recording.

The only permission is to talk to the Sayreel app. There is no server and no account.

## For developers

- `call.js` runs on call pages, `background.js` passes messages, `popup.*` is the toolbar button. No build step; `npm run extension` makes a zip in `dist/`.
- The app's side is `src/main/extension`. The browser starts `host.cjs` there with the app's own program running as Node, and it reaches the app through a private socket.
- `key` in the manifest keeps the extension's id the same everywhere; `EXTENSION_ID` in `src/main/extension/install.ts` follows from it.
- `node tests/journeys/extension.mjs` tries all of it with made-up call pages.
