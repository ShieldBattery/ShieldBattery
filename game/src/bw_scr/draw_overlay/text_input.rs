//! Text typed into the overlay's fields: the characters of SC:R's window, which is a Unicode one,
//! and what an input method (Korean, Chinese, Japanese) composes and commits.
//!
//! A character outside the Basic Multilingual Plane comes as two `WM_CHAR`s, its UTF-16 surrogate
//! pair, so a high surrogate is held until the low one after it. An input method's composition is
//! taken from the window's input context as it changes and handed to egui as its pre-edit text,
//! drawn in the field being typed into, and what it commits as text; the window's own composition
//! window is never shown. SC:R may keep its window without an input context outside its chat box,
//! where nothing could be composed, so one is lent to the window while an overlay field has the
//! keyboard and taken away again once none does.

use std::ptr::null_mut;

use egui::{Event, ImeEvent};
use winapi::shared::minwindef::{BOOL, DWORD, LPVOID};
use winapi::shared::windef::{HWND, POINT, RECT};
use winapi::um::imm::{
    CFS_CANDIDATEPOS, CFS_POINT, COMPOSITIONFORM, HIMC, ImmGetContext, ImmReleaseContext,
    ImmSetCompositionWindow,
};

const GCS_COMPSTR: DWORD = 0x0008;
const GCS_RESULTSTR: DWORD = 0x0800;
const IACE_DEFAULT: DWORD = 0x0010;
const NI_COMPOSITIONSTR: DWORD = 0x0015;
const CPS_CANCEL: DWORD = 0x0004;

/// The `CANDIDATEFORM` of the input method API, which says where candidates are listed.
#[repr(C)]
struct CandidateForm {
    index: DWORD,
    style: DWORD,
    current_pos: POINT,
    area: RECT,
}

#[link(name = "imm32")]
unsafe extern "system" {
    fn ImmGetCompositionStringW(himc: HIMC, index: DWORD, buf: LPVOID, len: DWORD) -> i32;
    fn ImmAssociateContextEx(hwnd: HWND, himc: HIMC, flags: DWORD) -> BOOL;
    fn ImmSetCandidateWindow(himc: HIMC, form: *mut CandidateForm) -> BOOL;
    fn ImmNotifyIME(himc: HIMC, action: DWORD, index: DWORD, value: DWORD) -> BOOL;
}

#[derive(Default)]
pub struct TextInput {
    /// The first half of a surrogate pair, until the second comes.
    high_surrogate: Option<u16>,
    /// Whether an input method is composing into the field.
    composing: bool,
    /// The window an input context was lent to while a field has the keyboard.
    lent_to: Option<usize>,
}

impl TextInput {
    /// Takes one UTF-16 unit of a `WM_CHAR` or `WM_IME_CHAR` as text typed, if it completes a
    /// character that types anything. Control characters (Backspace, Tab, Enter, Ctrl chords)
    /// type nothing: what they do arrives as their key.
    pub fn char_unit(&mut self, unit: u16, events: &mut Vec<Event>) {
        let c = match unit {
            0xd800..=0xdbff => {
                self.high_surrogate = Some(unit);
                return;
            }
            0xdc00..=0xdfff => match self.high_surrogate.take() {
                Some(high) => char::decode_utf16([high, unit]).next().and_then(|x| x.ok()),
                None => None,
            },
            _ => {
                self.high_surrogate = None;
                char::from_u32(unit.into())
            }
        };
        if let Some(c) = c.filter(|x| !x.is_control()) {
            events.push(Event::Text(c.into()));
        }
    }

    /// Takes a `WM_IME_COMPOSITION` of `window`, whose `lparam` says what of the composition
    /// changed: what it committed, then what it is composing now.
    pub unsafe fn composition(&mut self, window: HWND, lparam: isize, events: &mut Vec<Event>) {
        unsafe {
            let himc = ImmGetContext(window);
            if himc.is_null() {
                return;
            }
            let flags = lparam as DWORD;
            if flags & GCS_RESULTSTR != 0 {
                let text = composition_string(himc, GCS_RESULTSTR);
                events.push(Event::Ime(ImeEvent::Commit(text)));
                self.composing = false;
            }
            if flags & GCS_COMPSTR != 0 {
                let text = composition_string(himc, GCS_COMPSTR);
                self.composing = !text.is_empty();
                events.push(Event::Ime(ImeEvent::Preedit {
                    text,
                    active_range_chars: None,
                }));
            } else if flags & GCS_RESULTSTR == 0 && self.composing {
                // Neither: the composition was taken back.
                self.composing = false;
                events.push(Event::Ime(ImeEvent::Preedit {
                    text: String::new(),
                    active_range_chars: None,
                }));
            }
            ImmReleaseContext(window, himc);
        }
    }

