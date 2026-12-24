//! The Stream 100's own actions: what Stream Control's knobs and buttons do
//! beyond a Polaris call action, run by the plugin itself rather than the
//! app. Each is an `action` setting value with the `device:` prefix, listed
//! in the manifest's `actions` so the page offers it beside the app's own.
//!
//! - Mute all, mute the selected knobs, solo a knob, push-to-mute (held),
//!   set a knob to the preset volume: volume and mute commands the engine
//!   answers itself.
//! - The pages: the buttons, knob presses and knobs switch to another page's
//!   (`device:page` and `device:page.next` the next one, wrapping round,
//!   `device:page.previous` the one before, `device:page.goto.N` page N).
//! - Nothing: a button that does nothing, on any page.
//! - Discord (mute and deafen on, off or over, push to talk, join or leave a
//!   voice channel, play a soundboard sound): handed to the plugin's
//!   JavaScript, which asks the app to run them through Discord's local RPC
//!   with the Discord application the person connected
//!   (docs/discord-local-rpc.md). While none is connected, the mute and
//!   deafen toggles fall back to the keys Discord's own "Toggle Mute" and
//!   "Toggle Deafen" keybinds are set to ([`discord_keys`]), pressed by the
//!   native side (`native::keys`); the rest need the connection.
//! - Media play/pause, next, previous: the system's media session, run by
//!   the native side (`native::media::control`).
//! - Streaming (OBS Studio through obs-websocket 5, Streamlabs Desktop
//!   through its remote control API): handed to the plugin's JavaScript,
//!   which holds the connection (`any/main.cjs`).

use crate::plugin::label;
use crate::screen::Glyph;
use serde_json::{json, Value};

pub const PREFIX: &str = "device:";

/// A media key the system's media session is asked to press.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaKey {
    PlayPause,
    Next,
    Previous,
}

/// Discord's voice controls. `Mute` and `Deafen` toggle (the ids that came
/// first); `Join` and `Sound` carry their channel or sound in the id.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DiscordAction {
    Mute,
    Deafen,
    MuteOn,
    MuteOff,
    DeafenOn,
    DeafenOff,
    /// Talks while held.
    PushToTalk,
    Leave,
    /// `device:discord.join.<channel id>`.
    Join,
    /// `device:discord.sound.<guild id>.<sound id>` (guild 0: Discord's own sounds).
    Sound,
}

/// What a held push-to-talk sends to the plugin's JavaScript on release.
pub const DISCORD_PTT_RELEASE: &str = "device:discord.ptt.release";

/// A Discord id: digits, at most twenty.
fn snowflake(text: &str) -> bool {
    !text.is_empty() && text.len() <= 20 && text.bytes().all(|byte| byte.is_ascii_digit())
}

/// A key a [`Keys`] combination ends with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub enum Key {
    F13,
    F14,
}

/// A key pressed with Ctrl and Shift held.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Keys {
    pub ctrl: bool,
    pub shift: bool,
    pub key: Key,
}

/// The keys each Discord toggle sends: Ctrl+Shift+F13 and Ctrl+Shift+F14, a
/// combination no keyboard has and no app takes, so it reaches only the
/// keybind it was recorded for (Discord records it from the button itself).
/// Only the two toggles have a keybind; the rest need the local RPC.
pub fn discord_keys(action: DiscordAction) -> Option<Keys> {
    let key = match action {
        DiscordAction::Mute => Key::F13,
        DiscordAction::Deafen => Key::F14,
        _ => return None,
    };
    Some(Keys {
        ctrl: true,
        shift: true,
        key,
    })
}

/// What a `device:` action does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceAction {
    MuteAll,
    MuteSelected,
    /// Knob index 0-3.
    Solo(usize),
    /// Muted while held, unmuted on release.
    HoldToMute(usize),
    Preset(usize),
    Page,
    PageNext,
    PagePrevious,
    /// Page 1 to [`MAX_DEVICE_PAGES`](crate::settings::MAX_DEVICE_PAGES).
    PageGoto(u8),
    /// Does nothing, on purpose.
    Nothing,
    Media(MediaKey),
    Discord(DiscordAction),
    /// A streaming app action, run by the plugin's JavaScript.
    Stream(&'static str),
}

