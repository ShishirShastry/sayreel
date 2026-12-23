import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import type { Piece } from './text'
import { isNoise, textToSentences, tokensToWords, wordsToSentences } from './text'
import { fixText, fixWords, toHotwords } from './dictionary'
import { FRAME, RATE } from './cutter'
import { unit, type Print } from './diarize'
import type { ModelFiles } from './protocol'

/** The parts of sherpa-onnx-node used here; the package has no types of its own that TypeScript can read. */
interface Stream { setOption(key: string, value: string): void; acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void; inputFinished?(): void }
interface Result {
  lang: string; text: string; tokens: string[]; timestamps: number[]; durations: number[]
  segment_texts?: string[]; segment_timestamps?: number[]; segment_durations?: number[]
}
interface Recognizer { createStream(hotwords?: string): Stream; decodeAsync(s: Stream): Promise<Result>; setConfig(c: object): void }
interface Vad { acceptWaveform(s: Float32Array): void; isDetected(): boolean; isEmpty(): boolean; pop(): void }
interface Extractor { createStream(): Stream; isReady(s: Stream): boolean; compute(s: Stream, external: boolean): Float32Array }
interface Sherpa {
  OfflineRecognizer: { createAsync(config: object): Promise<Recognizer> }
  Vad: new (config: object, seconds: number) => Vad
  SpeakerEmbeddingExtractor: new (config: object) => Extractor
}

let sherpa: Sherpa | undefined
const library = (): Sherpa => (sherpa ??= createRequire(import.meta.url)('sherpa-onnx-node') as Sherpa)

const threads = Math.min(6, Math.max(2, Math.floor(availableParallelism() / 2)))
const qwenLanguages: Record<string, string> = {
  en: 'English', hi: 'Hindi', de: 'German', fr: 'French', es: 'Spanish', pt: 'Portuguese', it: 'Italian', nl: 'Dutch', pl: 'Polish', ru: 'Russian', zh: 'Chinese', ja: 'Japanese',
  ko: 'Korean', ar: 'Arabic', tr: 'Turkish', vi: 'Vietnamese', th: 'Thai', id: 'Indonesian', sv: 'Swedish', da: 'Danish', fi: 'Finnish', cs: 'Czech', el: 'Greek', ro: 'Romanian', hu: 'Hungarian', fa: 'Persian'
}
/** Every noun has a capital letter in German, so capitals say nothing there. */
const capitalNouns = new Set(['de', 'lb'])

/** One loaded recognizer. Calls to `recognize` must not overlap. */
export class Engine {
  private extractor: Extractor | undefined
  private language = ''
  private readonly letters: Set<string>

  private constructor(readonly files: ModelFiles, private readonly recognizer: Recognizer, private readonly config: (language: string) => object) {
    const tokens = files.kind === 'parakeet' ? readFileSync(files.tokens, 'utf8') : ''
    this.letters = new Set(tokens.split('\n').map((l) => l.slice(0, l.lastIndexOf(' '))).filter((t) => [...t].length === 1))
  }

  static async load(files: ModelFiles): Promise<Engine> {
    const config = (language: string): object => ({
      featConfig: { sampleRate: RATE, featureDim: 80 },
      modelConfig: {
        ...(files.kind === 'parakeet'
          ? {
              transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
              modelType: 'nemo_transducer',
              ...(files.bpeVocab ? { modelingUnit: 'bpe', bpeVocab: files.bpeVocab } : {})
            }
          : files.kind === 'qwen'
          ? { qwen3Asr: { convFrontend: files.frontend, encoder: files.encoder, decoder: files.decoder, tokenizer: files.tokens, maxTotalLen: 1024, maxNewTokens: 400 } }
          : files.kind === 'cohere'
          ? { cohereTranscribe: { encoder: files.encoder, decoder: files.decoder, language: language || 'en', usePunct: 1, useItn: 1 } }
          : {
              whisper: { encoder: files.encoder, decoder: files.decoder, language, task: 'transcribe', tailPaddings: -1, enableSegmentTimestamps: 1 },
              modelType: 'whisper'
            }),
        tokens: files.kind === 'qwen' ? '' : files.tokens,
        numThreads: threads,
        provider: 'cpu'
      },
      // Beam search is what lets the dictionary steer the model.
      ...(files.kind === 'parakeet' && files.bpeVocab ? { decodingMethod: 'modified_beam_search', maxActivePaths: 4, hotwordsScore: 1.5 } : {})
    })
    return new Engine(files, await library().OfflineRecognizer.createAsync(config('')), config)
  }

