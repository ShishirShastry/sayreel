//! The pipe to the app's logic, which runs in Node. A message is: length of all, length of the head (both u32, little endian), head (JSON), body (bytes).
use serde_json::Value;
use std::io::{self, Read, Write};
use std::process::ChildStdin;
use std::sync::Mutex;

pub struct Link(Mutex<Option<ChildStdin>>);

impl Link {
    pub fn new(input: ChildStdin) -> Self {
        Self(Mutex::new(Some(input)))
    }
    pub fn send(&self, head: Value, body: &[u8]) {
        let head = head.to_string();
        let mut start = Vec::with_capacity(8 + head.len());
        start.extend_from_slice(&((4 + head.len() + body.len()) as u32).to_le_bytes());
        start.extend_from_slice(&(head.len() as u32).to_le_bytes());
        start.extend_from_slice(head.as_bytes());
        let mut pipe = self.0.lock().unwrap();
        if let Some(p) = pipe.as_mut() {
            if p.write_all(&start).and_then(|_| p.write_all(body)).and_then(|_| p.flush()).is_err() {
                *pipe = None; // Node is gone; its end is noticed where its output is read
            }
        }
    }
}

pub fn read(from: &mut impl Read) -> io::Result<(Value, Vec<u8>)> {
    let mut size = [0u8; 4];
    from.read_exact(&mut size)?;
    let mut all = vec![0u8; u32::from_le_bytes(size) as usize];
    from.read_exact(&mut all)?;
    let bad = || io::Error::new(io::ErrorKind::InvalidData, "not a message");
    let end = 4 + u32::from_le_bytes(all.get(..4).ok_or_else(bad)?.try_into().unwrap()) as usize;
    let head = serde_json::from_slice(all.get(4..end).ok_or_else(bad)?)?;
    all.drain(..end);
    Ok((head, all))
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_what_is_written() {
        let head = br#"{"t":"call"}"#;
        let mut bytes = ((4 + head.len() + 3) as u32).to_le_bytes().to_vec();
        bytes.extend((head.len() as u32).to_le_bytes());
        bytes.extend(head);
        bytes.extend([1, 2, 3]);
        let (h, b) = super::read(&mut &bytes[..]).unwrap();
        assert_eq!(h["t"], "call");
        assert_eq!(b, [1, 2, 3]);
        assert!(super::read(&mut &bytes[..9]).is_err());
    }
}