impl DeviceAction {
    /// Whether it lasts while its control is held and ends when it is let go,
    /// so it cannot be one step of a list.
    pub fn is_held(self) -> bool {
        matches!(
            self,
            DeviceAction::HoldToMute(_) | DeviceAction::Discord(DiscordAction::PushToTalk)
        )
    }
}

/// The streaming actions, by the name after `device:stream.`.
pub const STREAM_ACTIONS: &[&str] = &[
    "record",
    "stream",
    "scene1",
    "scene2",
    "nextScene",
    "previousScene",
    "muteSource",
];

fn knob_of(rest: &str) -> Option<usize> {
    match rest {
        "1" => Some(0),
        "2" => Some(1),
        "3" => Some(2),
        "4" => Some(3),
        _ => None,
    }
}

fn page_of(rest: &str) -> Option<u8> {
    if rest.starts_with('0') || rest.len() > 2 {
        return None;
    }
    let page: u8 = rest.parse().ok()?;
    (1..=crate::settings::MAX_DEVICE_PAGES as u8)
        .contains(&page)
        .then_some(page)
}

impl DeviceAction {
    pub fn parse(id: &str) -> Option<Self> {
        let rest = id.trim().strip_prefix(PREFIX)?;
        Some(match rest {
            "muteAll" => DeviceAction::MuteAll,
            "muteSelected" => DeviceAction::MuteSelected,
            "page" => DeviceAction::Page,
            "page.next" => DeviceAction::PageNext,
            "page.previous" => DeviceAction::PagePrevious,
            "none" => DeviceAction::Nothing,
            "discord.mute" => DeviceAction::Discord(DiscordAction::Mute),
            "discord.deafen" => DeviceAction::Discord(DiscordAction::Deafen),
            "discord.mute.on" => DeviceAction::Discord(DiscordAction::MuteOn),
            "discord.mute.off" => DeviceAction::Discord(DiscordAction::MuteOff),
            "discord.deafen.on" => DeviceAction::Discord(DiscordAction::DeafenOn),
            "discord.deafen.off" => DeviceAction::Discord(DiscordAction::DeafenOff),
            "discord.ptt" => DeviceAction::Discord(DiscordAction::PushToTalk),
            "discord.leave" => DeviceAction::Discord(DiscordAction::Leave),
            "media.playPause" => DeviceAction::Media(MediaKey::PlayPause),
            "media.next" => DeviceAction::Media(MediaKey::Next),
            "media.previous" => DeviceAction::Media(MediaKey::Previous),
            _ => {
                if let Some(channel) = rest.strip_prefix("discord.join.") {
                    return snowflake(channel)
                        .then_some(DeviceAction::Discord(DiscordAction::Join));
                }
                if let Some(sound) = rest.strip_prefix("discord.sound.") {
                    let (guild, id) = sound.split_once('.')?;
                    return (snowflake(guild) && snowflake(id))
                        .then_some(DeviceAction::Discord(DiscordAction::Sound));
                }
                if let Some(name) = rest.strip_prefix("stream.") {
                    return STREAM_ACTIONS
                        .iter()
                        .find(|known| **known == name)
                        .map(|known| DeviceAction::Stream(known));
                }
                if let Some(page) = rest.strip_prefix("page.goto.") {
                    return page_of(page).map(DeviceAction::PageGoto);
                }
                if let Some(knob) = rest.strip_prefix("solo") {
                    return knob_of(knob).map(DeviceAction::Solo);
                }
                if let Some(knob) = rest.strip_prefix("hold") {
                    return knob_of(knob).map(DeviceAction::HoldToMute);
                }
                if let Some(knob) = rest.strip_prefix("preset") {
                    return knob_of(knob).map(DeviceAction::Preset);
                }
                return None;
            }
        })
    }
}

