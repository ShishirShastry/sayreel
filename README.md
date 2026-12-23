<div align="center">

<img src="build/icon.svg" width="96" height="96" alt="Sayreel logo">

<h1>Sayreel</h1>

**Meeting notes, dictation and screen videos, made on your own computer.**

A free desktop app that writes down your meetings, types what you say, and records your screen.<br>
No account, no subscription, and nothing you record is uploaded.

[![Licence: MIT](https://img.shields.io/badge/licence-MIT-c8371f)](LICENSE)
![Status: test version](https://img.shields.io/badge/status-test_version-8a6d3b)
![Account: none](https://img.shields.io/badge/account-none-4a6b57)
![Built with Electron and TypeScript](https://img.shields.io/badge/built_with-Electron_and_TypeScript-44546a)

[**Website**](https://shishirshastry.github.io/sayreel/) · [**Download**](#download) · [What it does](#what-it-does) · [Chrome extension](#chrome-extension) · [Privacy](#privacy) · [Run it from the source](#run-it-from-the-source) · [Where it stands](#where-it-stands)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/meeting-dark.webp">
  <img src="docs/pictures/meeting-light.webp" width="900" alt="A meeting in Sayreel, with its summary, action items and transcript">
</picture>

</div>

## Download

| Windows 10 and 11 | Mac with an Apple chip | Linux |
|---|---|---|
| [Installer](https://github.com/ShishirShastry/sayreel/releases/download/v0.1.0/Sayreel-0.1.0-win-x64-setup.exe) | [Disk image](https://github.com/ShishirShastry/sayreel/releases/download/v0.1.0/Sayreel-0.1.0-mac-arm64.dmg) | [AppImage](https://github.com/ShishirShastry/sayreel/releases/download/v0.1.0/Sayreel-0.1.0-linux-x86_64.AppImage) or [.deb](https://github.com/ShishirShastry/sayreel/releases/download/v0.1.0/Sayreel-0.1.0-linux-amd64.deb) |

This is a first test version. It has not been tried in real calls yet, so keep your own notes in an important one. [Where it stands](#where-it-stands) has the details.

Sayreel has no paid certificate, so your system warns you at the first start. On Windows, choose **More info**, then **Run anyway**. On a Mac, open it once, then choose **Open Anyway** under **System Settings > Privacy & Security**.

## Why Sayreel

Recordings of meetings and screens are often private. Sayreel handles them where they are made: the models that turn speech into text and write the summaries run on your computer.

| | |
|---|---|
| **One app** | Meetings, dictation, screen videos and screenshots share one window and one set of models. |
| **No one extra in the call** | It records your microphone and your computer's sound. No bot joins. |
| **Works offline** | Once the models are downloaded, you don't need the internet. |
| **Free and open** | MIT licence. There is no paid version. |

## What it does

### Meetings

- **Live transcript** while you talk, then a summary and action items when you stop. Press <kbd>M</kbd> to mark a moment you want to find again.
- **Six kinds of summary:** general, one to one, sales call, interview, stand-up and class. You can also describe your own.
- **Ask a question** about one meeting or all of them, and search everything that was said.
- **Translate** a transcript into any of 26 languages, among them Hindi, Kannada, Tamil, Spanish and Japanese. Lines the app doubts are marked for you to check.
- **Import** a recording you already have: WAV, MP3, M4A, AAC, OGG, Opus, FLAC, MP4, MOV, M4V, WebM or MKV.
- **Export** to Word, Markdown, plain text, subtitles (SRT), WAV or JSON.

Sayreel can notice when a call starts and offer to record it. It never starts a recording by itself.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/meetings-dark.webp">
  <img src="docs/pictures/meetings-light.webp" width="900" alt="The list of meetings, with search">
</picture>

### Dictation

Press <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd>, speak, and press it again. The text appears at your cursor, in the app you are using.

- **Four styles:** clean, word for word, formal and casual. Each app can have its own.
- **Tidy English:** filler words, repeats and spoken corrections are cleaned up. These rules work for English only.
- **Your words:** add names and terms it should know, and snippets for text you use often.
- **Speak one language, write another,** with a text model installed.
- **History** stays on your computer, and you can turn it off.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/dictation-history-dark.webp">
  <img src="docs/pictures/dictation-history-light.webp" width="900" alt="The history of dictated texts">
</picture>

### Screen videos

Press <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>2</kbd> to record a screen, a window or an area, with your camera, microphone and computer sound if you want them.

- **Zooms** are added where you click, and you can change or remove each one.
- **Edit** with cuts, speed from 0.5× to 8×, blur, highlights, camera layouts, backgrounds and music.
- **Edit by text:** make captions, delete words to cut the video, and remove filler words and long pauses.
- **Shapes** for wide, tall and square videos: 16:9, 9:16, 1:1, 4:3 and 4:5.
- **Export** to MP4, HEVC, WebM, MOV or GIF, up to 4K and 60 frames a second, or only the sound as M4A or WAV. Which formats you get depends on your computer.

The app may keep the shortcuts you press, so that a video can show them. It never keeps what you type.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/video-editor-dark.webp">
  <img src="docs/pictures/video-editor-light.webp" width="900" alt="The video editor, with a preview, a timeline and zooms">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/record-screen-dark.webp">
  <img src="docs/pictures/record-screen-light.webp" width="900" alt="Choosing what to record">
</picture>

### Screenshots

Press <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>1</kbd> and drag over an area. You can also take a window or a whole screen, with a timer if you need one. The picture is copied and saved right away.

- **Mark it up** with arrows, boxes, lines, a pen, text, numbered steps and highlights.
- **Hide things** with blur. In the copy you save, the blurred part can't be brought back; the original file stays unchanged.
- **Crop** it, put it on a background, and save it as PNG, JPEG or WebP.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/screenshot-editor-dark.webp">
  <img src="docs/pictures/screenshot-editor-light.webp" width="900" alt="A screenshot with an arrow and numbered steps in the editor">
</picture>

<sub>The people, meetings and texts in these pictures are made up.</sub>

## Chrome extension

The extension notices when you join a call in Google Meet, Zoom or Teams in your browser, and offers to record it with the app. While you record, it tells the app who is talking, so the transcript can show names. It works in Chrome 116 or newer, Edge, Brave and Chromium.

On call pages it looks at the Leave button, the meeting's title and who is talking. It doesn't read the chat or the captions. Its only permission is to talk to the Sayreel app.

It is not in the Chrome Web Store, so you add it by hand:

1. In Sayreel, open **Settings** and turn on **Chrome extension**.
2. In the browser, open `chrome://extensions` and turn on **Developer mode**.
3. Press **Load unpacked** and choose the [`extension`](extension) folder.
4. Reload call pages that were already open.

[More about the extension](extension/README.md)

## Privacy

- **Recordings, transcripts, videos and screenshots stay on your computer.** There is no Sayreel server.
- **The app goes online only to download its models,** from GitHub and Hugging Face, when you ask for one.
- **You can delete everything.** Meetings, videos and screenshots you delete go to your system's bin.

Tell people before you record them. In many places the law requires it.

## Models

Sayreel needs a speech model to turn speech into text. A text model is optional: it writes better summaries, answers questions and translates. Without one, a summary is made of key sentences from the meeting. You choose and download both in the app.

| Speech model | Download | Good for |
|---|---|---|
| Parakeet v3 | 465 MB | English and 24 other European languages. Fast, with live text. |
| Qwen3-ASR | 838 MB | Hindi and English mixed, and 28 more languages. Slower. |
| Whisper turbo | 538 MB | About 95 languages, Kannada, Tamil and Telugu among them. Slower, and can leave words out. |

| Text model | Download | Good for |
|---|---|---|
| Gemma 4 E4B | 4.2 GB | Recommended. Best with 16 GB of memory. |
| Qwen 3.5 4B | 2.9 GB | Summaries and answers. Often wrong in Kannada. |
| Qwen 3.5 2B | 1.3 GB | Computers with 8 GB of memory. |
| Hy-MT3 7B | 5.2 GB | Translation only. |

The first speech model also brings about 39 MB of helper files. Models make mistakes: in our tests, translations into Hindi and Kannada had some errors. Check names, numbers and anything important.

## Run it from the source

You need [Node.js](https://nodejs.org) 22.12 or newer, in an even-numbered version. On a Mac you also need macOS 13 or newer.

```sh
git clone https://github.com/ShishirShastry/sayreel.git
cd sayreel
npm install
npm run dev
```

The first start downloads Electron, so it takes longer. The app then helps you with permissions and models.

**On a Mac,** run `bash native/mac/build.sh` once before you record your screen. It builds a small program that keeps the pointer out of the recording, so the editor can draw it smoothly. It needs Apple's command line tools. Without it, the pointer is recorded as part of the picture.

**On Linux with Wayland,** the app can't follow the pointer in other apps, so clicks don't add zooms, and shortcuts may not work. The buttons in the app do. Dictated text usually goes to the clipboard, and you paste it yourself.

To make an app you can install, run `npm run package -- win` or `linux`. With `mac` you get an unsigned zip, and the command that signs it and makes a `.dmg` is printed at the end.

## Where it stands

Version 0.1.0 is a test version. Nobody has used it in a real call in Google Meet, Zoom or Teams yet, or with many different microphones.

- **Windows:** automatic tests on a real Windows desktop dictate into another app, record a meeting and the screen, export a video, take a screenshot and import a file, with real speech models and a pretend microphone. They pass. The computer's own sound and graphics cards have not been tried.
- **macOS:** the installed app starts and every page opens. Recording, dictation and transcription have not been tried on a Mac. There is no version for Intel Macs. macOS asks for the microphone and screen permissions again after each new version, because the app is only signed ad hoc.
- **Linux:** automatic tests use the whole app on a virtual screen, with real speech models and made-up sound. They cover a call, dictation, a meeting, an import, a screen video, screenshots, the Chrome extension and recovery after a crash, and they pass. Nobody has used it on a real Linux desktop yet.

Found a problem? [Open an issue](https://github.com/ShishirShastry/sayreel/issues) and say which system you use.

## Work on it

| Command | What it does |
|---|---|
| `npm run dev` | Starts the app and reloads it as you edit |
| `npm test` | Runs the unit tests |
| `npm run typecheck` | Checks the types |
| `npm run verify` | Checks the types, runs the unit tests and builds |
| `npm run extension` | Packs the Chrome extension as a zip |

<details>
<summary>What is in each folder</summary>

| Folder | Contents |
|---|---|
| `src/main` | The app's own work: one folder for each feature |
| `src/renderer` | Windows, pages and the video engine |
| `src/shared` | Types and requests used by both |
| `extension` | The Chrome extension |
| `native` | Small programs that record the screen without the pointer |
| `tests` | Unit tests, and tests that use the whole app |

</details>

[ARCHITECTURE.md](ARCHITECTURE.md) explains how the parts fit together.

## Licence

Sayreel is free under the [MIT licence](LICENSE). The models and the parts made by others have their own licences, which the app shows.