  /** Runs once so that the first real words don't wait for memory to be set up. */
  async rehearse(): Promise<void> {
    await this.decode(new Float32Array(RATE), '')
  }

  /** `offset`: where the samples begin, in seconds. At most 30 s at a time. */
  async recognize(samples: Float32Array, offset: number, language = '', dictionary: string[] = []): Promise<{ pieces: Piece[]; language?: string }> {
    const end = offset + samples.length / RATE
    if ((this.files.kind === 'whisper' || this.files.kind === 'cohere') && language !== this.language) {
      this.recognizer.setConfig(this.config(language))
      this.language = language
    }
    // A little silence after the end, so that the last word is complete. None before the start: Parakeet then sometimes hears nothing at all.
    const padded = new Float32Array(samples.length + RATE * 0.4)
    padded.set(samples)
    const result = await this.decode(padded, this.files.kind === 'parakeet' ? toHotwords(dictionary, this.letters) : '', dictionary, language)
    const spoken = result.lang?.replace(/[<|>]/g, '') || undefined
    if (isNoise(result.text)) return { pieces: [], language: spoken }

    if (result.timestamps?.length && result.timestamps.length === result.tokens.length) {
      const words = tokensToWords(result.tokens, result.timestamps, result.durations ?? [], offset)
      for (const w of words) [w.start, w.end] = [Math.min(end, Math.max(offset, w.start)), Math.min(end, Math.max(offset, w.end))]
      return { pieces: wordsToSentences(fixWords(words, dictionary)), language: spoken }
    }
    const fuzzy = !capitalNouns.has(language || spoken || '')
    const texts = result.segment_texts ?? []
    const starts = (result.segment_timestamps ?? [])
    const usable = texts.length > 1 && starts.length === texts.length && starts.every((s, i) => s >= (starts[i - 1] ?? 0) && s < samples.length / RATE)
    const rough: Piece[] = usable
      ? texts.map((text, i) => ({ text, start: offset + starts[i], end: Math.min(end, offset + (starts[i + 1] ?? Infinity)) }))
      : [{ text: result.text, start: offset, end }]
    const pieces = rough
      .map((p) => ({ ...p, text: fixText(p.text.trim(), dictionary, { fuzzy }) }))
      .filter((p) => !isNoise(p.text))
      .flatMap(textToSentences)
    return { pieces, language: spoken }
  }

  private decode(samples: Float32Array, hotwords: string, dictionary: string[] = [], language = ''): Promise<Result> {
    const stream = hotwords ? this.recognizer.createStream(hotwords) : this.recognizer.createStream()
    if (this.files.kind === 'qwen') {
      // This model reads the person's own words as a hint, and may be told the language.
      if (dictionary.length) stream.setOption('hotwords', dictionary.slice(0, 80).join(','))
      if (qwenLanguages[language]) stream.setOption('language', qwenLanguages[language])
    }
    stream.acceptWaveform({ samples, sampleRate: RATE })
    return this.recognizer.decodeAsync(stream)
  }

  /** Voice print of at least 0.3 s of speech */
  print(samples: Float32Array): Print {
    this.extractor ??= new (library().SpeakerEmbeddingExtractor)({ model: this.files.voices, numThreads: 2, provider: 'cpu' })
    const stream = this.extractor.createStream()
    stream.acceptWaveform({ samples, sampleRate: RATE })
    stream.inputFinished?.()
    // Electron does not allow memory from outside its own heap, hence false.
    return unit(this.extractor.compute(stream, false))
  }
}

/**
 * A speech detector for one session. `pause` = seconds of silence that end speech.
 * Quiet voices are made louder for the detector only: it misses them otherwise.
 */
export function detector(model: string, pause: number, threshold = 0.25): (frame: Float32Array) => boolean {
  const vad = new (library().Vad)(
    {
      sileroVad: { model, threshold, minSilenceDuration: pause, minSpeechDuration: 0.1, windowSize: FRAME, maxSpeechDuration: 25 },
      sampleRate: RATE, numThreads: 1, provider: 'cpu'
    },
    60
  )
  let level = 0.1
  return (frame) => {
    let peak = 0
    for (const x of frame) peak = Math.max(peak, Math.abs(x))
    // Follows a louder sound at once and a quieter one within about ten seconds
    level = Math.max(peak, level * 0.997, 0.006)
    const gain = level < 0.3 ? 0.3 / level : 1
    vad.acceptWaveform(gain > 1 ? frame.map((x) => x * gain) : frame)
    while (!vad.isEmpty()) vad.pop()
    return vad.isDetected()
  }
}