/// A name in English and Spanish.
type Names = (String, String);

/// Every `device:` action with its name on the page and on the screen
/// (shorter, a column fits about twelve characters), in English and Spanish.
fn catalog() -> Vec<(String, Names, Names)> {
    let fixed = |id: &str, page: (&str, &str), screen: (&str, &str)| {
        (
            format!("{PREFIX}{id}"),
            (page.0.to_owned(), page.1.to_owned()),
            (screen.0.to_owned(), screen.1.to_owned()),
        )
    };
    let mut list = vec![
        fixed(
            "muteAll",
            ("Mute all knobs", "Silenciar todas las ruedas"),
            ("Mute all", "Silenciar"),
        ),
        fixed(
            "muteSelected",
            ("Mute the selected knobs", "Silenciar las ruedas elegidas"),
            ("Mute some", "Silenciar"),
        ),
    ];
    for knob in 1..=4 {
        list.push(fixed(
            &format!("solo{knob}"),
            (
                &format!("Solo knob {knob}"),
                &format!("Solo la rueda {knob}"),
            ),
            (&format!("Solo {knob}"), &format!("Solo {knob}")),
        ));
    }
    for knob in 1..=4 {
        list.push(fixed(
            &format!("hold{knob}"),
            (
                &format!("Hold to mute knob {knob}"),
                &format!("Mantener para silenciar la rueda {knob}"),
            ),
            (&format!("Hold {knob}"), &format!("Mantén {knob}")),
        ));
    }
    for knob in 1..=4 {
        list.push(fixed(
            &format!("preset{knob}"),
            (
                &format!("Knob {knob} to the preset volume"),
                &format!("Rueda {knob} al volumen fijado"),
            ),
            (&format!("Preset {knob}"), &format!("Fijar {knob}")),
        ));
    }
    list.push(fixed(
        "page",
        ("Turn the page", "Pasar de página"),
        ("Page", "Página"),
    ));
    list.push(fixed(
        "page.next",
        ("Next page", "Página siguiente"),
        ("Next page", "Pág. sig."),
    ));
    list.push(fixed(
        "page.previous",
        ("Previous page", "Página anterior"),
        ("Prev. page", "Pág. ant."),
    ));
    for page in 1..=crate::settings::MAX_DEVICE_PAGES {
        list.push(fixed(
            &format!("page.goto.{page}"),
            (
                &format!("Go to page {page}"),
                &format!("Ir a la página {page}"),
            ),
            (&format!("Page {page}"), &format!("Página {page}")),
        ));
    }
    list.push(fixed("none", ("Nothing", "Nada"), ("", "")));
    list.push(fixed(
        "discord.mute",
        ("Discord: mute", "Discord: silenciar"),
        ("Discord mute", "Discord mic"),
    ));
    list.push(fixed(
        "discord.deafen",
        ("Discord: deafen", "Discord: ensordecer"),
        ("Discord deaf", "Discord audio"),
    ));
    list.push(fixed(
        "discord.mute.on",
        ("Discord: mute on", "Discord: silenciar ya"),
        ("Mute on", "Silenciar"),
    ));
    list.push(fixed(
        "discord.mute.off",
        ("Discord: unmute", "Discord: activar el micro"),
        ("Unmute", "Activar mic"),
    ));
    list.push(fixed(
        "discord.deafen.on",
        ("Discord: deafen on", "Discord: ensordecer ya"),
        ("Deafen on", "Ensordecer"),
    ));
    list.push(fixed(
        "discord.deafen.off",
        ("Discord: undeafen", "Discord: activar el audio"),
        ("Undeafen", "Activar audio"),
    ));
    list.push(fixed(
        "discord.ptt",
        (
            "Discord: push to talk (hold)",
            "Discord: pulsar para hablar",
        ),
        ("Push to talk", "Hablar"),
    ));
    list.push(fixed(
        "discord.leave",
        (
            "Discord: leave the voice channel",
            "Discord: salir del canal de voz",
        ),
        ("Leave voice", "Salir voz"),
    ));
    list.push(fixed(
        "media.playPause",
        ("Play or pause", "Reproducir o pausar"),
        ("Play/pause", "Play/pausa"),
    ));
    list.push(fixed(
        "media.next",
        ("Next track", "Pista siguiente"),
        ("Next", "Siguiente"),
    ));
    list.push(fixed(
        "media.previous",
        ("Previous track", "Pista anterior"),
        ("Previous", "Anterior"),
    ));
    list.push(fixed(
        "stream.record",
        ("Start or stop recording", "Grabar o parar"),
        ("Record", "Grabar"),
    ));
    list.push(fixed(
        "stream.stream",
        ("Go live or stop", "Emitir o parar"),
        ("Live", "Emitir"),
    ));
    list.push(fixed(
        "stream.scene1",
        ("Show scene 1", "Mostrar la escena 1"),
        ("Scene 1", "Escena 1"),
    ));
    list.push(fixed(
        "stream.scene2",
        ("Show scene 2", "Mostrar la escena 2"),
        ("Scene 2", "Escena 2"),
    ));
    list.push(fixed(
        "stream.nextScene",
        ("Next scene", "Escena siguiente"),
        ("Next scene", "Sig. escena"),
    ));
    list.push(fixed(
        "stream.previousScene",
        ("Previous scene", "Escena anterior"),
        ("Prev. scene", "Esc. anterior"),
    ));
    list.push(fixed(
        "stream.muteSource",
        (
            "Mute or unmute the stream source",
            "Silenciar la fuente de la emisión",
        ),
        ("Source", "Fuente"),
    ));
    list
}

