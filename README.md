# Sayreel

Meeting notes, dictation and screen videos in one free desktop app for Windows, macOS and Linux. Speech and text are handled on your own computer. There is no account and nothing is uploaded; the app only goes online to download its speech and text models.

**Early development.** There is no release yet. It has been tried on Linux; macOS and Windows are being tested.

- **Meetings:** records your microphone and your computer's sound, without a bot in the call. Live transcript, speakers, summary, action items, translation, search, and export to Word and other formats.
- **Dictation:** speak in any app and tidy text appears at your cursor.
- **Screen videos:** records your screen, camera and sound, zooms in on clicks, and adds backgrounds, captions and cuts in a simple editor.
- **Screenshots:** an area, a window or the whole screen, with arrows, text, blur and backgrounds.

Tell people before you record them. In many places the law requires it.

## Run it

You need Node 22 or newer.

```sh
npm install
npm run dev
```

`npm test` runs the unit tests, `npm run typecheck` checks the types, and `npm run package -- <mac|win|linux>` makes an app. [ARCHITECTURE.md](ARCHITECTURE.md) explains how the parts fit together.

## Licence

[MIT](LICENSE). The speech and text models have their own licences, shown in the app.
