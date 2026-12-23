// Makes the spoken test files next to this script, with a voice from Piper. Needs a models folder:
//   SAYREEL_MODELS=/path/to/models node fixtures/make-speech.mjs
// The people, the product and the meeting are invented.
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
const models = process.env.SAYREEL_MODELS ?? '/home/user/models'

const sherpa = require('sherpa-onnx-node')
const voice = join(models, 'vits-piper-en_US-libritts_r-medium')
const tts = new sherpa.OfflineTts({
  model: {
    vits: { model: join(voice, 'en_US-libritts_r-medium.onnx'), tokens: join(voice, 'tokens.txt'), noiseScale: 0.667, noiseScaleW: 0.8 },
    numThreads: 2,
    provider: 'cpu'
  }
})

const RATE = 16000
const ANNA = Number(process.env.VOICE_A ?? 3)
const BEN = Number(process.env.VOICE_B ?? 7)

const meeting = [
  ['mic', 'Good morning Ben. Thanks for joining. Today I want to agree on the plan for the Harbor app release.'],
  ['system', 'Morning Anna. The new search is almost done. We fixed most of the bugs last week, but the export to PDF still fails for large files.'],
  ['mic', 'How long do you need for that?'],
  ['system', 'About two days. I will fix the PDF export by Thursday.'],
  ['mic', 'Great. Then I will write the release notes and send them to the team by Friday.'],
  ['system', 'We also need to decide on the price. The survey showed that most customers would pay twelve dollars a month.'],
  ['mic', 'I agree. Let us go with twelve dollars a month, and keep the free plan as it is.'],
  ['system', 'Good, that is decided. Who is going to talk to the beta testers?'],
  ['mic', 'Can you do that? Please email the beta testers before next Tuesday and ask them to try the new search.'],
  ['system', 'Yes, I will email the beta testers on Monday. One risk is the server. It was slow twice this month.'],
  ['mic', 'That worries me too. I will ask Maria to check the server load before the launch on March fourteenth.'],
  ['system', 'Perfect. So the launch date stays March fourteenth. Let us meet again next Wednesday at ten.'],
  ['mic', 'Sounds good. Thank you Ben. Talk to you on Wednesday.']
]
const dictation =
  'Hi Laura, um, thanks for the quick reply. Let us meet on Tuesday, no wait, on Wednesday at three in the afternoon. I will, um, bring the new designs and the budget.'

/** How each line sounds, sentence by sentence (IPA). Piper no longer works this out itself. */
const sounds = {
  "Good morning Ben. Thanks for joining. Today I want to agree on the plan for the Harbor app release.": ["ɡˈʊd mˈɔːɹnɪŋ bˈɛn.", "θˈæŋks fɔːɹ dʒˈɔɪnɪŋ.", "tədˈeɪ aɪ wˈɔnt tʊ ɐɡɹˈiːʲ ɔnðə plˈæn fɚðə hˈɑːɹbɚɹ ˈæp ɹᵻlˈiːs."],
  "Morning Anna. The new search is almost done. We fixed most of the bugs last week, but the export to PDF still fails for large files.": ["mˈɔːɹnɪŋ ˈænə.", "ðə nˈuː sˈɜːtʃ ɪz ˈɔːlmoʊst dˈʌn.", "wiː fˈɪkst mˈoʊst əv ðə bˈʌɡz lˈæst wˈiːk, bˌʌt ðɪʲ ˈɛkspɔːɹt tə pˌiːdˌiːʲˈɛf stˈɪl fˈeɪlz fɔːɹ lˈɑːɹdʒ fˈaɪlz."],
  "How long do you need for that?": ["hˌaʊ lˈɔŋ dˈuː juː nˈiːd fɔːɹ ðˈæt?"],
  "About two days. I will fix the PDF export by Thursday.": ["ɐbˌaʊt tˈuː dˈeɪz.", "aɪ wɪl fˈɪks ðə pˌiːdˌiːʲˈɛf ˈɛkspɔːɹt baɪ θˈɜːzdeɪ."],
  "Great. Then I will write the release notes and send them to the team by Friday.": ["ɡɹˈeɪt.", "ðˈɛn aɪ wɪl ɹˈaɪt ðə ɹᵻlˈiːs nˈoʊts ænd sˈɛnd ðˌɛm tə ðə tˈiːm baɪ fɹˈaɪdeɪ."],
  "We also need to decide on the price. The survey showed that most customers would pay twelve dollars a month.": ["wiːʲ ˈɔːlsoʊ nˈiːd tə dᵻsˈaɪd ɔnðə pɹˈaɪs.", "ðə sˈɜːveɪ ʃˈoʊd ðæt mˈoʊst kˈʌstəmɚz wʊd pˈeɪ twˈɛlv dˈɑːlɚz ɐ mˈʌnθ."],
  "I agree. Let us go with twelve dollars a month, and keep the free plan as it is.": ["aɪ ɐɡɹˈiː.", "lˈɛt ˌʌs ɡˌoʊ wɪð twˈɛlv dˈɑːlɚz ɐ mˈʌnθ, ænd kˈiːp ðə fɹˈiː plˈæn ˌæzɪtˈɪz."],
  "Good, that is decided. Who is going to talk to the beta testers?": ["ɡˈʊd, ðæt ɪz dᵻsˈaɪdᵻd.", "hˌuː ɪz ɡˌoʊɪŋ tə tˈɔːk tə ðə bˈeɪɾə tˈɛstɚz?"],
  "Can you do that? Please email the beta testers before next Tuesday and ask them to try the new search.": ["kæn juː dˈuː ðˈæt?", "plˈiːz ˈiːmeɪl ðə bˈeɪɾə tˈɛstɚz bᵻfˌɔːɹ nˈɛkst tˈuːzdeɪ ænd ˈæsk ðˌɛm tə tɹˈaɪ ðə nˈuː sˈɜːtʃ."],
  "Yes, I will email the beta testers on Monday. One risk is the server. It was slow twice this month.": ["jˈɛs, aɪ wɪl ˈiːmeɪl ðə bˈeɪɾə tˈɛstɚz ˌɔn mˈʌndeɪ.", "wˈʌn ɹˈɪsk ɪz ðə sˈɜːvɚ.", "ɪt wʌz slˈoʊ twˈaɪs ðɪs mˈʌnθ."],
  "That worries me too. I will ask Maria to check the server load before the launch on March fourteenth.": ["ðæt wˈʌɹiz mˌiː tˈuː.", "aɪ wɪl ˈæsk mɚɹˈiːʲə tə tʃˈɛk ðə sˈɜːvɚ lˈoʊd bᵻfˌɔːɹ ðə lˈɑːntʃ ˌɔn mˈɑːɹtʃ fˈɔːɹtiːnθ."],
  "Perfect. So the launch date stays March fourteenth. Let us meet again next Wednesday at ten.": ["pˈɜːfɛkt.", "sˌoʊ ðə lˈɑːntʃ dˈeɪt stˈeɪz mˈɑːɹtʃ fˈɔːɹtiːnθ.", "lˈɛt ˌʌs mˈiːt ɐɡˈɛn nˈɛkst wˈɛnzdeɪ æt tˈɛn."],
  "Sounds good. Thank you Ben. Talk to you on Wednesday.": ["sˈaʊndz ɡˈʊd.", "θˈæŋk juː bˈɛn.", "tˈɔːk tə juː ˌɔn wˈɛnzdeɪ."],
  "Hi Laura, um, thanks for the quick reply. Let us meet on Tuesday, no wait, on Wednesday at three in the afternoon. I will, um, bring the new designs and the budget.": ["hˈaɪ lˈɔːɹə, ˈʌm, θˈæŋks fɚðə kwˈɪk ɹᵻplˈaɪ.", "lˈɛt ˌʌs mˈiːt ˌɔn tˈuːzdeɪ, nˈoʊ wˈeɪt, ˌɔn wˈɛnzdeɪ æt θɹˈiːʲ ɪnðɪʲ ˌæftɚnˈuːn.", "aɪ wˈɪl, ˈʌm, bɹˈɪŋ ðə nˈuː dɪzˈaɪnz ænd ðə bˈʌdʒɪt."]
}