/// The manifest's `actions`: what an `action` setting may pick beyond the app's.
pub fn manifest_actions() -> Value {
    Value::Array(
        catalog()
            .into_iter()
            .map(|(id, (en, es), _)| {
                let group = if id.contains(":stream.") {
                    "stream"
                } else if id.contains(":discord.") {
                    "discord"
                } else if id.contains(":media.") {
                    "media"
                } else {
                    "device"
                };
                if DeviceAction::parse(&id).is_some_and(DeviceAction::is_held) {
                    json!({ "value": id, "label": label(&en, &es), "group": group, "held": true })
                } else {
                    json!({ "value": id, "label": label(&en, &es), "group": group })
                }
            })
            .collect(),
    )
}

/// A `device:` action's name on the screen, in English and Spanish.
pub fn screen_name(id: &str) -> Option<(String, String)> {
    let id = id.trim();
    match DeviceAction::parse(id) {
        Some(DeviceAction::Discord(DiscordAction::Join)) => {
            return Some(("Join voice".to_owned(), "Unirse voz".to_owned()))
        }
        Some(DeviceAction::Discord(DiscordAction::Sound)) => {
            return Some(("Sound".to_owned(), "Sonido".to_owned()))
        }
        _ => {}
    }
    catalog()
        .into_iter()
        .find(|(known, _, _)| known == id)
        .map(|(_, _, screen)| screen)
}

