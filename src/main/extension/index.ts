import { join } from 'node:path'
import { app } from 'electron'
import type { BrowserCall, Context } from '../context'
import type { ShellTools } from '../shell'
import { install, uninstall } from './install'
import { Link } from './link'
import { parse, type FromBrowser } from './messages'

/** The browser extension: hears of calls the moment they start, and records on a press. */
export async function register(ctx: Context, { call, onEmit }: Pick<ShellTools, 'call' | 'onEmit'>): Promise<void> {
  const folder = join(ctx.paths.data, 'browser')
  // An AppImage runs from a temporary mount; APPIMAGE is the real file.
  const program = process.env.APPIMAGE ?? process.execPath
  const args = app.isPackaged ? [] : process.argv.slice(1).filter((a) => a !== '--hidden' && !/^--(inspect|remote-debugging)/.test(a))
  let set: string[] = []
  let problem: string | undefined
  /** By browser and page */
  const pages = new Map<string, BrowserCall>()

  const status = () => ({ browsers: set, connected: link.connected, problem })
  const changed = (): void => ctx.emit('extension:changed', status())
  const tellCalls = (): void => ctx.services.calls?.browser([...pages.values()])

  const link = new Link(folder, { program, args }, {
    opened: (browser) => {
      void state().then((s) => link.send(s, browser))
      changed()
    },
    closed: (browser) => {
      for (const key of pages.keys()) if (key.startsWith(`${browser}:`)) pages.delete(key)
      tellCalls()
      changed()
    },
    message: (browser, text) => {
      const m = parse(text)
      if (m) void answer(browser, m).catch((error) => {
        console.error('The browser asked for something that failed:', error)
        link.send({ type: 'error', text: error instanceof Error ? error.message : 'That did not work. Try again in Sayreel.' }, browser)
      })
    }
  })

  const state = async () => {
    const active = await call('meetings:active').catch(() => null)
    return { type: 'state' as const, recording: active && { seconds: active.elapsed, paused: active.paused } }
  }

  async function answer(browser: number, m: FromBrowser): Promise<void> {
    switch (m.type) {
      case 'call': {
        const key = `${browser}:${m.page}`
        pages.delete(key)
        if (m.call) pages.set(key, { ...m.call, page: key })
        return tellCalls()
      }
      case 'speaking':
        if (pages.get(`${browser}:${m.page}`)?.joined) ctx.services.calls?.speaking(m.name, m.on)
        return
      case 'record':
        await call('meetings:start')
        return link.send(await state())
      case 'stop':
        await call('meetings:stop')
        return link.send(await state())
      case 'open': return ctx.showMain()
      case 'screen': return ctx.showMain('recorder')
      case 'screenshot':
        await new Promise((r) => setTimeout(r, 200)) // until the popup is gone from the picture
        return void await call('screenshots:take', 'area', true)
    }
  }

  let last = ''
  onEmit((event) => {
    if (event !== 'meetings:changed' || !link.connected) return
    void state().then((s) => {
      const now = s.recording ? `${s.recording.paused}` : ''
      if (now === last) return
      last = now
      link.send(s)
    })
  })

  const apply = async (): Promise<void> => {
    problem = undefined
    try {
      if (ctx.settings.get().extension) {
        set = await install(folder, program)
        await link.open()
      } else {
        link.close()
        set = []
        await uninstall(folder)
      }
    } catch (error) {
      console.error('The extension could not be set up:', error)
      problem = 'The browser could not be set up. Turn this off and on again.'
    }
    changed()
  }

  ctx.handle('extension:status', status)
  let working = Promise.resolve()
  ctx.settings.onChange((now, before) => { if (now.extension !== before.extension) working = working.then(apply) })
  ctx.onQuit(() => link.close())
  if (ctx.settings.get().extension) await apply()
}
