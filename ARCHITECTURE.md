# Sayreel

A free desktop app for Windows, macOS and Linux with three parts: meeting notes, dictation into any app, and polished screen videos. Everything runs on the person's own computer: no account, no paid service, no uploads. Only model downloads and nothing else touch the network.

The name appears in the interface, the `sayreel-media://` addresses and the `SAYREEL_` test settings only.

## How it fits together

- `src/shared`: `types.ts` (data), `api.ts` (all requests and events between windows and main), `defaults.ts`.
- `src/main`: one folder per feature, each exporting `register(ctx)`. `context.ts` is what a feature gets. Speech and text models run in their own utility process.
- `src/renderer/src/windows/<name>.tsx`: one file per window. `pages/`: pages of the main window. `ui/`: design tokens (`theme.css`) and controls. `lib/api.ts`: `invoke` and `on`.
- `src/renderer/src/video/engine`: draws one finished frame from (project, time). Preview and export share it.
- Stored files: `<userData>/meetings/<id>/meeting.json`, `<userData>/projects/<id>/project.json`, media beside them, shown through `sayreel-media://`.

## Rules

- Must work on Windows, macOS and Linux. Where a system can't do something (for example global key listening on Wayland), say so in the interface and offer another way; never fail silently.
- Only free, permissively licensed packages and models (MIT, Apache, BSD, MPL). No GPL. Never copy names, logos, wording, sounds or artwork of other products.
- Never store or show typed text from key listening: only shortcuts and "was typing" spans.
- Write files safely: new file, then rename. A crash in the middle of a recording must leave a recording that can be recovered.
- Interface: use the tokens and controls in `ui/`; works in light and dark, by keyboard, at 900 px width. Plain short sentences, sentence case, no jargon, no exclamation marks. Errors say what happened and what to do.
- Tests use invented names and made-up audio only.
