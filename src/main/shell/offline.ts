import { app, session } from 'electron'

/** Only model downloads may use the network. Call before the app is ready. */
export function offline(): void {
  for (const s of ['disable-component-update', 'disable-background-networking', 'disable-domain-reliability', 'disable-sync', 'no-pings']) app.commandLine.appendSwitch(s)
  // Chromium fetches word lists for the spelling check. macOS has its own check.
  if (process.platform === 'darwin') return
  void app.whenReady().then(() => {
    // Turning it off is not enough: a fetch for the system's language is planned by then. An empty list drops it.
    const { defaultSession } = session
    defaultSession.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/')
    defaultSession.setSpellCheckerEnabled(false)
    defaultSession.setSpellCheckerLanguages([])
  })
}
