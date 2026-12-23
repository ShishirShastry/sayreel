/// Recorded time: seconds since the start with the pauses taken out. The same rules as src/main/recorder/timeline.ts.
#[derive(Default)]
pub struct Timeline {
    parts: Vec<(f64, f64, f64)>, // from, to, base
}

impl Timeline {
    pub fn started(&self) -> bool {
        !self.parts.is_empty()
    }
    pub fn running(&self) -> bool {
        self.parts.last().is_some_and(|p| p.1 == f64::INFINITY)
    }
    pub fn resume(&mut self, at: f64) {
        if !self.running() {
            let from = self.parts.last().map_or(at, |p| at.max(p.1));
            self.parts.push((from, f64::INFINITY, self.elapsed(at)));
        }
    }
    pub fn pause(&mut self, at: f64) {
        if let Some(p) = self.parts.last_mut().filter(|p| p.1 == f64::INFINITY) {
            p.1 = at.max(p.0);
        }
    }
    /// Seconds recorded up to this moment
    pub fn elapsed(&self, at: f64) -> f64 {
        self.parts.last().map_or(0.0, |p| p.2 + (at.min(p.1) - p.0).max(0.0))
    }
    /// Recorded time of a moment, or None when nothing was being recorded then
    pub fn at(&self, moment: f64) -> Option<f64> {
        let p = self.parts.iter().rev().find(|p| moment >= p.0)?;
        (moment < p.1).then(|| p.2 + moment - p.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn leaves_out_pauses() {
        let mut t = Timeline::default();
        assert_eq!(t.at(5.0), None);
        t.resume(1.0);
        t.pause(3.0);
        t.resume(10.0);
        assert_eq!((t.at(0.9), t.at(2.0), t.at(5.0), t.at(10.5)), (None, Some(1.0), None, Some(2.5)));
        t.pause(11.0);
        assert_eq!(t.elapsed(99.0), 3.0);
    }
}
