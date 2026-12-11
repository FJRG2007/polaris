//! Presses a key combination for an app that listens for its own keybind:
//! Discord's "Toggle Mute" and "Toggle Deafen" (`device_actions::discord_keys`).
//!
//! - Windows: `SendInput`, the modifiers down, the key down and up, the
//!   modifiers up, in one call so nothing typed in between lands inside it.
//! - Linux and macOS: not done. Wayland gives no app a way to press keys for
//!   another, and Discord's global keybinds do not work there either; macOS
//!   would need the Accessibility permission for this alone. They answer an
//!   error the plugin logs.

use crate::device_actions::Keys;

pub fn press(keys: Keys) -> Result<(), String> {
    #[cfg(windows)]
    return windows::press(keys);
    #[cfg(not(windows))]
    {
        let _ = keys;
        Err("pressing keys is only done on Windows".into())
    }
}

#[cfg(windows)]
mod windows {
    use crate::device_actions::{Key, Keys};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
        VIRTUAL_KEY, VK_CONTROL, VK_F13, VK_F14, VK_SHIFT,
    };

    fn event(key: VIRTUAL_KEY, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: key,
                    wScan: 0,
                    dwFlags: if up {
                        KEYEVENTF_KEYUP
                    } else {
                        KEYBD_EVENT_FLAGS(0)
                    },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    pub fn press(keys: Keys) -> Result<(), String> {
        let key = match keys.key {
            Key::F13 => VK_F13,
            Key::F14 => VK_F14,
        };
        let mut modifiers = Vec::new();
        if keys.ctrl {
            modifiers.push(VK_CONTROL);
        }
        if keys.shift {
            modifiers.push(VK_SHIFT);
        }
        let mut events: Vec<INPUT> = modifiers.iter().map(|m| event(*m, false)).collect();
        events.push(event(key, false));
        events.push(event(key, true));
        events.extend(modifiers.iter().rev().map(|m| event(*m, true)));
        // SAFETY: `events` is a valid, initialized slice of INPUT for the call's duration.
        let sent = unsafe { SendInput(&events, std::mem::size_of::<INPUT>() as i32) };
        if sent as usize == events.len() {
            Ok(())
        } else {
            Err(format!(
                "Windows took {sent} of {} key events",
                events.len()
            ))
        }
    }
}
