import { mkdir } from 'node:fs/promises'
import { BrowserWindow, dialog, nativeTheme } from 'electron'
import type { StorageName } from '@shared/types'
import { Storage } from './storage'

/** Before anything else starts: finds the folders and moves what is waiting. Null: the person chose to quit. */
export async function openStorage(data: string): Promise<{ storage: Storage; paths: ReturnType<Storage['paths']> } | null> {
  const storage = new Storage(data)
  let instead: StorageName[] = []
  for (let gone = storage.unreachable(); gone.length; gone = storage.unreachable()) {
    const { response } = await dialog.showMessageBox({
      type: 'warning', title: 'Sayreel', message: `The folder for ${gone.join(' and ')} can’t be found`,
      detail: `${[...new Set(gone.map(storage.folder))].join('\n')}\n\nIs its drive connected? You can also go on without it: Sayreel then uses its standard folder until the next start.`,
      buttons: ['Try again', 'Go on without it', 'Quit'], defaultId: 0, cancelId: 2, noLink: true
    })
    if (response === 2) return null
    if (response === 1) {
      instead = gone
      break
    }
  }
  if (storage.waiting() && !instead.length) {
    const window = progressWindow()
    let told = 0
    const problems = await storage.move((f) => {
      if (Date.now() - told < 200) return
      told = Date.now()
      if (!window.isDestroyed()) void window.webContents.executeJavaScript(`document.querySelector('progress').value = ${f}`).catch(() => {})
    })
    window.destroy()
    if (problems.length) {
      await dialog.showMessageBox({ type: 'warning', title: 'Sayreel', message: 'The files could not be moved', detail: `${problems.join('\n')}\n\nNothing was lost.`, buttons: ['OK'], noLink: true })
    }
  }
  const paths = storage.paths(instead)
  await Promise.all(Object.values(paths).map((p) => mkdir(p, { recursive: true })))
  return { storage, paths }
}

function progressWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 420, height: 130, useContentSize: true, show: false, resizable: false, closable: false, minimizable: false, maximizable: false, fullscreenable: false,
    autoHideMenuBar: true, title: 'Sayreel', webPreferences: { sandbox: true, spellcheck: false }
  })
  const [paper, ink] = nativeTheme.shouldUseDarkColors ? ['#191816', '#f1efe9'] : ['#f6f5f2', '#1d1c1a']
  const page = `<title>Sayreel</title><body style="margin:24px;font:14px system-ui;background:${paper};color:${ink}"><b>Moving your files</b><p>Sayreel opens when this is done.</p><progress value="0" style="width:100%;accent-color:#c8371f"></progress>`
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`).catch(() => {})
  // A move on the same drive is over before anyone could read this.
  setTimeout(() => { if (!window.isDestroyed()) window.show() }, 500)
  return window
}
