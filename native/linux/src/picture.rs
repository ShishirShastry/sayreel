use crate::{Code, Res};

/// Four bytes for each point (blue, green, red, unused), rows without gaps
#[derive(Default)]
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl Picture {
    /// Takes over the new points. false when nothing changed.
    pub fn update(&mut self, width: u32, height: u32, data: &[u8]) -> bool {
        if (self.width, self.height) == (width, height) && self.data == data {
            return false;
        }
        (self.width, self.height) = (width, height);
        self.data.clear();
        self.data.extend_from_slice(data);
        true
    }

    pub fn nv12_size(width: u32, height: u32) -> usize {
        width.next_multiple_of(4) as usize * height as usize * 3 / 2
    }

    /// The upper left part as video: BT.709 with 16 to 235, one colour for each 2x2 points, placed at the left ones.
    /// GStreamer's own conversion rounds down, which makes white a little yellow.
    pub fn nv12(&self, width: u32, height: u32, out: &mut [u8]) {
        let (w, h, row) = (width as usize, height as usize, self.width as usize * 4);
        let stride = w.next_multiple_of(4);
        let (light, colour) = out.split_at_mut(stride * h);
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get() / 2).clamp(1, 4);
        let pairs = (h / 2).div_ceil(threads);
        std::thread::scope(|scope| {
            let parts = light.chunks_mut(pairs * 2 * stride).zip(colour.chunks_mut(pairs * stride)).zip(self.data.chunks(pairs * 2 * row));
            for ((light, colour), data) in parts {
                scope.spawn(move || {
                    for ((light, colour), rows) in light.chunks_exact_mut(2 * stride).zip(colour.chunks_exact_mut(stride)).zip(data.chunks_exact(2 * row)) {
                        for (light, from) in light.chunks_exact_mut(stride).zip(rows.chunks_exact(row)) {
                            for (y, p) in light[..w].iter_mut().zip(from.chunks_exact(4)) {
                                *y = ((4064 * p[0] as i32 + 40254 * p[1] as i32 + 11966 * p[2] as i32 + (16 << 16) + (1 << 15)) >> 16) as u8;
                            }
                        }
                        let (above, below) = rows.split_at(row);
                        for (x, uv) in colour[..w].chunks_exact_mut(2).enumerate() {
                            let (at, left) = (x * 8, (x * 8).saturating_sub(4));
                            // Eight times the average of the column and half of each neighbour
                            let sum = |i: usize| [above, below].iter().map(|r| r[left + i] as i32 + 2 * r[at + i] as i32 + r[at + 4 + i] as i32).sum::<i32>();
                            let (b, g, r) = (sum(0), sum(1), sum(2));
                            uv[0] = ((28785 * b - 22189 * g - 6596 * r + (128 << 19) + (1 << 18)) >> 19) as u8;
                            uv[1] = ((28784 * r - 26145 * g - 2639 * b + (128 << 19) + (1 << 18)) >> 19) as u8;
                        }
                    }
                });
            }
        });
    }

    fn rgb(&self) -> Vec<u8> {
        self.data.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0]]).collect()
    }

    /// Made smaller, if needed, by averaging the points that fall together
    pub fn within(self, limit: Option<(u32, u32)>) -> Picture {
        let (w, h) = (self.width as usize, self.height as usize);
        let factor = limit.map_or(1.0, |(mw, mh)| (mw as f64 / w as f64).min(mh as f64 / h as f64));
        if factor >= 1.0 {
            return self;
        }
        let small = |n: usize| ((n as f64 * factor).round() as usize).max(1);
        let (sw, sh) = (small(w), small(h));
        let mut data = Vec::with_capacity(sw * sh * 4);
        for y in 0..sh {
            let rows = y * h / sh..((y + 1) * h).div_ceil(sh);
            for x in 0..sw {
                let columns = x * w / sw..((x + 1) * w).div_ceil(sw);
                let mut sum = [0u32; 4];
                for row in rows.clone() {
                    for p in self.data[(row * w + columns.start) * 4..(row * w + columns.end) * 4].chunks_exact(4) {
                        (0..4).for_each(|i| sum[i] += p[i] as u32);
                    }
                }
                let count = (rows.len() * columns.len()) as u32;
                data.extend(sum.map(|s| ((s + count / 2) / count) as u8));
            }
        }
        Picture { width: sw as u32, height: sh as u32, data }
    }

    pub fn save_png(&self, path: &str) -> Res<()> {
        let file = std::fs::File::create(path).code("write", "The picture could not be written")?;
        let mut encoder = png::Encoder::new(std::io::BufWriter::new(file), self.width, self.height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_compression(png::Compression::Fast);
        encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
        let mut writer = encoder.write_header().code("write", "The picture could not be written")?;
        writer.write_image_data(&self.rgb()).code("write", "The picture could not be written")?;
        writer.finish().code("write", "The picture could not be written")
    }

    /// A JPEG in base64, or nothing when there is no picture
    pub fn thumbnail(self, limit: (u32, u32)) -> String {
        if self.data.is_empty() {
            return String::new();
        }
        let small = self.within(Some(limit));
        let mut jpeg = vec![];
        let done = jpeg_encoder::Encoder::new(&mut jpeg, 85).encode(&small.rgb(), small.width as u16, small.height as u16, jpeg_encoder::ColorType::Rgb);
        done.map_or_else(|_| String::new(), |_| gstreamer::glib::base64_encode(&jpeg).to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn converts_colours_exactly() {
        let video = |p: [u8; 4]| {
            let mut out = vec![0; Picture::nv12_size(2, 2)];
            Picture { width: 3, height: 2, data: p.repeat(6) }.nv12(2, 2, &mut out);
            (out[0], out[8], out[9])
        };
        assert_eq!([video([255; 4]), video([0; 4]), video([128; 4])], [(235, 128, 128), (16, 128, 128), (126, 128, 128)]);
        assert_eq!([video([0, 0, 255, 0]), video([255, 0, 0, 0])], [(63, 102, 240), (32, 240, 118)]);
    }
    #[test]
    fn gets_smaller_in_proportion() {
        let data = [[0, 0, 0, 0], [200, 100, 50, 0]].repeat(8).concat();
        let small = Picture { width: 4, height: 4, data }.within(Some((2, 9)));
        assert_eq!((small.width, small.height), (2, 2));
        assert_eq!(small.data, [100, 50, 25, 0].repeat(4));
    }
}
