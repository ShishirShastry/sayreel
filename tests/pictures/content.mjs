// The made-up company of the pictures: Tideline runs boat tours. Nobody in here exists.
const line = (start, end, speaker, text) => ({ id: `l${start}`, start, end, speaker, text })
const segments = [
  line(3, 9, 'me', 'Morning, everyone. Today I want to agree on what goes into the spring release.'),
  line(10, 19, 's1', 'The new booking page is ready. In our test, people finished a booking in 40 seconds instead of 95.'),
  line(20, 25, 'me', 'That is a big step. What is still open?'),
  line(26, 39, 's2', 'Group bookings over 12 people don’t work yet. I need about three days for that, so I can show it on Thursday.'),
  line(40, 47, 's1', 'And the calendar is slow when you load a whole year. I would leave that for April.'),
  line(48, 55, 'me', 'Agreed. Group bookings go in, the calendar waits. When do we open bookings for May?'),
  line(56, 68, 's3', 'On March 9. The guides asked us to keep two seats free on every boat until the week before.'),
  line(69, 76, 's2', 'That is a small change. I will add it together with the group bookings.'),
  line(77, 85, 'me', 'Then I will write to the guides today, so that they know.'),
  line(86, 97, 's3', 'I will send the new prices by Wednesday. The sunset sail goes from 45 to 48 euros, everything else stays.'),
  line(98, 104, 's1', 'Do we tell the regular guests before that?'),
  line(105, 114, 'me', 'Yes, a week earlier. They can still book for the old price until the end of February.')
]
const ago = (days, hour, minute = 0) => { const d = new Date(); d.setDate(d.getDate() - days); d.setHours(hour, minute, 0, 0); return d.toISOString() }
const summary = (markdown) => ({ templateId: 'general', source: 'model', createdAt: ago(0, 10), markdown })
const base = { status: 'ready', highlights: [], notes: '', audioFile: 'audio.wav' }
const speakers = { me: 'Anna', s1: 'Ben', s2: 'Priya', s3: 'Mateo' }

export const meetings = [
  { ...base, id: 'm1', title: 'Spring release', createdAt: ago(0, 9, 30), duration: 118, app: 'meet', speakers, transcript: { language: 'en', segments },
    highlights: [{ id: 'h1', start: 48, end: 55 }],
    summary: summary('The team agreed what goes into the spring release. Bookings for May open on **March 9**.\n\n## Decisions\n- Group bookings over 12 people go into this release.\n- The slow calendar waits until April.\n- Two seats stay free on every boat until the week before.\n- The sunset sail goes from 45 to 48 euros. Regular guests can book for the old price until the end of February.\n\n## Good to know\n- The new booking page takes 40 seconds instead of 95.'),
    actions: [
      { id: 'a1', text: 'Show group bookings and the free seats', owner: 'Priya', done: false, at: 26 },
      { id: 'a2', text: 'Write to the guides about the two free seats', owner: 'Anna', done: true, at: 77 },
      { id: 'a3', text: 'Send the new prices by Wednesday', owner: 'Mateo', done: false, at: 86 }
    ] },
  ...[
    ['Guides, weekly', 1, 15, 'zoom', 1510, 'The second boat is back from service on Friday. Ben takes over the morning tour until then.'],
    ['Photos for the new website', 1, 11, 'meet', 1864, 'Clara shows three looks. The team picks the one with the lighthouse and wants fewer words on the first page.'],
    ['Harbour office', 3, 14, 'teams', 2240, 'The pier closes for repairs from April 14 to 18. Tours leave from the north pier in that week.'],
    ['Priya and Anna', 4, 10, 'meet', 1705, 'Priya wants to spend one day a week on the app for guides.'],
    ['Season budget', 6, 13, 'zoom', 2894, 'Fuel costs more than planned. The team moves the new life jackets to March.']
  ].map(([title, days, hour, app, duration, text], i) => ({ ...base, id: `m${i + 2}`, title, createdAt: ago(days, hour), duration, app, speakers, actions: [], transcript: { language: 'en', segments: [line(2, 9, 'me', text)] }, summary: summary(text) }))
]

export const history = [
  ['Hi Clara, the lighthouse look is lovely. Could you send me the pictures in full size by Tuesday?', 'Hi Clara, um, the lighthouse look is lovely. Could you send me the pictures in full size by Monday, no wait, by Tuesday?', 'Mail', 9.2],
  ['Group bookings are ready to try. Please book a boat for 14 people and tell me what feels slow.', 'group bookings are ready to try please book a boat for fourteen people and tell me what feels slow', 'Slack', 8.1],
  ['For the trip on Saturday we need:\n1. Life jackets for 12 people\n2. The first aid box\n3. Sun cream', 'For the trip on Saturday we need one life jackets for twelve people two the first aid box three sun cream', 'Notes', 10.4]
].map(([text, raw, app, duration], i) => ({ id: `d${i}`, createdAt: ago(0, 11 - i, 12), raw, text, app, duration, inserted: true }))

const words = (start, end, text) => { const w = text.split(' '); const each = (end - start) / w.length; return { id: `w${start}`, start, end, text, words: w.map((t, i) => ({ text: t, start: start + i * each, end: start + (i + 0.9) * each })) } }
const move = [[0, 640, 610], [1.2, 560, 420], [2.6, 700, 330], [3.6, 1185, 52], [4.6, 1185, 54], [5.2, 1060, 236], [7.6, 1062, 240], [8.6, 1085, 372], [9.4, 1085, 372], [10.6, 640, 560], [12, 520, 600]]
const place = (t) => {
  const i = Math.max(0, move.findLastIndex(([at]) => at <= t))
  const [a, b] = [move[i], move[i + 1] ?? move[i]]
  const x = b === a ? 0 : (t - a[0]) / (b[0] - a[0])
  const s = x * x * (3 - 2 * x)
  return { t, x: (a[1] + (b[1] - a[1]) * s) / 1280, y: (a[2] + (b[2] - a[2]) * s) / 800 }
}
export const cursor = {
  samples: Array.from({ length: 361 }, (_, i) => place(i / 30)),
  clicks: [3.9, 5.4, 9.1].flatMap((t) => ['down', 'up'].map((type) => ({ ...place(t), button: 'left', type }))), keys: [], typing: [{ start: 5.6, end: 7.3 }]
}
export const video = (style) => ({
  version: 1, id: '20260223-101500-boats', title: 'How to add a booking', createdAt: ago(0, 10, 15), duration: 12, screen: { file: 'screen.mp4', offset: 0, width: 2560, height: 1600 },
  mic: { file: 'mic.m4a', offset: 0 }, cursorFile: 'cursor.json', crop: { x: 0, y: 0, width: 1, height: 1 },
  clips: [{ id: 'c1', start: 0, end: 12, speed: 1 }], zooms: [{ id: 'z1', start: 3.4, end: 9.6, scale: 1.5, mode: 'fixed', x: 0.8, y: 0.3, auto: true }], layouts: [], masks: [],
  style, audio: { micVolume: 1, systemVolume: 0.8, cleanMic: true },
  transcript: { language: 'en', segments: [words(0.4, 3, 'This is what Tideline looks like in the morning.'), words(3.4, 5.2, 'To add a guest, press New booking.'), words(5.5, 8.4, 'Pick the tour, write the name and choose the seats.'), words(8.8, 11, 'That is all. The guide sees it at once.')] }
})