/// The icon a `device:` action is drawn with; none for one that does nothing.
pub fn glyph(action: DeviceAction) -> Option<Glyph> {
    Some(match action {
        DeviceAction::MuteAll | DeviceAction::MuteSelected | DeviceAction::HoldToMute(_) => {
            Glyph::SpeakerOff
        }
        DeviceAction::Solo(_) => Glyph::Solo,
        DeviceAction::Preset(_) => Glyph::Slider,
        DeviceAction::Page
        | DeviceAction::PageNext
        | DeviceAction::PagePrevious
        | DeviceAction::PageGoto(_) => Glyph::Pages,
        DeviceAction::Nothing => return None,
        DeviceAction::Discord(
            DiscordAction::Mute
            | DiscordAction::MuteOn
            | DiscordAction::MuteOff
            | DiscordAction::PushToTalk,
        ) => Glyph::Mic,
        DeviceAction::Discord(
            DiscordAction::Deafen | DiscordAction::DeafenOn | DiscordAction::DeafenOff,
        ) => Glyph::Deafen,
        DeviceAction::Discord(DiscordAction::Join) => Glyph::Launch,
        DeviceAction::Discord(DiscordAction::Leave) => Glyph::Hangup,
        DeviceAction::Discord(DiscordAction::Sound) => Glyph::Play,
        DeviceAction::Media(MediaKey::PlayPause) => Glyph::Play,
        DeviceAction::Media(MediaKey::Next) => Glyph::Next,
        DeviceAction::Media(MediaKey::Previous) => Glyph::Previous,
        DeviceAction::Stream("record") => Glyph::Record,
        DeviceAction::Stream("stream") => Glyph::Live,
        DeviceAction::Stream("muteSource") => Glyph::SpeakerOff,
        DeviceAction::Stream(_) => Glyph::Scene,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_listed_action_parses_and_nothing_else_does() {
        for (id, _, (en, es)) in catalog() {
            assert!(DeviceAction::parse(&id).is_some(), "{id}");
            assert!(id.len() <= 64, "{id}");
            assert!(
                en.chars().count() <= 13 && es.chars().count() <= 13,
                "{id}: {en} / {es}"
            );
        }
        for id in [
            "device:solo5",
            "device:stream.delete",
            "device:",
            "call.mic",
            "solo1",
            "device:hold0",
        ] {
            assert_eq!(DeviceAction::parse(id), None, "{id}");
        }
        assert_eq!(
            DeviceAction::parse("device:hold3"),
            Some(DeviceAction::HoldToMute(2))
        );
        assert_eq!(
            DeviceAction::parse("device:discord.deafen"),
            Some(DeviceAction::Discord(DiscordAction::Deafen))
        );
        assert_eq!(
            DeviceAction::parse("device:discord.join.199737254929760257"),
            Some(DeviceAction::Discord(DiscordAction::Join))
        );
        assert_eq!(
            DeviceAction::parse("device:discord.sound.0.1"),
            Some(DeviceAction::Discord(DiscordAction::Sound))
        );
        for id in [
            "device:discord.join.",
            "device:discord.join.12a",
            "device:discord.sound.1",
            "device:discord.sound.1.",
            "device:discord.join.123456789012345678901",
        ] {
            assert_eq!(DeviceAction::parse(id), None, "{id}");
        }
        assert_eq!(
            screen_name("device:discord.sound.1.2"),
            Some(("Sound".to_owned(), "Sonido".to_owned()))
        );
        assert_eq!(
            DeviceAction::parse("device:page.previous"),
            Some(DeviceAction::PagePrevious)
        );
        assert_eq!(
            DeviceAction::parse("device:page.goto.10"),
            Some(DeviceAction::PageGoto(10))
        );
        for id in [
            "device:page.goto.0",
            "device:page.goto.11",
            "device:page.goto.01",
            "device:page.goto.",
        ] {
            assert_eq!(DeviceAction::parse(id), None, "{id}");
        }
        assert_eq!(glyph(DeviceAction::Nothing), None);
    }

    #[test]
    fn discord_toggles_send_keys_no_keyboard_has() {
        let mute = discord_keys(DiscordAction::Mute).unwrap();
        let deafen = discord_keys(DiscordAction::Deafen).unwrap();
        assert_eq!(discord_keys(DiscordAction::MuteOn), None);
        assert!(mute.ctrl && mute.shift && deafen.ctrl && deafen.shift);
        assert_eq!((mute.key, deafen.key), (Key::F13, Key::F14));
    }

    #[test]
    fn the_manifest_lists_every_action_once() {
        let list = manifest_actions();
        let ids: Vec<&str> = list
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["value"].as_str().unwrap())
            .collect();
        let unique: std::collections::HashSet<&&str> = ids.iter().collect();
        assert_eq!(unique.len(), ids.len());
        assert!(ids.len() <= 48);
    }
}
