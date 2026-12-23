// The page is complete without this. It draws the voice above the spoken words, plays the scenes when they come into view,
// runs the film while it can be seen, and lets you change the style of the example.
(() => {
  const said = document.getElementById('said')
  const wrote = document.getElementById('wrote')
  const styles = document.getElementById('styles')
  if (!said || !wrote || !styles) return


  // What src/main/llm/rules.ts in the app gives for these spoken words, one result for each style
  const results = {
    clean: wrote.textContent,
    formal: 'So let us move the review to Friday. I am going to send you the slides tonight.',
    verbatim: said.textContent
  }

  const draw = (word) => {
    const bars = [...word.replace(/[^a-z]/gi, '')]
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    const height = 34
    svg.setAttribute('viewBox', `0 0 ${Math.max(1, bars.length) * 9} ${height}`)
    svg.setAttribute('aria-hidden', 'true')
    bars.forEach((letter, i) => {
      // Open vowels are loud, hard consonants are short.
      const loud = 'aeiou'.includes(letter.toLowerCase()) ? 24 : 'mnlrw'.includes(letter.toLowerCase()) ? 17 : 10
      const h = loud + (letter.charCodeAt(0) % 5) * 2
      const bar = document.createElementNS(svg.namespaceURI, 'rect')
      for (const [k, v] of Object.entries({ x: i * 9 + 1, y: (height - h) / 2, width: 5, height: h, rx: 2.5 })) bar.setAttribute(k, v)
      svg.append(bar)
    })
    return svg
  }
  const split = (node, gone) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType !== Node.TEXT_NODE) { split(child, true); continue }
      const parts = child.textContent.split(/(\s+)/).map((part) => {
        if (!part.trim()) return part
        const word = document.createElement('span')
        word.className = gone ? 'word gone' : 'word'
        const voice = draw(part)
        voice.classList.add('a-voice')
        word.append(voice, part)
        if (gone) {
          const cut = document.createElement('i')
          cut.className = 'cut a-line'
          word.append(cut)
        }
        return word
      })
      child.replaceWith(...parts)
    }
  }
  split(said, false)
  said.classList.add('split')
  for (const del of said.querySelectorAll('del')) [...del.querySelectorAll('.cut')].slice(0, -1).forEach((cut) => cut.classList.add('on'))

  // The clean text, in words that can appear one after the other
  const write = (text, start) => {
    let n = 0
    wrote.replaceChildren(...text.split(/(\s+)/).map((part) => {
      if (!part.trim()) return part
      const word = document.createElement('span')
      word.className = 'w a-up'
      word.style.setProperty('--at', start + 75 * n++)
      word.textContent = part
      return word
    }))
  }
  // Long words take longer to say. The corrections follow, and then the text.
  let time = 200
  for (const word of said.querySelectorAll('.word')) {
    word.classList.add('a-fade')
    for (const part of [word, word.querySelector('svg')]) part.style.setProperty('--at', time)
    time += 70 + 32 * word.textContent.length
  }
  time += 250
  for (const cut of said.querySelectorAll('.cut')) { cut.style.setProperty('--at', time); time += 130 }
  const written = time + 200
  write(results.clean, written)

  styles.hidden = false
  styles.addEventListener('change', (e) => {
    document.getElementById('talk').classList.remove('play', 'hold')
    wrote.setAttribute('aria-live', 'polite')
    write(results[e.target.value], 0)
    wrote.classList.add('play')
  })

  const calm = matchMedia('(prefers-reduced-motion: reduce)')
  if (!('IntersectionObserver' in window)) return

  // The film: plays while it can be seen, unless it was stopped by hand or less motion is wanted.
  const film = document.querySelector('.film video')
  const filmButton = document.querySelector('.film-button')
  let stopped = calm.matches
  film.controls = false
  filmButton.hidden = false
  const label = () => {
    filmButton.classList.toggle('stopped', film.paused)
    filmButton.setAttribute('aria-label', film.paused ? 'Play the film' : 'Pause the film')
  }
  label()
  film.addEventListener('play', label)
  film.addEventListener('pause', label)
  const run = () => film.play().catch(label)
  filmButton.addEventListener('click', () => { stopped = !film.paused; if (stopped) film.pause(); else run() })
  new IntersectionObserver(([e]) => { if (!e.isIntersecting) film.pause(); else if (!stopped) run() }, { threshold: 0.35 }).observe(film)

  if (calm.matches) return

  // The bars behind the first picture
  const opening = document.querySelector('.opening')
  const hush = document.querySelector('.hush')
  hush.hidden = false
  hush.addEventListener('click', () => hush.setAttribute('aria-label', opening.classList.toggle('still') ? 'Move the bars' : 'Pause the moving bars'))
  new IntersectionObserver(([e]) => opening.classList.toggle('away', !e.isIntersecting)).observe(opening)

  // The clock on the call button starts when Record is pressed.
  const clock = document.getElementById('clock')
  let ticking
  const tick = () => {
    clearInterval(ticking)
    const start = performance.now() + 1900
    clock.textContent = '00:00'
    ticking = setInterval(() => {
      const s = Math.max(0, Math.floor((performance.now() - start) / 1000))
      clock.textContent = `00:${String(s).padStart(2, '0')}`
      if (s >= 12) clearInterval(ticking)
    }, 200)
  }

  const play = (scene) => {
    scene.classList.remove('play', 'hold')
    wrote.classList.remove('play')
    void scene.offsetWidth
    scene.classList.add('play')
    if (scene.id === 'call') tick()
  }
  // A scene is at its start while its edge comes up, and plays once it is well in view. Before and after, it is finished.
  const done = new WeakSet()
  const near = new IntersectionObserver((all) => {
    for (const e of all) {
      if (done.has(e.target)) continue
      e.target.classList.toggle('play', e.isIntersecting)
      e.target.classList.toggle('hold', e.isIntersecting)
    }
  })
  const seen = new IntersectionObserver((all) => {
    for (const e of all) {
      if (!e.isIntersecting || done.has(e.target)) continue
      done.add(e.target)
      play(e.target)
    }
  }, { rootMargin: '0px 0px -30% 0px' })
  for (const scene of document.querySelectorAll('.scene')) {
    const again = document.createElement('button')
    again.type = 'button'
    again.className = 'again'
    again.textContent = 'Play again'
    again.addEventListener('click', () => {
      if (scene.id === 'talk') { const now = styles.querySelector('input:checked').value; write(results[now], written) }
      play(scene)
    })
    const place = scene.querySelector('.again-place')
    if (place) place.append(again); else styles.append(again)
    near.observe(scene)
    seen.observe(scene)
  }
})()
