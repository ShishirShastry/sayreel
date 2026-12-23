/** The file that starts the app. An AppImage runs from a temporary mount; APPIMAGE is the real file. The Tauri shell names its own program. */
export const appProgram = (): string => process.env.APPIMAGE ?? process.env.SAYREEL_PROGRAM ?? process.execPath
