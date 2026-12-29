// Applied to both patterns and input. The JS boundary additionally performs
// Unicode NFKC and lowercase before copying UTF-8 into the fixed Wasm buffer.
pub fn fold(c: char) -> Option<char> {
    let c = match c {
        '\u{ff01}'..='\u{ff5e}' => char::from_u32(c as u32 - 0xfee0)?,
        _ => c,
    };
    match c {
        'A'..='Z' => Some(c.to_ascii_lowercase()),
        // Spaces, punctuation, combining marks, format controls and variation selectors.
        c if c.is_whitespace() || c.is_ascii_punctuation() => None,
        '\0'..='\u{1f}'
        | '\u{7f}'..='\u{a0}'
        | '\u{ad}'
        | '\u{b7}'
        | '\u{300}'..='\u{36f}'
        | '\u{61c}'
        | '\u{180e}'
        | '\u{2000}'..='\u{206f}'
        | '\u{25a0}'..='\u{25ff}'
        | '\u{3000}'..='\u{303f}'
        | '\u{30fb}'
        | '\u{fe00}'..='\u{fe0f}'
        | '\u{feff}'
        | '\u{e0000}'..='\u{e01ef}' => None,
        _ => Some(c),
    }
}
