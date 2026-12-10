//! The module's settings: the stored values with their defaults, and the
//! declarative schema the plugin settings page draws them from.
//!
//! The schema is data only (switches, choices, sliders, per-knob lists and
//! action pickers), so the page renders it without any code from this module.
//! A rich editor such as a display layout preview is a separate view and is
//! not part of this schema.

use crate::audio::{default_targets, Target};
use crate::encoder::Tuning;
use serde::{Deserialize, Serialize};

/// What the display shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DisplayMode {
    /// The four knobs: what each controls and its volume.
    Mixer,
    /// The people in the current call, falling back to the mixer.
    Call,
    /// What is playing, falling back to the mixer.
    NowPlaying,
    Off,
}

/// A lit button's action: an id from the Polaris deck catalog
/// (`GET /api/deck/actions`, the one the Stream Deck plugin uses, such as
/// `call.mic` or `call.deafen`), or nothing (empty).
pub type ActionId = String;

/// What a knob of a page follows. Wider than [`Target`]: a page can keep
/// what Stream Control had (a hand-picked list of apps by name, the
/// microphone) before the engine drives it, so nothing imported is lost.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PageKnob {
    Category {
        category: String,
        #[serde(default)]
        label: String,
    },
    /// Apps picked by hand, by the name Stream Control shows; one app is a list of one.
    Apps {
        apps: Vec<String>,
        #[serde(default)]
        label: String,
    },
    Program {
        program: String,
        #[serde(default)]
        label: String,
    },
    Microphone {
        #[serde(default)]
        label: String,
    },
    Output {
        #[serde(default)]
        label: String,
    },
    None {
        #[serde(default)]
        label: String,
    },
}

/// What a button of a page does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PageAction {
    /// A Polaris action ([`ActionId`]).
    Action {
        action: ActionId,
    },
    /// A media key: `playPause`, `next` or `previous`.
    Media {
        key: String,
    },
    /// Turn to the `next` or `previous` page.
    Page {
        to: String,
    },
    /// Discord's own mute or deafen (`mute`, `deafen`).
    Discord {
        action: String,
    },
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageButton {
    pub action: PageAction,
    #[serde(default)]
    pub label: String,
    /// The label while the button is on; none keeps one label.
    #[serde(default)]
    pub toggled_label: Option<String>,
}

/// Four knobs and four buttons, the way Stream Control lays a page out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Page {
    pub knobs: [PageKnob; 4],
    pub buttons: [PageButton; 4],
}

/// The most pages the controls may have, as many as Stream Deck offers a profile.
pub const MAX_DEVICE_PAGES: usize = 10;

/// What one page after the first puts on the controls. On that page a button
/// without an action does nothing, a knob press without one mutes what the
/// knob follows, and a knob without a target follows the first page's.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PageControls {
    pub buttons: [Option<ActionId>; 4],
    /// What holding each button runs on this page; none: holding it runs `buttons`.
    pub button_hold: [Option<ActionId>; 4],
    pub knob_press: [Option<ActionId>; 4],
    pub knobs: [Option<Target>; 4],
}

/// Pages that come up while one of `apps` is in front.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    pub name: String,
    pub apps: Vec<String>,
    pub page: u8,
}

/// The most pages kept, as many as Stream Control offers.
pub const MAX_PAGES: usize = 8;
/// The most profiles kept.
pub const MAX_PROFILES: usize = 16;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub enabled: bool,
    pub knobs: [Target; 4],
    pub buttons: [ActionId; 4],
    /// What holding each button for [`crate::engine::HOLD_MS`] runs instead
    /// of its press (Stream Deck's long press); empty: a button only presses.
    pub button_hold: [ActionId; 4],
    /// What pressing each knob runs; empty mutes what the knob follows, as before.
    pub knob_press: [ActionId; 4],
    pub tuning: Tuning,
    pub display: DisplayMode,
    pub brightness: u8,
    /// Every page beyond the live knobs and buttons, as imported from Stream
    /// Control (`clients/desktop/src/main/plugins/hercules-official.ts`, `Layout`).
    pub pages: Vec<Page>,
    pub profiles: Vec<Profile>,
    /// How the screen looks; every value defaults to today's page.
    pub look: crate::theme::Look,
    /// A name typed for each knob, at most [`MAX_KNOB_NAME`] characters; empty
    /// shows what it follows.
    pub knob_names: [String; 4],
    /// How many pages the controls have, 1 to [`MAX_DEVICE_PAGES`]; the
    /// first is `knobs`, `buttons` and `knob_press`.
    pub page_count: u8,
    /// The controls of each page after the first, in order; a page past the
    /// end of the list has nothing of its own.
    pub later_pages: Vec<PageControls>,
    /// The knobs `device:muteSelected` mutes.
    pub mute_selected: [bool; 4],
    /// The volume `device:presetN` sets, 0-100.
    pub preset_volume: u8,
    /// Programs put into or taken out of a category by hand, read from the
    /// `programs` line beside the knobs' own entries ([`crate::audio::overrides`]).
    pub overrides: crate::audio::Overrides,
}

