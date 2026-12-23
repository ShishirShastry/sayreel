/**
 * Where the next piece of sound goes, in samples. Sound cards run slightly fast or slow, and Windows sends nothing at all
 * while the computer is silent, so the count is held against the clock: silence is added or a little sound is left out.
 */
export function alignSound(written: number, wanted: number, length: number, rate: number, fresh: boolean): { silence: number; skip: number } {
  const off = wanted - written
  // Small differences are only uneven delivery. Right after a start or a pause the place has to be exact.
  if (Math.abs(off) <= (fresh ? 0 : rate * 0.05)) return { silence: 0, skip: 0 }
  return off > 0 ? { silence: off, skip: 0 } : { silence: 0, skip: Math.min(length, -off) }
}

/** The rectangle that fits a picture into a frame without stretching */
export function fit(w: number, h: number, width: number, height: number): [number, number, number, number] {
  const s = Math.min(width / w, height / h)
  return [(width - w * s) / 2, (height - h * s) / 2, w * s, h * s]
}
