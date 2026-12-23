// On call pages only: notices joining and leaving, shows the pill, and tells the app who is talking while it records.
(() => {
  const one = (s) => document.querySelector(s)
  const text = (e) => e?.textContent.trim() || ''

  // What each site offers. Signals that don't depend on the language of the page come first.
  const sites = {
    meet: {
      page: () => /^\/([a-z]{3}-[a-z]{4}-[a-z]{3}|lookup\/)/.test(location.pathname),
      near: () => true,
      leave: () => one('button[jsname="CQylAd"], button[aria-label="Leave call"]') ??
        [...document.querySelectorAll('button i')].find((i) => text(i) === 'call_end')?.closest('button'),
      title: () => (one('[data-meeting-title]')?.dataset.meetingTitle || document.title.replace(/^(Google )?Meet(\s*[-–—:]\s*|$)/, '')).replace(/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/, ''),
      // The small bars beside a name change their class many times a second while that person talks.
      talking(changes) {
        const now = performance.now()
        for (const { target } of changes) {
          const tile = !target.firstElementChild?.firstElementChild && !text(target) && target.closest('[data-participant-id]')
          if (!tile) continue
          const beats = (this.beats.get(target) ?? []).filter((t) => now - t < 700)
          beats.push(now)
          this.beats.set(target, beats)
          if (beats.length < 4) continue
          const name = text(tile.querySelector('.notranslate, [data-self-name]')) || tile.getAttribute('aria-label')
          if (name && name !== tile.querySelector('[data-self-name]')?.dataset.selfName) this.last.set(name, now)
        }
        return [...this.last].filter(([, t]) => now - t < 900).map(([name]) => name)
      },
      beats: new WeakMap(), last: new Map()
    },
    zoom: {
      page: () => /^\/wc\/(\d|join|start)/.test(location.pathname),
      near: () => true,
      leave: () => one('.footer__leave-btn-container button, .footer__leave-btn, #foot-bar button[aria-label="Leave"], button[aria-label="Leave"], button[aria-label="End"]'),
      title: () => document.title.replace(/\s*[-|–]?\s*Zoom( (Web Client|Meeting|Workplace))?$/, ''),
      talking: () => [...document.querySelectorAll('.speaker-active-container__video-frame, .speaker-bar-container__video-frame--active, .gallery-video-container__video-frame--active')]
        .map((e) => text(e.querySelector('.video-avatar__avatar-name, .video-avatar__avatar-footer span')))
    },
    teams: {
      page: () => true,
      near: () => one('#prejoin-join-button, [data-tid="prejoin-join-button"]'),
      leave: () => document.getElementById('hangup-button') ?? one('[data-tid="hangup-main-btn"]'),
      title: () => document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*\|\s*Microsoft Teams.*$/, '').split(' | ').pop().replace(/^(Calendar|Chat|Meet|Calls|Microsoft Teams)$/, ''),
      talking: () => [...document.querySelectorAll('[data-tid="voice-level-stream-outline"].vdi-frame-occlusion')]
        .map((e) => e.closest('[data-stream-type], [data-cid="calling-participant-stream"], [role="menuitem"]')?.getAttribute('aria-label')?.split(',')[0].trim())
    }
  }
  const app = location.hostname === 'meet.google.com' ? 'meet' : location.hostname.endsWith('zoom.us') ? 'zoom' : 'teams'
  const site = sites[app]
  /** A page that changed must never cause an error, only fewer signals. */
  const ask = (what, ...args) => { try { return site[what](...args) } catch { return null } }

  let port
  let off = false // no app here, or the extension was replaced
  let state = { running: false, recording: null }
  let button
  let joined = false
  let told = 'null'
  let gone
  let checked = 0
  let later
  const talking = new Set()

  // ---------- The app ----------
  function connect() {
    port = chrome.runtime.connect({ name: 'call' })
    port.onMessage.addListener((m) => {
      if (m.type === 'missing') { off = true; stop() }
      else if (m.type === 'error') pill?.say(m.text, true)
      else {
        const was = state.recording
        state = m
        listen(!!m.recording && joined)
        if (!was !== !m.recording) pill?.turned(!!m.recording)
        tell()
        show()
      }
    })
    port.onDisconnect.addListener(() => {
      port = undefined
      told = 'null'
      state = { running: false, recording: null }
      if (!chrome.runtime?.id) off = true
      if (off) stop()
      else later ??= setTimeout(check, 1000)
    })
  }
  function send(m) {
    if (off) return
    try {
      if (!port) connect()
      port.postMessage(m)
    } catch { off = true; stop() }
  }
  function tell() {
    const open = ask('page') && (joined || state.recording || ask('near'))
    const call = open ? { app, title: joined ? ask('title') || undefined : undefined, joined } : null
    const now = JSON.stringify(call)
    if (now === told) return
    send({ type: 'call', call })
    told = now
  }

  // ---------- Joining and leaving ----------
  function check() {
    clearTimeout(later)
    later = undefined
    checked = performance.now()
    if (off) return
    button = button?.isConnected ? button : ask('page') ? ask('leave') : null
    if (button) {
      clearTimeout(gone)
      gone = undefined
      if (!joined) {
        joined = true
        listen(!!state.recording)
        show()
      }
    } else if (joined) {
      // Pages draw their buttons anew now and then.
      gone ??= setTimeout(() => {
        gone = undefined
        if (ask('page') && ask('leave')) return check()
        joined = false
        listen(false)
        tell()
        if (state.recording) pill?.say('You left the call. Sayreel is still recording.')
        show()
      }, 1000)
    }
    tell()
  }
  const watcher = new MutationObserver(() => {
    if (joined && button?.isConnected) return
    if (performance.now() - checked > 100) check()
    else later ??= setTimeout(check, 100)
  })
  function start() {
    if (off || !ask('page')) { if (joined || told !== 'null') check(); return watcher.disconnect() }
    watcher.observe(document.documentElement, { childList: true, subtree: true })
    check()
  }
  function stop() {
    watcher.disconnect()
    listen(false)
    pill?.remove()
    pill = undefined
  }

  // ---------- Who is talking ----------
  let hearing = false
  let again
  const ears = new MutationObserver((changes) => heard(changes))
  function listen(on) {
    if (on === hearing) return
    hearing = on
    if (on) {
      ears.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] })
      heard([])
    } else {
      ears.disconnect()
      clearTimeout(again)
      talking.clear()
    }
  }
  function heard(changes) {
    const now = new Set((ask('talking', changes) ?? []).filter(Boolean))
    for (const name of now) if (!talking.has(name)) { talking.add(name); send({ type: 'speaking', name, on: true }) }
    for (const name of talking) if (!now.has(name)) { talking.delete(name); send({ type: 'speaking', name, on: false }) }
    clearTimeout(again)
    if (talking.size && hearing) again = setTimeout(heard, 1000, [])
  }

  // ---------- The pill ----------
  let pill
  let hidden = false
  let mine = false // this page was in the call that is recorded
  function show() {
    mine = joined || (mine && !!state.recording)
    if (!off && mine && (state.recording || !hidden)) (pill ??= makePill()).draw()
    else { pill?.remove(); pill = undefined; if (!joined) hidden = false }
  }

  function makePill() {
    const make = (name, className, parent, words) => {
      const e = document.createElement(name)
      if (className) e.className = className
      if (words) e.textContent = words
      parent?.append(e)
      return e
    }
    const host = make('sayreel-pill')
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; top: 14px; left: 0; right: 0; height: 0; pointer-events: none;'
    const root = host.attachShadow({ mode: 'closed' })
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    root.adoptedStyleSheets = [sheet]
    const box = make('div', 'pill', root)
    const main = make('button', 'main', box)
    const mark = make('span', 'mark', main)
    for (let i = 0; i < 3; i++) make('i', '', mark)
    make('span', 'dot', main)
    const label = make('span', 'label', main)
    make('span', 'stop', main)
    const more = make('div', 'more', box)
    const hint = make('span', 'hint', more)
    hint.setAttribute('role', 'status')
    const close = make('button', 'close', more)
    close.title = 'Hide until the next call'
    close.setAttribute('aria-label', close.title)

    const warning = 'Tell the others that you are recording.'
    let busy = ''
    let quiet
    let clock
    const say = (words, bad = false) => {
      if (bad) busy = ''
      hint.textContent = words
      box.classList.add('open')
      box.classList.toggle('bad', bad)
      clearTimeout(quiet)
      quiet = setTimeout(() => { box.classList.remove('open', 'bad'); hint.textContent = warning }, bad ? 15_000 : 7000)
      draw()
    }
    const draw = () => {
      const { recording } = state
      clearInterval(clock)
      box.classList.toggle('on', !!recording && !busy)
      box.classList.toggle('still', !!recording?.paused)
      main.disabled = !!busy
      if (busy) label.textContent = busy
      else if (recording) {
        const s = Math.max(0, Math.floor(recording.paused ? recording.seconds : (Date.now() - recording.since) / 1000))
        const two = (n) => String(n).padStart(2, '0')
        label.textContent = `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`
        if (!recording.paused) clock = setInterval(draw, 1000)
      } else label.textContent = 'Record'
      const name = recording ? 'Stop recording' : 'Record with Sayreel'
      main.title = recording ? name : `${name}. ${warning}`
      main.setAttribute('aria-label', busy || (recording ? `${name}, ${label.textContent}` : name))
    }
    // Only a real press counts, never one that the page makes up.
    main.addEventListener('click', (e) => {
      if (!e.isTrusted || busy) return
      const { recording, running } = state
      busy = recording ? 'Saving' : running ? 'Starting' : 'Opening Sayreel'
      draw()
      told = 'null' // the title may have come late
      tell()
      send({ type: recording ? 'stop' : 'record' })
    })
    close.addEventListener('click', (e) => { if (e.isTrusted) { hidden = true; show() } })
    document.body.append(host)
    say(warning)
    return {
      say, draw,
      turned: (on) => { busy = ''; say(on ? warning : state.running ? 'Saved. Your notes are being written.' : 'Sayreel was closed. The recording is kept.') },
      remove: () => { clearInterval(clock); clearTimeout(quiet); host.remove() }
    }
  }

  const css = `
    * { box-sizing: border-box; }
    .pill { --surface: #fffefc; --ink: #211f1b; --ink-2: #5e5a52; --accent: #c8371f; --danger: #b3261e; --hover: rgb(60 45 20 / 6%); --focus: #6b655a;
      --shadow: 0 0 0 0.5px rgb(60 45 20 / 14%), 0 2px 6px rgb(60 45 20 / 8%), 0 14px 36px rgb(60 45 20 / 16%);
      pointer-events: auto; display: flex; align-items: center; width: fit-content; max-width: calc(50vw + 36px); height: 38px; margin-left: calc(50vw - 52px); padding: 3px; border-radius: 19px;
      background: var(--surface); color: var(--ink); box-shadow: var(--shadow); animation: in 0.2s cubic-bezier(0.2, 0.7, 0.2, 1);
      font: 14px/1.4 -apple-system, 'Segoe UI Variable Text', 'Segoe UI', Inter, Cantarell, Ubuntu, 'Noto Sans', sans-serif; -webkit-font-smoothing: antialiased; }
    @keyframes in { from { opacity: 0; transform: translateY(-8px); } }
    button { font: inherit; color: inherit; border: 0; background: none; padding: 0; }
    button:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
    .main { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 13px 0 5px; border-radius: 16px; font-weight: 560; white-space: nowrap; font-variant-numeric: tabular-nums; transition: background 0.14s; }
    .main:hover:enabled { background: var(--hover); }
    .main:disabled { color: var(--ink-2); }
    .mark { display: flex; align-items: center; justify-content: center; gap: 1.500px; width: 22px; height: 22px; border-radius: 50%; background: #c8371f; }
    .mark i { width: 2.500px; height: 6px; border-radius: 2px; background: #fff9f2; }
    .mark i:nth-child(2) { height: 12px; }
    .dot, .stop { display: none; }
    .on .mark { display: none; }
    .on .main { padding: 0 10px 0 11px; }
    .on .dot { display: block; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); animation: dot 2s ease-in-out infinite; }
    .on.still .dot { animation: none; background: var(--ink-2); }
    @keyframes dot { 50% { opacity: 0.35; } }
    .on .stop { display: block; width: 10px; height: 10px; margin-left: 3px; border-radius: 2.500px; background: var(--ink); }
    .more { display: flex; align-items: center; min-width: 0; max-width: 0; opacity: 0; overflow: hidden; transition: max-width 0.25s cubic-bezier(0.2, 0.7, 0.2, 1), opacity 0.14s; }
    .open .more, .pill:hover .more, .pill:has(:focus-visible) .more { max-width: 620px; opacity: 1; }
    .hint { min-width: 0; overflow: hidden; padding: 0 5px 0 9px; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--ink-2); }
    .bad .hint { color: var(--danger); }
    .close { position: relative; flex: none; width: 28px; height: 28px; margin-right: 2px; border-radius: 50%; color: var(--ink-2); }
    .close:hover { background: var(--hover); }
    .close::before, .close::after { content: ''; position: absolute; top: 13.250px; left: 9px; width: 10px; height: 1.500px; border-radius: 1px; background: currentColor; transform: rotate(45deg); }
    .close::after { transform: rotate(-45deg); }
    .on .close { display: none; }
    .on .hint { padding-right: 14px; }
    @media (prefers-color-scheme: dark) {
      .pill { --surface: #252421; --ink: #f2efe8; --ink-2: #b9b4a8; --accent: #f0694f; --danger: #f28b82; --hover: rgb(255 245 225 / 8%); --focus: #a8a294;
        --shadow: 0 0 0 0.5px rgb(255 245 225 / 18%), 0 2px 6px rgb(0 0 0 / 24%), 0 14px 36px rgb(0 0 0 / 42%); }
    }
    @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
  `

  // The address changes without a new page.
  window.navigation?.addEventListener('navigatesuccess', start)
  start()
})()
