#![cfg_attr(target_arch = "wasm32", no_std)]

mod fold;
include!(concat!(env!("OUT_DIR"), "/automaton.rs"));

fn next(state: usize, byte: u8) -> Option<usize> {
    let (start, end) = (NODES[state].0 as usize, NODES[state + 1].0 as usize);
    let edges = &EDGES[start..end];
    let index = edges.binary_search_by_key(&byte, |edge| edge.0).ok()?;
    Some(edges[index].1 as usize)
}

/// Bits are independent. An ambiguous or historical match cannot hide a
/// stronger match later in the input.
pub fn classify(input: &str) -> u8 {
    let mut flags = 0;
    let mut state = 0;
    let mut buffer = [0u8; 4];
    for c in input.chars().filter_map(fold::fold) {
        for byte in c.encode_utf8(&mut buffer).bytes() {
            loop {
                if let Some(child) = next(state, byte) {
                    state = child;
                    flags |= NODES[state].2;
                    break;
                }
                if state == 0 {
                    break;
                }
                state = NODES[state].1 as usize;
            }
        }
    }
    flags
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    const MAX: usize = 65536;
    static mut BUFFER: [u8; MAX] = [0; MAX];

    #[unsafe(no_mangle)]
    pub extern "C" fn input() -> *mut u8 {
        core::ptr::addr_of_mut!(BUFFER).cast()
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn check(len: usize) -> u32 {
        if len > MAX {
            return 2;
        }
        // SAFETY: the exported pointer addresses a static MAX-byte array. The
        // instance has no imports, callbacks, threads or asynchronous exports.
        let bytes = unsafe { core::slice::from_raw_parts(input(), len) };
        core::str::from_utf8(bytes).map_or(2, |s| super::classify(s) as u32)
    }

    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo) -> ! {
        core::arch::wasm32::unreachable()
    }
}

#[cfg(test)]
mod tests {
    use super::classify;
    #[test]
    fn patterns_survive_compilation() {
        for (list, flag) in [
            (include_str!("../lexicon/review.txt"), 1),
            (include_str!("../lexicon/block.txt"), 2),
            (include_str!("../lexicon/konsheng.txt"), 2),
            (include_str!("../lexicon/legacy.txt"), 4),
        ] {
            for word in list
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.starts_with('#'))
            {
                assert_ne!(classify(word) & flag, 0, "{word}");
            }
        }
    }
    #[test]
    fn folding_and_suffixes() {
        for input in [
            "Ｒ－１８Ｇ",
            "r\u{200d} 1_8",
            "rr18",
            "Ｎ.Ｓ。Ｆ・Ｗ",
            "新作・水\u{feff}着",
        ] {
            assert_eq!(classify(input) & 2, 2, "{input}");
        }
        assert_eq!(classify("写生 / 夕日と猫 / 水彩 / Kitchen"), 0);
        assert_eq!(classify("性感, 18禁"), 3);
    }
}
