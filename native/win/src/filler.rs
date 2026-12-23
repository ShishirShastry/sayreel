pub const RATE: f64 = 48000.0;
/// Differences up to this many samples are normal: devices don't tell the time exactly.
const LOOSE: i64 = 240;
/// More than this is a gap. In between, the clocks of the computer and the sound device drift apart.
const GAP: i64 = 2400;

/// Keeps the amount of sound equal to the time passed. Counts samples, one for both channels together.
pub struct Filler {
    start: f64,
    sent: i64,
    /// Silence was sent last, so the next sound may start anywhere
    quiet: bool,
    /// Seconds to wait for sound before silence is sent instead
    late: f64,
}

/// What to do with a piece of sound
#[derive(Debug, PartialEq, Default)]
pub struct Place {
    /// Silence before it
    pub silence: usize,
    /// Samples to leave out at its beginning
    pub skip: usize,
    /// Its last sample is sent again
    pub again: bool,
}

impl Filler {
    pub fn new(start: f64) -> Filler {
        Filler { start, sent: 0, quiet: true, late: 0.1 }
    }

    fn missing(&self, until: f64) -> i64 {
        ((until - self.start) * RATE).round() as i64 - self.sent
    }

    /// Silence to send up to a moment, at most a second at once
    pub fn until(&mut self, moment: f64) -> usize {
        let count = self.missing(moment).clamp(0, RATE as i64);
        self.sent += count;
        self.quiet |= count > 0;
        count as usize
    }
    /// Silence to send when no sound has come
    pub fn idle(&mut self, now: f64) -> usize {
        self.until(now - self.late)
    }

    /// Sound that began at `moment` and has come now
    pub fn place(&mut self, moment: f64, count: usize, now: f64) -> Place {
        // A system that is slow to deliver gets more time, or its sound would always be replaced by silence.
        self.late = self.late.max(now - moment + 0.05).min(1.0);
        let off = self.missing(moment);
        let mut place = Place::default();
        if off > GAP || (self.quiet && off > 0) {
            place.silence = off as usize;
        } else if off < -GAP || (self.quiet && off < 0) {
            place.skip = off.unsigned_abs().min(count as u64) as usize;
        } else if off > LOOSE {
            // One sample at a time can't be heard.
            place.again = count > 0;
        } else if off < -LOOSE {
            place.skip = count.min(1);
        }
        self.quiet = self.quiet && place.skip == count;
        self.sent += (place.silence + count - place.skip) as i64 + place.again as i64;
        place
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const NONE: Place = Place { silence: 0, skip: 0, again: false };

    #[test]
    fn sends_silence_while_nothing_plays() {
        let mut f = Filler::new(10.0);
        assert_eq!(f.idle(10.05), 0);
        assert_eq!(f.idle(10.2), 4800);
        assert_eq!(f.idle(10.2), 0);
        assert_eq!(f.until(20.0), 48000);
        assert_eq!(f.sent, 52800);
    }
    #[test]
    fn puts_sound_where_it_belongs() {
        let mut f = Filler::new(0.0);
        // Began before the start
        assert_eq!(f.place(-0.005, 480, 0.01), Place { skip: 240, ..NONE });
        assert_eq!(f.place(0.005, 480, 0.02), NONE);
        // A gap in the sound
        assert_eq!(f.place(1.0, 480, 1.01), Place { silence: 48000 - 720, ..NONE });
        assert_eq!(f.sent, 48480);
        // Silence that was sent too early
        assert_eq!(f.until(1.02), 480);
        assert_eq!(f.place(1.015, 480, 1.03), Place { skip: 240, ..NONE });
        assert_eq!(f.sent, 49200);
    }
    #[test]
    fn follows_a_clock_that_runs_differently() {
        for speed in [0.9998, 1.0002] {
            let mut f = Filler::new(0.0);
            for i in 0..100_000 {
                let moment = i as f64 * 0.01 * speed;
                let p = f.place(moment, 480, moment + 0.02);
                assert_eq!((p.silence, p.skip <= 1), (0, true));
            }
            assert!(f.missing(1000.0 * speed).abs() <= LOOSE + 2);
        }
    }
    #[test]
    fn waits_longer_for_slow_systems() {
        let mut f = Filler::new(0.0);
        let mut lost = 0;
        for i in 0..100 {
            let now = i as f64 * 0.01 + 0.3;
            lost += f.place(i as f64 * 0.01, 480, now).skip;
            f.idle(now);
        }
        assert_eq!(lost, 0);
    }
}
