# Screen recording programs

`mac/` (Swift, ScreenCaptureKit) and `win/` (Rust, Windows.Graphics.Capture) record the picture of a screen or window without the pointer. `fake/` speaks the same protocol for tests. The app side is `src/main/recorder/helper.ts`.

    screen-capture --list [--exclude-pid <pid>]
    screen-capture --display <id> | --window <id>  --fps <n> --output <file.mp4> [--wait] [--exclude-pid <pid>]

- `--display`: `CGDirectDisplayID` on a Mac. On Windows an `HMONITOR` as given by `--list`, or a point `x,y` inside the screen in physical pixels.
- `--window`: `CGWindowID` or `HWND`, as a decimal number.
- `--wait`: write nothing before the first `resume`. Without it recording starts at once.
- `--exclude-pid`: leaves out the windows of that process. On Windows a program can't do that for another one, so there it only shortens the list; the app protects its own windows instead (`setContentProtection`).
- `--list` prints one line `{"type":"list","displays":[…],"windows":[{"id","title","app","pid","bounds":{x,y,width,height}}]}` and ends. Bounds are points on a Mac and physical pixels on Windows.

Output, one JSON object per line:

- `ready` with `width`, `height`, `codec`: the first picture has arrived and the file is open.
- `started` with `startedAt` (Date.now() of recorded time 0), `width`, `height`.
- `stopped` with `duration` in seconds, and `reason` (`command`, `input-closed`, or `closed` when the screen or window went away).
- `error` with `code` (`arguments`, `permission`, `unsupported`, `not-found`, `no-picture`, `encoder`, `write`, `capture`) and `message`. The program then ends with code 1; a file already begun stays readable.

Commands, one per line: `pause`, `resume`, `stop`, each optionally followed by the moment it counts from, in Date.now() milliseconds. When the input closes, the program stops and finishes the file, so an app that crashes loses nothing.

Times in the file are recorded time: 0 is `startedAt`, pauses are taken out, and the last picture lasts until the stop. A still screen is written again about once a second, so that the file keeps growing.

## Who uses the microphone (Mac only)

`screen-capture --microphone-users` prints one line for each program that records sound now, then ends: `{"type":"microphone","pid":123,"bundle":"com.google.Chrome.helper"}`. It is how the app notices a call. It needs macOS 14.4, no permission, and reads no sound.

## Without Chromium (the Tauri shell)

Electron could also take still pictures and record the computer's sound. The Tauri shell uses these programs for that, on all three systems.

    screen-capture --list --thumbnails <width>x<height>
    screen-capture --still (--display <id> | --window <id>) [--max <width>x<height>] --output <file.png> [--exclude-pid <pid>]
    screen-capture --sound [--exclude-pid <pid>]

- `--thumbnails`: every display and window in the list also gets `"thumbnail"`: a base64 JPEG no larger than the given size, or `""`. Displays have `"id","name","bounds","scale","primary"`.
- `--still`: one picture at full resolution (or no larger than `--max`), without the pointer. Prints `{"type":"still","width","height","scale"}` when the file is complete, then ends.
- `--sound`: everything the computer plays, without its own process tree where the system can do that. First line on the output: `{"type":"sound","rate":48000,"channels":2,"startedAt":<Date.now() of the first sample>}` and a line end. After it only samples: 32-bit float, little endian, interleaved. While nothing plays it sends silence, so that the amount sent always matches the time passed. It ends when the input closes, or with `stop`. Errors go to the *error output* as one JSON line `{"type":"error","code","message"}`, with exit code 1. It follows the default output when that changes.
- The Linux program (`linux/`) also does `--display`/`--window` recording as described above, on X11 directly and on Wayland through the desktop portal. On Wayland `--display ask` and `--window ask` open the system's own picker.