function speak(text, sid) {
  const phonemeCodepoints = sounds[text].map((sentence) => [...sentence].map((c) => c.codePointAt(0)))
  const audio = tts.generate({ text: '', enableExternalBuffer: false, generationConfig: { sid, speed: 1, phonemeCodepoints } })
  const samples = resample(audio.samples, audio.sampleRate)
  let peak = 0
  for (const s of samples) peak = Math.max(peak, Math.abs(s))
  return samples.map((s) => (s / peak) * 0.6)
}

/** 22050 -> 16000 with a windowed sinc */
function resample(input, rate) {
  const ratio = rate / RATE
  const out = new Float32Array(Math.floor(input.length / ratio))
  const cut = 0.95 / ratio
  for (let i = 0; i < out.length; i++) {
    const centre = i * ratio
    let sum = 0
    for (let j = Math.max(0, Math.ceil(centre - 24)); j <= Math.min(input.length - 1, centre + 24); j++) {
      const x = centre - j
      const sinc = x === 0 ? cut : Math.sin(Math.PI * x * cut) / (Math.PI * x)
      sum += input[j] * sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / 24))
    }
    out[i] = sum
  }
  return out
}

function writeWav(name, samples) {
  const data = Buffer.alloc(44 + samples.length * 2)
  data.write('RIFF', 0)
  data.writeUInt32LE(36 + samples.length * 2, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(RATE, 24)
  data.writeUInt32LE(RATE * 2, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(samples.length * 2, 40)
  samples.forEach((s, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), 44 + i * 2))
  writeFileSync(join(here, name), data)
  console.log(name, (samples.length / RATE).toFixed(1), 's')
}

const pieces = []
let at = 0.5
for (const [source, text] of meeting) {
  const samples = speak(text, source === 'mic' ? ANNA : BEN)
  pieces.push({ source, text, start: at, end: at + samples.length / RATE, samples })
  at += samples.length / RATE + 0.45
}
const length = Math.ceil((at + 0.5) * RATE)
// A little room noise, the same on every run
let seed = 1
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.002
const track = (sources) => {
  const out = Float32Array.from({ length }, noise)
  for (const p of pieces) if (sources.includes(p.source)) p.samples.forEach((s, i) => (out[Math.round(p.start * RATE) + i] += s))
  return out
}
writeWav('meeting.wav', track(['mic', 'system']))
writeWav('meeting-mic.wav', track(['mic']))
writeWav('meeting-system.wav', track(['system']))

const spoken = speak(dictation, ANNA)
const dictated = Float32Array.from({ length: spoken.length + RATE }, noise)
spoken.forEach((s, i) => (dictated[i + RATE / 2] += s))
writeWav('dictation.wav', dictated)

const round = (n) => Math.round(n * 100) / 100
writeFileSync(
  join(here, 'speech.json'),
  JSON.stringify({ meeting: pieces.map((p) => ({ source: p.source, start: round(p.start), end: round(p.end), text: p.text })), dictation }, null, 2) + '\n'
)