    /// Takes a `WM_IME_ENDCOMPOSITION`: a composition that ended without committing leaves nothing.
    pub fn end_composition(&mut self, events: &mut Vec<Event>) {
        if std::mem::take(&mut self.composing) {
            events.push(Event::Ime(ImeEvent::Preedit {
                text: String::new(),
                active_range_chars: None,
            }));
        }
    }

    /// Lends `window` an input context while an overlay field has the keyboard, `cursor` being
    /// where its text cursor is in the window's client area, for the input method to put its
    /// candidates beside; takes it back once none has. A composition still going when the field
    /// loses the keyboard is dropped: the field keeps what it showed of it.
    pub unsafe fn update(&mut self, window: HWND, cursor: Option<POINT>) {
        unsafe {
            if window.is_null() {
                return;
            }
            match cursor {
                Some(cursor) => {
                    let mut himc = ImmGetContext(window);
                    if himc.is_null() {
                        ImmAssociateContextEx(window, null_mut(), IACE_DEFAULT);
                        himc = ImmGetContext(window);
                        if !himc.is_null() {
                            debug!("Overlay: lent the window an input context for a text field");
                            self.lent_to = Some(window as usize);
                        }
                    }
                    if himc.is_null() {
                        return;
                    }
                    let mut composition = COMPOSITIONFORM {
                        dwStyle: CFS_POINT,
                        ptCurrentPos: cursor,
                        rcArea: RECT {
                            left: 0,
                            top: 0,
                            right: 0,
                            bottom: 0,
                        },
                    };
                    ImmSetCompositionWindow(himc, &mut composition);
                    let mut candidates = CandidateForm {
                        index: 0,
                        style: CFS_CANDIDATEPOS,
                        current_pos: cursor,
                        area: RECT {
                            left: 0,
                            top: 0,
                            right: 0,
                            bottom: 0,
                        },
                    };
                    ImmSetCandidateWindow(himc, &mut candidates);
                    ImmReleaseContext(window, himc);
                }
                None => {
                    if std::mem::take(&mut self.composing) {
                        let himc = ImmGetContext(window);
                        if !himc.is_null() {
                            ImmNotifyIME(himc, NI_COMPOSITIONSTR, CPS_CANCEL, 0);
                            ImmReleaseContext(window, himc);
                        }
                    }
                    self.high_surrogate = None;
                    if let Some(lent_to) = self.lent_to.take() {
                        ImmAssociateContextEx(lent_to as HWND, null_mut(), 0);
                        debug!("Overlay: took the input context lent to the window back");
                    }
                }
            }
        }
    }
}

/// The composition string `index` (`GCS_COMPSTR` or `GCS_RESULTSTR`) of `himc`.
unsafe fn composition_string(himc: HIMC, index: DWORD) -> String {
    unsafe {
        let bytes = ImmGetCompositionStringW(himc, index, null_mut(), 0);
        if bytes <= 0 {
            return String::new();
        }
        let mut units = vec![0u16; bytes as usize / 2];
        let read = ImmGetCompositionStringW(himc, index, units.as_mut_ptr().cast(), bytes as DWORD);
        units.truncate(read.max(0) as usize / 2);
        String::from_utf16_lossy(&units)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn typed(units: &[u16]) -> Vec<String> {
        let mut input = TextInput::default();
        let mut events = Vec::new();
        for &unit in units {
            input.char_unit(unit, &mut events);
        }
        events
            .into_iter()
            .map(|x| match x {
                Event::Text(text) => text,
                other => panic!("not text: {other:?}"),
            })
            .collect()
    }

    #[test]
    fn any_character_is_typed_and_a_surrogate_pair_as_one() {
        let text = "Мута 뮤탈 微操 🙂";
        let units: Vec<u16> = text.encode_utf16().collect();
        assert_eq!(typed(&units).concat(), text);
        assert_eq!(typed(&"🙂".encode_utf16().collect::<Vec<_>>()), ["🙂"]);
    }

    #[test]
    fn control_characters_and_lone_surrogates_type_nothing() {
        // Backspace, Tab, Enter, Ctrl+A; a low surrogate alone; a high one that a letter follows.
        assert_eq!(typed(&[0x08, 0x09, 0x0d, 0x01]), Vec::<String>::new());
        assert_eq!(typed(&[0xde42]), Vec::<String>::new());
        assert_eq!(typed(&[0xd83d, 0x61]), ["a"]);
    }
}