/// The longest knob name, as Stream Control's track name.
pub const MAX_KNOB_NAME: usize = 10;

/// The longest line of programs a page's `apps` knobs share (`programs`).
pub const MAX_APPS_TEXT: usize = 200;

/// A typed knob name kept to what the screen draws: no control characters,
/// trimmed, at most [`MAX_KNOB_NAME`] characters.
pub fn knob_name(text: &str) -> String {
    let name: String = text
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_KNOB_NAME)
        .collect();
    name.trim_end().to_owned()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            knobs: default_targets(),
            buttons: ["call.mic", "call.deafen", "call.camera", "call.hangup"].map(String::from),
            button_hold: Default::default(),
            knob_press: Default::default(),
            tuning: Tuning::default(),
            display: DisplayMode::Mixer,
            brightness: 80,
            pages: Vec::new(),
            profiles: Vec::new(),
            look: crate::theme::Look::default(),
            knob_names: Default::default(),
            page_count: 1,
            later_pages: Vec::new(),
            mute_selected: [true, true, false, false],
            preset_volume: 50,
            overrides: Default::default(),
        }
    }
}

impl Settings {
    /// Reads stored settings; anything missing or out of range takes its
    /// default, so an older or damaged file never turns a guard off.
    ///
    /// Field by field (and knob by knob): one value of the wrong type or past
    /// its type's range (`"brightness": 500`) resets that value only, never
    /// the rest of what the person chose.
    pub fn from_json(json: &str) -> Self {
        let mut settings = Settings::default();
        let Ok(serde_json::Value::Object(stored)) = serde_json::from_str::<serde_json::Value>(json)
        else {
            return settings;
        };
        set(&mut settings.enabled, stored.get("enabled"));
        each(&mut settings.knobs, stored.get("knobs"));
        each(&mut settings.buttons, stored.get("buttons"));
        each(&mut settings.knob_press, stored.get("knobPress"));
        each(&mut settings.button_hold, stored.get("buttonHold"));
        if let Some(serde_json::Value::Object(tuning)) = stored.get("tuning") {
            let target = &mut settings.tuning;
            set(
                &mut target.percent_per_detent,
                tuning.get("percentPerDetent"),
            );
            set(&mut target.dead_band, tuning.get("deadBand"));
            set(&mut target.settle_ms, tuning.get("settleMs"));
            set(&mut target.max_acceleration, tuning.get("maxAcceleration"));
            set(&mut target.max_step, tuning.get("maxStep"));
        }
        set(&mut settings.display, stored.get("display"));
        set(&mut settings.brightness, stored.get("brightness"));
        settings.pages = valid_items(stored.get("pages"), MAX_PAGES);
        settings.profiles = valid_items(stored.get("profiles"), MAX_PROFILES);
        settings
            .profiles
            .retain(|profile| usize::from(profile.page) < settings.pages.len().max(1));
        settings.tuning = settings.tuning.clamped();
        settings.brightness = settings.brightness.clamp(10, 100);
        set(&mut settings.look, stored.get("look"));
        settings.look = settings.look.clone().clamped();
        each(&mut settings.knob_names, stored.get("knobNames"));
        for name in settings.knob_names.iter_mut() {
            *name = knob_name(name);
        }
        set(&mut settings.page_count, stored.get("pageCount"));
        settings.later_pages = valid_items(stored.get("laterPages"), MAX_DEVICE_PAGES - 1);
        if stored.get("pageCount").is_none() {
            settings.carry_second_page(&stored);
        }
        settings.page_count = settings.page_count.clamp(1, MAX_DEVICE_PAGES as u8);
        each(&mut settings.mute_selected, stored.get("muteSelected"));
        set(&mut settings.preset_volume, stored.get("presetVolume"));
        settings.preset_volume = settings.preset_volume.min(100);
        set(&mut settings.overrides, stored.get("overrides"));
        settings
    }

    /// A file from before pages kept one fixed second page (`buttons2`,
    /// `knobPress2`, `knobs2`); it becomes page 2. An empty action there used
    /// the first page's, so it is carried over as that action.
    fn carry_second_page(&mut self, stored: &serde_json::Map<String, serde_json::Value>) {
        let mut buttons: [ActionId; 4] = Default::default();
        let mut presses: [ActionId; 4] = Default::default();
        let mut knobs: [Option<Target>; 4] = Default::default();
        each(&mut buttons, stored.get("buttons2"));
        each(&mut presses, stored.get("knobPress2"));
        each(&mut knobs, stored.get("knobs2"));
        let used = buttons
            .iter()
            .chain(&presses)
            .any(|action| !action.trim().is_empty())
            || knobs.iter().any(Option::is_some);
        if !used {
            return;
        }
        let own = |action: &ActionId, first: &ActionId| {
            Some(if action.trim().is_empty() {
                first.clone()
            } else {
                action.clone()
            })
        };
        self.later_pages = vec![PageControls {
            buttons: std::array::from_fn(|index| own(&buttons[index], &self.buttons[index])),
            button_hold: Default::default(),
            knob_press: std::array::from_fn(|index| own(&presses[index], &self.knob_press[index])),
            knobs,
        }];
        self.page_count = 2;
    }

    /// What `page` (0 the first) puts on the controls, when it is a later page.
    pub fn later_page(&self, page: usize) -> Option<&PageControls> {
        page.checked_sub(1)
            .and_then(|index| self.later_pages.get(index))
    }
}

/// Takes `value` into `slot` when it reads as the slot's type; keeps the slot otherwise.
fn set<T: serde::de::DeserializeOwned>(slot: &mut T, value: Option<&serde_json::Value>) {
    if let Some(read) = value.and_then(|value| T::deserialize(value).ok()) {
        *slot = read;
    }
}

/// The entries of a stored list that read as `T`, at most `max`: one damaged
/// page is dropped, never the others.
fn valid_items<T: serde::de::DeserializeOwned>(
    value: Option<&serde_json::Value>,
    max: usize,
) -> Vec<T> {
    match value {
        Some(serde_json::Value::Array(items)) => items
            .iter()
            .filter_map(|item| T::deserialize(item).ok())
            .take(max)
            .collect(),
        _ => Vec::new(),
    }
}

/// [`set`] for each entry of a stored list, by position.
fn each<T: serde::de::DeserializeOwned>(slots: &mut [T], value: Option<&serde_json::Value>) {
    if let Some(serde_json::Value::Array(items)) = value {
        for (slot, item) in slots.iter_mut().zip(items) {
            set(slot, Some(item));
        }
    }
}

/// One field of the settings page. `key` is a dotted path into [`Settings`]'s
/// JSON form; labels are looked up by `key` in the page's own catalogs.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Field {
    Switch {
        key: &'static str,
        default: bool,
    },
    Choice {
        key: &'static str,
        options: &'static [&'static str],
        default: &'static str,
    },
    Slider {
        key: &'static str,
        min: u32,
        max: u32,
        step: u32,
        default: u32,
    },
    /// A target picker: a category, a pinned program from the running audio
    /// apps, the whole output, or nothing.
    AudioTarget {
        key: &'static str,
    },
    /// A picker over the deck action catalog.
    Action {
        key: &'static str,
    },
    /// The same fields once per knob or button, `{i}` replaced by 0-3.
    Repeat {
        count: u8,
        fields: Vec<Field>,
    },
}

pub const CATEGORIES: &[&str] = &["music", "calls", "games", "browser", "system", "other"];

pub fn schema() -> Vec<Field> {
    let defaults = Settings::default();
    vec![
        Field::Switch {
            key: "enabled",
            default: defaults.enabled,
        },
        Field::Repeat {
            count: 4,
            fields: vec![Field::AudioTarget { key: "knobs.{i}" }],
        },
        Field::Repeat {
            count: 4,
            fields: vec![Field::Action { key: "buttons.{i}" }],
        },
        Field::Slider {
            key: "tuning.percentPerDetent",
            min: 1,
            max: 10,
            step: 1,
            default: u32::from(defaults.tuning.percent_per_detent),
        },
        Field::Slider {
            key: "tuning.maxAcceleration",
            min: 1,
            max: 5,
            step: 1,
            default: u32::from(defaults.tuning.max_acceleration),
        },
        Field::Slider {
            key: "tuning.deadBand",
            min: 0,
            max: 24,
            step: 1,
            default: u32::from(defaults.tuning.dead_band),
        },
        Field::Choice {
            key: "display",
            options: &["mixer", "call", "nowPlaying", "off"],
            default: "mixer",
        },
        Field::Slider {
            key: "brightness",
            min: 10,
            max: 100,
            step: 5,
            default: u32::from(defaults.brightness),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shape `importStreamControl` writes to `layout.json`, from a real Stream Control 2.05.8 file.
    const LAYOUT: &str = r#"{"pages":[{"knobs":[{"kind":"category","category":"calls","label":"Calls"},{"kind":"apps","apps":["Brave Browser"],"label":"Multimedia"},{"kind":"category","category":"games","label":"Games"},{"kind":"microphone","label":"Mic"}],"buttons":[{"action":{"kind":"discord","action":"mute"},"label":"Mute","toggledLabel":"Muted"},{"action":{"kind":"discord","action":"deafen"},"label":"Deaf","toggledLabel":null},{"action":{"kind":"media","key":"playPause"},"label":"Play / Pause media","toggledLabel":null},{"action":{"kind":"page","to":"next"},"label":"Next page","toggledLabel":null}]},{"knobs":[{"kind":"none","label":""},{"kind":"output","label":""},{"kind":"program","program":"spotify.exe","label":""},{"kind":"none"}],"buttons":[{"action":{"kind":"page","to":"previous"},"label":"Previous page"},{"action":{"kind":"none"},"label":""},{"action":{"kind":"action","action":"call.mic"},"label":""},{"action":{"kind":"media","key":"next"},"label":"Next media"}]}],"profiles":[{"name":"Games","apps":["game.exe"],"page":1}]}"#;

    #[test]
    fn reads_the_imported_pages_and_profiles() {
        let settings = Settings::from_json(LAYOUT);
        assert_eq!(settings.pages.len(), 2);
        assert_eq!(
            settings.pages[0].knobs[1],
            PageKnob::Apps {
                apps: vec!["Brave Browser".into()],
                label: "Multimedia".into()
            }
        );
        assert_eq!(
            settings.pages[0].knobs[3],
            PageKnob::Microphone {
                label: "Mic".into()
            }
        );
        assert_eq!(
            settings.pages[0].buttons[0].toggled_label.as_deref(),
            Some("Muted")
        );
        assert_eq!(
            settings.pages[1].buttons[0].action,
            PageAction::Page {
                to: "previous".into()
            }
        );
        assert_eq!(settings.profiles[0].page, 1);
        // The live controls are untouched by pages.
        assert_eq!(settings.knobs, Settings::default().knobs);
    }

    #[test]
    fn a_damaged_page_drops_alone_and_pages_are_capped() {
        let mut pages: Vec<serde_json::Value> = vec![serde_json::json!({ "knobs": "x" })];
        let good: serde_json::Value =
            serde_json::from_str::<serde_json::Value>(LAYOUT).unwrap()["pages"][0].clone();
        pages.extend(std::iter::repeat_n(good, 12));
        let json = serde_json::json!({ "pages": pages, "profiles": [{ "name": "x", "apps": [], "page": 40 }] });
        let settings = Settings::from_json(&json.to_string());
        assert_eq!(settings.pages.len(), MAX_PAGES);
        assert!(
            settings.profiles.is_empty(),
            "a profile pointing past the pages is dropped"
        );
    }

    #[test]
    fn the_fixed_second_page_of_an_old_file_becomes_page_two() {
        let old = r#"{"buttons":["device:muteAll","","",""],"buttons2":["device:preset1","","",""],"knobs2":[null,{"kind":"output"},null,null]}"#;
        let settings = Settings::from_json(old);
        assert_eq!(settings.page_count, 2);
        let two = settings.later_page(1).unwrap();
        assert_eq!(two.buttons[0].as_deref(), Some("device:preset1"));
        assert_eq!(
            two.buttons[1].as_deref(),
            Some(settings.buttons[1].as_str()),
            "an empty action there was page 1's"
        );
        assert_eq!(two.knobs[1], Some(Target::Output));
        assert_eq!(two.knobs[0], None);
    }

    #[test]
    fn an_old_file_with_no_second_page_keeps_one_and_pages_are_capped() {
        let settings =
            Settings::from_json(r#"{"buttons2":["","","",""],"knobs2":[null,null,null,null]}"#);
        assert_eq!(settings.page_count, 1);
        assert!(settings.later_page(1).is_none());
        let many = Settings::from_json(r#"{"pageCount":40,"laterPages":[]}"#);
        assert_eq!(usize::from(many.page_count), MAX_DEVICE_PAGES);
        let none = Settings::from_json(r#"{"pageCount":0}"#);
        assert_eq!(none.page_count, 1);
    }
}
