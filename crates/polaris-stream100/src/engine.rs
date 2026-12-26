//! The whole controller in one place: reports in, commands out.
//!
//! The engine owns the report decoder and the four knob encoders, reads what
//! each knob and button is set to, and answers each input report with what to
//! do: change a session's volume or mute, change the output's, or run a
//! Polaris action. It never touches audio or the network itself, so the host
//! (the plugin process) applies the commands and the engine stays pure and
//! tested without a device.

use crate::audio::{category_of, program_key, resolve_with, Category, Session, Target};
use crate::device_actions::DeviceAction;
use crate::encoder::{apply, Encoder, Tuning};
use crate::plugin::{action_name, knob_value, screen_name, Locale};
use crate::remember::Remembered;
use crate::report::{Decoder, Event, KnobMap, Report};
use crate::screen::{Call, Idle, Knob, NowPlaying, Screen};
use crate::settings::{Settings, MAX_DEVICE_PAGES};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Command {
    SetVolume {
        id: String,
        volume: u8,
    },
    SetMuted {
        id: String,
        muted: bool,
    },
    SetOutputVolume {
        volume: u8,
    },
    SetOutputMuted {
        muted: bool,
    },
    /// A deck action id (`call.mic`, `call.deafen`, ...) for the host to run.
    Action {
        id: String,
    },
    /// A media key for the system's media session.
    Media {
        key: crate::device_actions::MediaKey,
    },
    /// Keys to press, for an app that listens for its own keybind (Discord).
    Keys {
        keys: crate::device_actions::Keys,
    },
}

/// The default output's state, as the backend reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Output {
    pub volume: u8,
    pub muted: bool,
}

/// Most names of the app's own actions kept.
const MAX_ACTION_NAMES: usize = 256;
/// Longest action name kept, in characters.
const MAX_ACTION_NAME: usize = 40;

/// A program with audio open, as the settings view shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Program {
    pub name: String,
    pub playing: bool,
    pub category: Option<Category>,
}

/// A program's name without its folder or `.exe`, as a person reads it.
fn display_name(program: &str) -> String {
    let file = program.rsplit(['\\', '/']).next().unwrap_or(program).trim();
    match file.len().checked_sub(4) {
        Some(cut) if file.is_char_boundary(cut) && file[cut..].eq_ignore_ascii_case(".exe") => {
            file[..cut].to_owned()
        }
        _ => file.to_owned(),
    }
}

#[derive(Debug)]
pub struct Engine {
    settings: Settings,
    decoder: Decoder,
    encoders: [Encoder; 4],
    games: HashSet<String>,
    locale: Locale,
    call: Option<Call>,
    playing: Option<NowPlaying>,
    idle: Option<Idle>,
    /// What the plugin read of each knob's Polaris device, when one is set to it.
    dials: [Option<DialFace>; 4],
    locked: bool,
    /// The names the app gave its own actions (`custom:<id>`, `launcher:<entry>`).
    action_names: HashMap<String, String>,
    /// The look decoded once (pictures scaled, palette built), not per page.
    theme: std::sync::Arc<crate::theme::Theme>,
    /// The page shown, 0 the first (`device:page` and the other page actions).
    page: usize,
    /// The knob a held control mutes until it is let go: buttons 0-3, knob presses 4-7.
    holding: [Option<usize>; 8],
    /// Controls holding Discord's push to talk, let go on release.
    talking: [bool; 8],
    /// When each button with a hold action went down (ms, the host's clock),
    /// and whether its hold already ran; `None` while it is up.
    pressed_at: [Option<(u64, bool)>; 4],
    /// What each knob's channel played at the last meter read, for the look's meter.
    meter: [Option<u8>; 4],
    /// Each channel's held peak and when it was reached (ms, the host's clock).
    peaks: [(u8, u64); 4],
    /// The level each knob was last set to, for apps that start later.
    remembered: Remembered,
}

/// How long a button is held before its hold action runs instead of its press.
pub const HOLD_MS: u64 = 500;

/// How long a meter's peak line stays before it falls to the level.
pub const PEAK_HOLD_MS: u64 = 1_000;

impl Engine {
    pub fn new(settings: Settings, knobs: KnobMap) -> Self {
        Self {
            theme: std::sync::Arc::new(crate::theme::Theme::new(&settings.look)),
            settings,
            decoder: Decoder::new(knobs),
            encoders: Default::default(),
            games: HashSet::new(),
            locale: Locale::default(),
            call: None,
            playing: None,
            idle: None,
            dials: Default::default(),
            locked: false,
            action_names: HashMap::new(),
            page: 0,
            holding: [None; 8],
            pressed_at: [None; 4],
            talking: [false; 8],
            meter: [None; 4],
            peaks: [(0, 0); 4],
            remembered: Remembered::default(),
        }
    }

    /// The page shown now, 0 the first.
    pub fn page(&self) -> usize {
        self.page
    }

    /// What `knob` follows on the page shown: on a later page, its own target
    /// when it has one, else the first page's.
    fn knob_target(&self, knob: usize) -> &Target {
        let first = &self.settings.knobs[knob % 4];
        self.settings
            .later_page(self.page)
            .and_then(|page| page.knobs[knob % 4].as_ref())
            .unwrap_or(first)
    }

    /// `knob`'s name on the page shown: the name typed for it, else what it
    /// follows on that page.
    fn knob_label_now(&self, knob: usize) -> String {
        let typed = &self.settings.knob_names[knob % 4];
        if typed.is_empty() {
            knob_label(self.knob_target(knob), self.locale)
        } else {
            typed.clone()
        }
    }

    /// Turns to `page` (0 the first), kept for the next start; what was
    /// turned under the old page's knobs is dropped.
    fn go_to_page(&mut self, page: usize) {
        if page == self.page || page >= self.pages() as usize {
            return;
        }
        self.page = page;
        self.encoders.iter_mut().for_each(Encoder::discard);
        self.remembered.set_page(page as u8);
    }

    /// Turns to the next page, from the last back to the first.
    fn next_page(&mut self) {
        self.go_to_page((self.page + 1) % self.pages() as usize);
    }

    /// Turns to the page before, from the first round to the last.
    fn previous_page(&mut self) {
        let count = self.pages() as usize;
        self.go_to_page((self.page + count - 1) % count);
    }

    /// What `button` (0-3) runs on the page shown; on a later page, empty
    /// when that page gives it nothing.
    fn button_action(&self, button: usize) -> &str {
        if self.page == 0 {
            return self.settings.buttons[button % 4].trim();
        }
        self.settings
            .later_page(self.page)
            .and_then(|page| page.buttons[button % 4].as_deref())
            .map_or("", str::trim)
    }

    /// What holding `button` (0-3) runs on the page shown; empty when it only presses.
    fn hold_action(&self, button: usize) -> &str {
        if self.page == 0 {
            return self.settings.button_hold[button % 4].trim();
        }
        self.settings
            .later_page(self.page)
            .and_then(|page| page.button_hold[button % 4].as_deref())
            .map_or("", str::trim)
    }

    /// Whether a button is down whose hold has not run yet: [`Engine::tick`] has work.
    pub fn holds_pending(&self) -> bool {
        self.pressed_at
            .iter()
            .any(|pressed| matches!(pressed, Some((_, false))))
    }

    /// Time passing with no report: a held button's hold runs once it is due.
    pub fn tick(&mut self, now_ms: u64, sessions: &[Session], output: Output) -> Vec<Command> {
        let mut commands = Vec::new();
        if self.settings.enabled {
            self.holds_due(now_ms, sessions, output, &mut commands);
        }
        self.remember(sessions, &commands);
        commands
    }

    /// Runs the hold action of every button held past [`HOLD_MS`] that has
    /// not run it yet: while it is still down, as Stream Deck's long press.
    fn holds_due(
        &mut self,
        now_ms: u64,
        sessions: &[Session],
        output: Output,
        commands: &mut Vec<Command>,
    ) {
        for button in 0..4 {
            let Some((at, false)) = self.pressed_at[button] else {
                continue;
            };
            if now_ms.saturating_sub(at) < HOLD_MS {
                continue;
            }
            self.pressed_at[button] = Some((at, true));
            let id = self.hold_action(button).to_owned();
            if !id.is_empty() {
                self.run(&id, button, sessions, output, commands);
            }
        }
    }

    /// What pressing `knob` runs on the page shown; empty mutes what it follows.
    fn press_action(&self, knob: usize) -> &str {
        if self.page == 0 {
            return self.settings.knob_press[knob % 4].trim();
        }
        self.settings
            .later_page(self.page)
            .and_then(|page| page.knob_press[knob % 4].as_deref())
            .map_or("", str::trim)
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// New settings apply from the next report; what was turned under the old
    /// ones is dropped rather than applied to a knob's new target.
    pub fn set_settings(&mut self, settings: Settings) {
        if settings.look != *self.theme.look() {
            self.theme = std::sync::Arc::new(crate::theme::Theme::new(&settings.look));
        }
        self.remembered.retarget(&settings.knobs);
        self.settings = settings;
        self.encoders.iter_mut().for_each(Encoder::discard);
        if self.page >= self.pages() as usize {
            self.page = 0;
            self.remembered.set_page(0);
        }
    }

    /// The levels read back from the stored file (`Remembered::from_json`);
    /// a knob whose target changed since is forgotten.
    pub fn set_remembered(&mut self, mut remembered: Remembered) {
        remembered.retarget(&self.settings.knobs);
        // Read back is not a change to store again.
        let _ = remembered.take_changed();
        let page = remembered.page() as usize;
        self.remembered = remembered;
        // The page it was on, unless that page has been deleted since.
        if page != self.page && page < self.pages() as usize {
            self.page = page;
            self.encoders.iter_mut().for_each(Encoder::discard);
        }
    }

    /// The file to store when a knob was set to another level since the last
    /// call, else `None`.
    pub fn take_remembered(&mut self) -> Option<String> {
        self.remembered.take_changed()
    }

    /// What brings the sessions that appeared since the last call, or are
    /// still settling, to the level their knob was last set to (see
    /// [`crate::remember`]). Nothing while the controller is switched off.
    /// `now_ms` is a monotonic clock.
    pub fn restore(&mut self, sessions: &[Session], now_ms: u64) -> Vec<Command> {
        let games = &self.games;
        let commands = self.remembered.restore_with(
            &self.settings.knobs,
            sessions,
            |key| games.contains(key),
            &self.settings.overrides,
            now_ms,
        );
        if self.settings.enabled {
            commands
        } else {
            Vec::new()
        }
    }

    /// The running programs the desktop's game detection recognizes, by
    /// program key (`program_key`), for the Games category.
    pub fn set_games(&mut self, keys: impl IntoIterator<Item = String>) {
        // The desktop's keys keep `.exe` and may carry a folder; the sessions
        // are matched by the bare lowercased name.
        self.games = keys
            .into_iter()
            .map(|key| crate::audio::program_key(key.trim()))
            .filter(|key| !key.is_empty())
            .collect();
    }

    /// The language the screen is drawn in. Answers whether it changed.
    pub fn set_locale(&mut self, locale: Locale) -> bool {
        std::mem::replace(&mut self.locale, locale) != locale
    }

    /// The Polaris call this computer is in, as the desktop app reports it
    /// (`None`: no call). Answers whether it changed.
    pub fn set_call(&mut self, call: Option<Call>) -> bool {
        let call = call.map(Call::bounded);
        if self.call == call {
            return false;
        }
        self.call = call;
        true
    }

    /// What the system's media session says is playing. Answers whether it changed.
    pub fn set_now_playing(&mut self, playing: Option<NowPlaying>) -> bool {
        if self.playing == playing {
            return false;
        }
        self.playing = playing;
        true
    }

    /// What each knob on a Polaris device shows, as the plugin last knew it.
    /// Answers whether it changed.
    pub fn set_dials(&mut self, mut dials: [Option<DialFace>; 4]) -> bool {
        for face in dials.iter_mut().flatten() {
            face.label = face.label.chars().take(MAX_DIAL_LABEL).collect();
            face.value = face.value.map(|value| value.min(100));
        }
        if self.dials == dials {
            return false;
        }
        self.dials = dials;
        true
    }

    /// Which `dial<slot>` setting `knob` reads on the page shown: `1`, or
    /// `1@2` when the page gives that knob its own target.
    fn dial_slot(&self, knob: usize) -> String {
        let own = self
            .settings
            .later_page(self.page)
            .is_some_and(|page| page.knobs[knob % 4].is_some());
        if own {
            format!("{}@{}", knob % 4 + 1, self.page + 1)
        } else {
            (knob % 4 + 1).to_string()
        }
    }

    /// A knob on a Polaris device: whole detents, one step each and never
    /// accelerated, for the plugin to add up and send.
    fn turn_dial(&mut self, knob: usize, counts: i32, now_ms: u64, commands: &mut Vec<Command>) {
        let tuning = Tuning {
            percent_per_detent: 1,
            max_acceleration: 1,
            ..self.settings.tuning
        };
        let ticks = self.encoders[knob % 4].turn(counts, now_ms, &tuning);
        if ticks != 0 {
            commands.push(Command::Action {
                id: format!("device:dial:{}:{ticks}", self.dial_slot(knob)),
            });
        }
    }

    /// The idle page the plugin wants shown instead of the chosen one
    /// (`None`: the chosen page). Answers whether it changed.
    pub fn set_idle(&mut self, idle: Option<Idle>) -> bool {
        let idle = idle.map(Idle::bounded);
        if self.idle == idle {
            return false;
        }
        self.idle = idle;
        true
    }

    /// Whether the computer is locked, for the look's lock page. Answers
    /// whether it changed.
    pub fn set_locked(&mut self, locked: bool) -> bool {
        if self.locked == locked {
            return false;
        }
        self.locked = locked;
        true
    }

    /// What each knob's channel plays now ([`Engine::levels`]) at `now_ms`,
    /// for the look's meter: each peak is held [`PEAK_HOLD_MS`]. Answers
    /// whether the screen changes (never with the meter off).
    pub fn set_meter(&mut self, levels: [Option<u8>; 4], now_ms: u64) -> bool {
        if self.theme.meter_levels == 0 {
            let changed = self.meter != [None; 4];
            self.meter = [None; 4];
            self.peaks = [(0, 0); 4];
            return changed;
        }
        let before = (self.meter, self.peaks);
        for (knob, level) in levels.iter().enumerate() {
            let value = level.unwrap_or(0).min(100);
            let (peak, at) = self.peaks[knob];
            if value >= peak || now_ms.saturating_sub(at) >= PEAK_HOLD_MS {
                self.peaks[knob] = (value, now_ms);
            }
        }
        self.meter = levels.map(|level| level.map(|value| value.min(100)));
        let shown = |peaks: [(u8, u64); 4]| peaks.map(|(value, _)| value);
        before.0 != self.meter || shown(before.1) != shown(self.peaks)
    }

    /// The names of the app's own actions, by the id a button holds
    /// (`custom:<id>`, `launcher:<entry>`), for the action zone. Kept to
    /// [`MAX_ACTION_NAMES`], each cut to [`MAX_ACTION_NAME`] characters with
    /// control characters dropped. Answers whether it changed.
    pub fn set_action_names(&mut self, names: impl IntoIterator<Item = (String, String)>) -> bool {
        let names: HashMap<String, String> = names
            .into_iter()
            .filter(|(id, _)| id.len() <= 64)
            .map(|(id, name)| {
                let name: String = name
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(MAX_ACTION_NAME)
                    .collect();
                (id, name.trim().to_owned())
            })
            .filter(|(_, name)| !name.is_empty())
            .take(MAX_ACTION_NAMES)
            .collect();
        if names == self.action_names {
            return false;
        }
        self.action_names = names;
        true
    }

    /// What each button shows in the action zone: a call action in the
    /// screen's language, the app's own name for one of its actions, or
    /// nothing (no action, or one the app has not named).
    fn button_names(&self) -> [String; 4] {
        std::array::from_fn(|index| {
            let id = self.button_action(index);
            if let Some((en, es)) = action_name(id) {
                return self.locale.pick(en, es).to_owned();
            }
            if let Some((en, es)) = crate::device_actions::screen_name(id) {
                return self.locale.pick(&en, &es).to_owned();
            }
            self.action_names.get(id).cloned().unwrap_or_default()
        })
    }

    /// One action from a control (`control`: buttons 0-3, knob presses 4-7):
    /// the device's own run here, anything else goes to the host.
    fn run(
        &mut self,
        id: &str,
        control: usize,
        sessions: &[Session],
        output: Output,
        commands: &mut Vec<Command>,
    ) {
        let Some(action) = DeviceAction::parse(id) else {
            commands.push(Command::Action { id: id.to_owned() });
            return;
        };
        match action {
            DeviceAction::MuteAll => self.mute_knobs([true; 4], sessions, output, commands),
            DeviceAction::MuteSelected => {
                let chosen = self.settings.mute_selected;
                self.mute_knobs(chosen, sessions, output, commands)
            }
            DeviceAction::Solo(knob) => {
                let others_muted = (0..4)
                    .filter(|other| *other != knob)
                    .all(|other| self.knob_muted(other, sessions, output) != Some(false));
                let soloed = others_muted && self.knob_muted(knob, sessions, output) == Some(false);
                for other in 0..4 {
                    let muted = !soloed && other != knob;
                    self.set_knob_muted(other, muted, sessions, output, commands);
                }
            }
            DeviceAction::HoldToMute(knob) => {
                self.holding[control % 8] = Some(knob);
                self.set_knob_muted(knob, true, sessions, output, commands);
            }
            DeviceAction::Preset(knob) => {
                let volume = self.settings.preset_volume.min(100);
                match self.targets(knob, sessions) {
                    None => commands.push(Command::SetOutputVolume { volume }),
                    Some(ids) => {
                        for session in sessions.iter().filter(|s| ids.contains(&s.id.as_str())) {
                            commands.push(Command::SetVolume {
                                id: session.id.clone(),
                                volume,
                            });
                        }
                    }
                }
            }
            DeviceAction::Page | DeviceAction::PageNext => self.next_page(),
            DeviceAction::PagePrevious => self.previous_page(),
            DeviceAction::PageGoto(page) => self.go_to_page(usize::from(page) - 1),
            DeviceAction::Nothing => {}
            DeviceAction::Media(key) => commands.push(Command::Media { key }),
            // The plugin's JavaScript runs them through Discord's local RPC,
            // pressing the keybind keys itself while none is connected.
            DeviceAction::Discord(action) => {
                if action == crate::device_actions::DiscordAction::PushToTalk {
                    self.talking[control % 8] = true;
                }
                commands.push(Command::Action { id: id.to_owned() })
            }
            DeviceAction::Stream(_) => commands.push(Command::Action { id: id.to_owned() }),
        }
    }

    /// One step of a control's list of actions, run by the plugin: the
    /// device's own action as a press would run it. None for an id that is not
    /// one of them, or one that lasts while held, which a list cannot let go.
    pub fn run_step(
        &mut self,
        id: &str,
        sessions: &[Session],
        output: Output,
    ) -> Option<Vec<Command>> {
        let action = DeviceAction::parse(id)?;
        if action.is_held() {
            return None;
        }
        let mut commands = Vec::new();
        self.run(id, 0, sessions, output, &mut commands);
        self.remember(sessions, &commands);
        Some(commands)
    }

    /// A control let go: what it held muted is unmuted.
    fn release(
        &mut self,
        control: usize,
        sessions: &[Session],
        output: Output,
        commands: &mut Vec<Command>,
    ) {
        if std::mem::take(&mut self.talking[control % 8]) {
            commands.push(Command::Action {
                id: crate::device_actions::DISCORD_PTT_RELEASE.to_owned(),
            });
        }
        if let Some(knob) = self.holding[control % 8].take() {
            self.set_knob_muted(knob, false, sessions, output, commands);
        }
    }

    /// Whether everything `knob` follows is muted; `None` when it follows nothing playing.
    fn knob_muted(&self, knob: usize, sessions: &[Session], output: Output) -> Option<bool> {
        match self.targets(knob, sessions) {
            None => Some(output.muted),
            Some(ids) => {
                let followed: Vec<&Session> = sessions
                    .iter()
                    .filter(|s| ids.contains(&s.id.as_str()))
                    .collect();
                (!followed.is_empty()).then(|| followed.iter().all(|s| s.muted))
            }
        }
    }

    fn set_knob_muted(
        &self,
        knob: usize,
        muted: bool,
        sessions: &[Session],
        output: Output,
        commands: &mut Vec<Command>,
    ) {
        match self.targets(knob, sessions) {
            None => {
                let command = Command::SetOutputMuted { muted };
                if output.muted != muted && !commands.contains(&command) {
                    commands.push(command);
                }
            }
            Some(ids) => {
                for session in sessions.iter().filter(|s| ids.contains(&s.id.as_str())) {
                    let command = Command::SetMuted {
                        id: session.id.clone(),
                        muted,
                    };
                    if session.muted != muted && !commands.contains(&command) {
                        commands.push(command);
                    }
                }
            }
        }
    }

    /// Mutes the `chosen` knobs, or unmutes them when all of them already are.
    fn mute_knobs(
        &self,
        chosen: [bool; 4],
        sessions: &[Session],
        output: Output,
        commands: &mut Vec<Command>,
    ) {
        let knobs: Vec<usize> = (0..4).filter(|knob| chosen[*knob]).collect();
        let all_muted = knobs
            .iter()
            .all(|knob| self.knob_muted(*knob, sessions, output) != Some(false));
        for knob in knobs {
            self.set_knob_muted(knob, !all_muted, sessions, output, commands);
        }
    }

    /// Forgets the decoder baseline and pending counts (reconnect, lock).
    pub fn reset(&mut self) {
        self.decoder.reset();
        self.encoders.iter_mut().for_each(Encoder::discard);
    }

    /// One input report. `sessions` and `output` are the audio state now.
    pub fn feed(
        &mut self,
        bytes: &[u8],
        now_ms: u64,
        sessions: &[Session],
        output: Output,
    ) -> Vec<Command> {
        let Some(report) = Report::parse(bytes) else {
            return Vec::new();
        };
        let events = self.decoder.feed(report);
        if !self.settings.enabled {
            self.encoders.iter_mut().for_each(Encoder::discard);
            return Vec::new();
        }
        let mut commands = Vec::new();
        for event in events {
            match event {
                Event::Turn { knob, counts } => self.turn(
                    usize::from(knob),
                    counts,
                    now_ms,
                    sessions,
                    output,
                    &mut commands,
                ),
                Event::KnobPress {
                    knob,
                    pressed: true,
                } => {
                    let id = self.press_action(usize::from(knob)).to_owned();
                    if id.is_empty() {
                        self.press(usize::from(knob), sessions, output, &mut commands);
                    } else {
                        let control = 4 + usize::from(knob) % 4;
                        self.run(&id, control, sessions, output, &mut commands);
                    }
                }
                Event::Button {
                    button,
                    pressed: true,
                } => {
                    let control = usize::from(button) % 4;
                    if self.hold_action(control).is_empty() {
                        let id = self.button_action(control).to_owned();
                        if !id.is_empty() {
                            self.run(&id, control, sessions, output, &mut commands);
                        }
                    } else {
                        // Pressed or held: which one is known when it is let go, or once held long enough.
                        self.pressed_at[control] = Some((now_ms, false));
                    }
                }
                Event::KnobPress {
                    knob,
                    pressed: false,
                } => {
                    let control = 4 + usize::from(knob) % 4;
                    self.release(control, sessions, output, &mut commands)
                }
                Event::Button {
                    button,
                    pressed: false,
                } => {
                    let control = usize::from(button) % 4;
                    if let Some((at, held)) = self.pressed_at[control].take() {
                        let id = if held {
                            String::new()
                        } else if now_ms.saturating_sub(at) >= HOLD_MS {
                            self.hold_action(control).to_owned()
                        } else {
                            self.button_action(control).to_owned()
                        };
                        if !id.is_empty() {
                            self.run(&id, control, sessions, output, &mut commands);
                        }
                    }
                    self.release(control, sessions, output, &mut commands)
                }
                _ => {}
            }
        }
        self.holds_due(now_ms, sessions, output, &mut commands);
        self.remember(sessions, &commands);
        commands
    }

    /// Keeps what each knob shows once `commands` apply, for every knob
    /// whose sessions they changed: what the screen shows is what is kept.
    fn remember(&mut self, sessions: &[Session], commands: &[Command]) {
        let changed: Vec<&str> = commands
            .iter()
            .filter_map(|command| match command {
                Command::SetVolume { id, .. } | Command::SetMuted { id, .. } => Some(id.as_str()),
                _ => None,
            })
            .collect();
        if changed.is_empty() {
            return;
        }
        let sessions = applied(sessions, commands);
        for knob in 0..4 {
            let Some(ids) = self.targets(knob, &sessions) else {
                continue;
            };
            if !ids.iter().any(|id| changed.contains(id)) {
                continue;
            }
            let followed: Vec<&Session> = sessions
                .iter()
                .filter(|s| ids.contains(&s.id.as_str()))
                .collect();
            let Some(volume) = followed.iter().map(|s| s.volume).max() else {
                continue;
            };
            let muted = followed.iter().all(|s| s.muted);
            // Levels are kept for the first page's knobs, which come back after a restart.
            let target = self.knob_target(knob).clone();
            if target == self.settings.knobs[knob] {
                self.remembered.record(knob, &target, volume, muted);
            }
        }
    }

    /// What each knob's channel plays now, 0-100: the loudest of the sessions
    /// it follows, the output's own meter for the output knob, `None` when
    /// it follows nothing playing or the backend has no meters.
    pub fn levels(
        &self,
        sessions: &[Session],
        peaks: &[(String, f32)],
        output: Option<f32>,
    ) -> [Option<u8>; 4] {
        let level = |peak: f32| (peak.clamp(0.0, 1.0) * 100.0).round() as u8;
        std::array::from_fn(|knob| match self.targets(knob, sessions) {
            None => output.map(level),
            Some(ids) => peaks
                .iter()
                .filter(|(id, _)| ids.contains(&id.as_str()))
                .map(|(_, peak)| level(*peak))
                .max(),
        })
    }

    /// Every program with audio open right now, once each, with the category
    /// it counts in after the overrides (`None` when taken out of every one)
    /// and whether any of its sessions is making sound (`peaks`). The settings
    /// view lists these so a program can be dragged where it belongs.
    pub fn programs(&self, sessions: &[Session], peaks: &[(String, f32)]) -> Vec<Program> {
        let sounding = |key: &str| {
            sessions.iter().any(|s| {
                program_key(&s.program) == key
                    && peaks.iter().any(|(id, peak)| *id == s.id && *peak > 0.001)
            })
        };
        let mut seen = HashSet::new();
        sessions
            .iter()
            .filter(|s| {
                !s.program.trim().is_empty() && !crate::audio::is_infrastructure(&s.program)
            })
            .filter(|s| seen.insert(program_key(&s.program)))
            .map(|s| Program {
                name: display_name(&s.program),
                playing: sounding(&program_key(&s.program)),
                category: category_of(s, |key| self.games.contains(key), &self.settings.overrides),
            })
            .collect()
    }

    fn targets<'a>(&self, knob: usize, sessions: &'a [Session]) -> Option<Vec<&'a str>> {
        resolve_with(
            self.knob_target(knob),
            sessions,
            |key| self.games.contains(key),
            &self.settings.overrides,
        )
    }

    fn turn(
        &mut self,
        knob: usize,
        counts: i32,
        now_ms: u64,
        sessions: &[Session],
        output: Output,
        commands: &mut Vec<Command>,
    ) {
        if matches!(self.knob_target(knob), Target::Device) {
            self.turn_dial(knob, counts, now_ms, commands);
            return;
        }
        let ids = self.targets(knob, sessions);
        let encoder = &mut self.encoders[knob % 4];
        if ids.as_ref().is_some_and(Vec::is_empty) {
            // Nothing to move: counts turned now are never applied later.
            encoder.discard();
            return;
        }
        let change = encoder.turn(counts, now_ms, &self.settings.tuning);
        if change == 0 {
            return;
        }
        match ids {
            None => commands.push(Command::SetOutputVolume {
                volume: apply(output.volume, change),
            }),
            Some(ids) => {
                for session in sessions.iter().filter(|s| ids.contains(&s.id.as_str())) {
                    let volume = apply(session.volume, change);
                    if volume != session.volume {
                        commands.push(Command::SetVolume {
                            id: session.id.clone(),
                            volume,
                        });
                    }
                }
            }
        }
    }

    /// What the screen shows after `commands` (this report's answer) apply:
    /// each knob's name, the loudest volume among what it follows, and
    /// whether all of that is muted.
    pub fn screen(&self, sessions: &[Session], output: Output, commands: &[Command]) -> Screen {
        let mut output = output;
        let sessions = applied(sessions, commands);
        for command in commands {
            match command {
                Command::SetOutputVolume { volume } => output.volume = *volume,
                Command::SetOutputMuted { muted } => output.muted = *muted,
                _ => {}
            }
        }
        let knobs = std::array::from_fn(|knob| {
            let label = self.knob_label_now(knob);
            if matches!(self.knob_target(knob), Target::Device) {
                let face = self.dials[knob].clone().unwrap_or_default();
                let typed = !self.settings.knob_names[knob].is_empty();
                return Knob {
                    label: if typed || face.label.is_empty() {
                        label
                    } else {
                        face.label
                    },
                    volume: face.value,
                    muted: face.off,
                    degrees: face.degrees,
                };
            }
            match self.targets(knob, &sessions) {
                None => Knob {
                    label,
                    volume: Some(output.volume),
                    muted: output.muted,
                    degrees: false,
                },
                Some(ids) => {
                    let followed: Vec<&Session> = sessions
                        .iter()
                        .filter(|s| ids.contains(&s.id.as_str()))
                        .collect();
                    Knob {
                        label,
                        volume: followed.iter().map(|s| s.volume).max(),
                        muted: !followed.is_empty() && followed.iter().all(|s| s.muted),
                        degrees: false,
                    }
                }
            }
        });
        Screen {
            mode: self.settings.display,
            brightness: self.settings.brightness,
            knobs,
            buttons: self.button_names(),
            button_icons: std::array::from_fn(|index| {
                crate::plugin::action_glyph(self.button_action(index))
            }),
            locale: self.locale,
            call: self.call.clone(),
            playing: self.playing.clone(),
            idle: self.idle.clone(),
            locked: self.locked,
            theme: self.theme.clone(),
            page: crate::screen::PageMark {
                index: self.page as u8,
                count: self.pages(),
            },
            levels: self.meter,
            peaks: self
                .peaks
                .map(|(value, _)| (self.theme.meter_levels > 0).then_some(value)),
        }
    }

    /// How many pages the controls have, 1 to [`MAX_DEVICE_PAGES`].
    pub fn pages(&self) -> u8 {
        self.settings.page_count.clamp(1, MAX_DEVICE_PAGES as u8)
    }

    /// A knob press mutes what it follows, or unmutes it when all of it is muted.
    fn press(
        &self,
        knob: usize,
        sessions: &[Session],
        output: Output,
        commands: &mut Vec<Command>,
    ) {
        if matches!(self.knob_target(knob), Target::Device) {
            commands.push(Command::Action {
                id: format!("device:dialpush:{}", self.dial_slot(knob)),
            });
            return;
        }
        match self.targets(knob, sessions) {
            None => commands.push(Command::SetOutputMuted {
                muted: !output.muted,
            }),
            Some(ids) => {
                let followed: Vec<&Session> = sessions
                    .iter()
                    .filter(|s| ids.contains(&s.id.as_str()))
                    .collect();
                let muted = !followed.iter().all(|s| s.muted);
                for session in followed {
                    commands.push(Command::SetMuted {
                        id: session.id.clone(),
                        muted,
                    });
                }
            }
        }
    }
}

/// `sessions` as they stand once `commands` apply.
fn applied(sessions: &[Session], commands: &[Command]) -> Vec<Session> {
    let mut sessions = sessions.to_vec();
    for command in commands {
        match command {
            Command::SetVolume { id, volume } => {
                for session in sessions.iter_mut().filter(|s| &s.id == id) {
                    session.volume = *volume;
                }
            }
            Command::SetMuted { id, muted } => {
                for session in sessions.iter_mut().filter(|s| &s.id == id) {
                    session.muted = *muted;
                }
            }
            _ => {}
        }
    }
    sessions
}

/// The longest name a Polaris device shows under its knob.
const MAX_DIAL_LABEL: usize = 40;

/// A Polaris device on a knob, as the plugin knows it.
#[derive(Debug, Clone, PartialEq, Eq, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DialFace {
    pub label: String,
    /// The figure, 0-100; `None` while nothing was read.
    pub value: Option<u8>,
    /// The figure is degrees, not a percentage.
    pub degrees: bool,
    /// The device is off or muted: drawn like a muted knob.
    pub off: bool,
}

/// A knob's name on the screen, in `locale`: its category or `Output` (the
/// plugin page's words, [`screen_name`]), or the program it follows without
/// the extension.
fn knob_label(target: &Target, locale: Locale) -> String {
    match target {
        Target::Apps { apps } => apps
            .first()
            .map(|app| app.trim_end_matches(".exe").to_owned())
            .unwrap_or_default(),
        Target::Program { program } => display_name(program),
        other => {
            let (en, es) = screen_name(knob_value(other));
            locale.pick(en, es).to_owned()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::Category;
    use crate::encoder::DETENT_COUNTS;
    use crate::report::BUTTON_BITS;

    fn report(buttons: u8, positions: [i16; 4]) -> Vec<u8> {
        let mut bytes = vec![0u8; 64];
        bytes[1] = buttons;
        for (i, p) in positions.iter().enumerate() {
            bytes[3 + i * 2..5 + i * 2].copy_from_slice(&p.to_le_bytes());
        }
        bytes
    }

    fn session(id: &str, program: &str, volume: u8, muted: bool) -> Session {
        Session {
            id: id.into(),
            program: program.into(),
            pid: 1,
            system: false,
            idle: false,
            volume,
            muted,
        }
    }

    fn engine() -> Engine {
        let mut engine = Engine::new(Settings::default(), KnobMap::default());
        engine.feed(&report(0, [0; 4]), 0, &[], Output::default());
        engine
    }

    #[test]
    fn each_knob_meters_the_loudest_of_what_it_follows_and_the_output_its_own() {
        let mut engine = engine();
        let mut knobs = Settings::default().knobs;
        knobs[0] = Target::Program {
            program: "spotify.exe".into(),
        };
        engine.set_settings(Settings {
            knobs,
            ..Default::default()
        });
        let sessions = [
            session("a", "Spotify.exe", 50, false),
            session("b", "spotify.exe", 50, false),
            session("c", "notepad.exe", 50, false),
        ];
        let peaks = [
            ("a".to_owned(), 0.2),
            ("b".to_owned(), 0.654),
            ("c".to_owned(), 1.0),
        ];
        let levels = engine.levels(&sessions, &peaks, Some(0.3));
        assert_eq!(levels[0], Some(65));
        assert_eq!(levels[3], Some(30));
        // Nothing it follows is playing: no meter, not a silent one.
        assert_eq!(levels[2], None);
        // A backend without meters draws none.
        assert_eq!(engine.levels(&sessions, &[], None), [None; 4]);
    }

    #[test]
    fn knob_names_follow_the_locale_and_program_names_never_do() {
        let mut engine = engine();
        let names = |engine: &Engine| {
            engine
                .screen(&[], Output::default(), &[])
                .knobs
                .map(|knob| knob.label)
        };
        assert_eq!(names(&engine), ["Calls", "Music", "Games", "Output"]);
        assert!(engine.set_locale(Locale::from_tag("es-ES")));
        assert!(!engine.set_locale(Locale::EsEs));
        assert_eq!(names(&engine), ["Llamadas", "Música", "Juegos", "Salida"]);
        let mut knobs = Settings::default().knobs;
        knobs[0] = Target::Program {
            program: r"C:\Games\Obs64.exe".into(),
        };
        engine.set_settings(Settings {
            knobs,
            ..Default::default()
        });
        assert_eq!(names(&engine)[0], "Obs64");
        // An unknown language falls back to English.
        engine.set_locale(Locale::from_tag("fr-FR"));
        assert_eq!(names(&engine)[1], "Music");
    }

    #[test]
    fn a_detent_moves_the_category_it_follows() {
        let mut engine = engine();
        let sessions = [
            session("a", "Spotify.exe", 50, false),
            session("b", "Discord.exe", 40, false),
        ];
        // Knob 2 follows Music by default.
        let commands = engine.feed(
            &report(0, [0, DETENT_COUNTS as i16, 0, 0]),
            1_000,
            &sessions,
            Output::default(),
        );
        assert_eq!(
            commands,
            vec![Command::SetVolume {
                id: "a".into(),
                volume: 52
            }]
        );
    }

    #[test]
    fn the_output_knob_moves_the_output() {
        let mut engine = engine();
        let commands = engine.feed(
            &report(0, [0, 0, 0, -(DETENT_COUNTS as i16)]),
            1_000,
            &[],
            Output {
                volume: 30,
                muted: false,
            },
        );
        assert_eq!(commands, vec![Command::SetOutputVolume { volume: 28 }]);
    }

    #[test]
    fn counts_with_nothing_to_move_are_never_banked() {
        let mut engine = engine();
        // Music knob turned with no music playing.
        assert!(engine
            .feed(&report(0, [0, 40, 0, 0]), 1_000, &[], Output::default())
            .is_empty());
        let sessions = [session("a", "Spotify.exe", 50, false)];
        // A small move once Spotify plays must not release the earlier 40 counts.
        let commands = engine.feed(
            &report(0, [0, 45, 0, 0]),
            1_050,
            &sessions,
            Output::default(),
        );
        assert!(commands.is_empty(), "{commands:?}");
    }

    #[test]
    fn the_action_zone_names_call_actions_and_the_apps_own() {
        let settings = Settings {
            buttons: ["call.mic", "custom:obs", "launcher:x", ""].map(String::from),
            ..Settings::default()
        };
        let mut engine = engine();
        engine.set_settings(settings);
        assert!(engine.set_action_names([
            ("custom:obs".to_owned(), "Start\u{7}stream".to_owned()),
            ("launcher:y".to_owned(), "Other".to_owned()),
        ]));
        assert!(!engine.set_action_names([
            ("custom:obs".to_owned(), "Startstream".to_owned()),
            ("launcher:y".to_owned(), "Other".to_owned()),
        ]));
        let screen = engine.screen(&[], Output::default(), &[]);
        // An action nobody named shows nothing rather than its id.
        assert_eq!(
            screen.buttons,
            ["Mute mic", "Startstream", "", ""].map(String::from)
        );
        engine.set_locale(Locale::EsEs);
        assert_eq!(
            engine.screen(&[], Output::default(), &[]).buttons[0],
            "Silenciar"
        );
    }

    #[test]
    fn a_step_of_a_list_runs_the_devices_own_action_and_refuses_a_held_one() {
        let mut engine = Engine::new(
            Settings {
                page_count: 2,
                ..Settings::default()
            },
            KnobMap::default(),
        );
        let sessions = [session("a", "a.exe", 50, false)];
        assert_eq!(
            engine.run_step("device:media.playPause", &sessions, Output::default()),
            Some(vec![Command::Media {
                key: crate::device_actions::MediaKey::PlayPause
            }])
        );
        assert_eq!(
            engine.run_step("device:page.next", &sessions, Output::default()),
            Some(Vec::new())
        );
        assert_eq!(engine.page(), 1);
        assert!(engine
            .run_step("device:muteAll", &sessions, Output::default())
            .is_some());
        assert_eq!(
            engine.run_step("device:hold1", &sessions, Output::default()),
            None
        );
        assert_eq!(
            engine.run_step("device:discord.ptt", &sessions, Output::default()),
            None
        );
        assert_eq!(
            engine.run_step("call.mic", &sessions, Output::default()),
            None
        );
        assert!(!engine.holds_pending());
    }

    #[test]
    fn the_device_actions_mute_solo_hold_preset_and_turn_the_page() {
        let settings = Settings {
            knobs: [
                Target::Program {
                    program: "a.exe".into(),
                },
                Target::Program {
                    program: "b.exe".into(),
                },
                Target::Output,
                Target::Program {
                    program: "c.exe".into(),
                },
            ],
            buttons: [
                "device:muteAll",
                "device:solo2",
                "device:hold4",
                "device:page",
            ]
            .map(String::from),
            page_count: 2,
            later_pages: vec![crate::settings::PageControls {
                buttons: [
                    "device:preset1",
                    "device:media.next",
                    "device:stream.record",
                    "device:page",
                ]
                .map(|id| Some(id.to_owned())),
                ..Default::default()
            }],
            preset_volume: 30,
            ..Settings::default()
        };
        let mut engine = Engine::new(settings, KnobMap::default());
        let sessions = vec![
            session("1", "a.exe", 50, false),
            session("2", "b.exe", 50, false),
            session("3", "c.exe", 50, false),
        ];
        let output = Output {
            volume: 40,
            muted: false,
        };
        let base = report(0, [0; 4]);
        engine.feed(&base, 0, &sessions, output);
        let press = |engine: &mut Engine, bit: u8, sessions: &[Session], output: Output| {
            let commands = engine.feed(&report(bit, [0; 4]), 10, sessions, output);
            let mut all = commands;
            all.extend(engine.feed(&base, 20, sessions, output));
            all
        };
        let mute_all = press(&mut engine, BUTTON_BITS[0], &sessions, output);
        assert_eq!(mute_all.len(), 4, "{mute_all:?}");
        assert!(mute_all.contains(&Command::SetOutputMuted { muted: true }));
        let solo = press(&mut engine, BUTTON_BITS[1], &sessions, output);
        assert!(solo.contains(&Command::SetMuted {
            id: "1".into(),
            muted: true
        }));
        assert!(!solo
            .iter()
            .any(|c| matches!(c, Command::SetMuted { id, .. } if id == "2")));
        // Held: muted on press, unmuted on release.
        let held = engine.feed(&report(BUTTON_BITS[2], [0; 4]), 30, &sessions, output);
        assert_eq!(
            held,
            vec![Command::SetMuted {
                id: "3".into(),
                muted: true
            }]
        );
        let mut muted = sessions.clone();
        muted[2].muted = true;
        let released = engine.feed(&base, 40, &muted, output);
        assert_eq!(
            released,
            vec![Command::SetMuted {
                id: "3".into(),
                muted: false
            }]
        );
        // The second page, marked on the screen as the second of two.
        assert_eq!(engine.page(), 0);
        let mark = engine.screen(&sessions, output, &[]).page;
        assert_eq!((mark.index, mark.count), (0, 2));
        press(&mut engine, BUTTON_BITS[3], &sessions, output);
        assert_eq!(engine.page(), 1);
        let mark = engine.screen(&sessions, output, &[]).page;
        assert_eq!((mark.index, mark.count), (1, 2));
        let names = engine.screen(&sessions, output, &[]).buttons;
        assert_eq!(names[0], "Preset 1");
        assert_eq!(
            names[3], "Page",
            "a button carried from page 1 keeps its name"
        );
        assert_eq!(
            press(&mut engine, BUTTON_BITS[0], &sessions, output),
            vec![Command::SetVolume {
                id: "1".into(),
                volume: 30
            }]
        );
        assert_eq!(
            press(&mut engine, BUTTON_BITS[1], &sessions, output),
            vec![Command::Media {
                key: crate::device_actions::MediaKey::Next
            }]
        );
        assert_eq!(
            press(&mut engine, BUTTON_BITS[2], &sessions, output),
            vec![Command::Action {
                id: "device:stream.record".into()
            }]
        );
    }

    #[test]
    fn the_meter_holds_each_peak_a_moment_and_is_nothing_with_the_meter_off() {
        let mut engine = engine();
        let output = Output::default();
        assert!(engine.set_meter([Some(80), None, Some(5), Some(130)], 1_000));
        let screen = engine.screen(&[], output, &[]);
        assert_eq!(screen.levels, [Some(80), None, Some(5), Some(100)]);
        assert_eq!(screen.peaks, [Some(80), Some(0), Some(5), Some(100)]);
        // Quieter within the hold: the peak stays; the same levels change nothing.
        assert!(engine.set_meter([Some(20), None, Some(5), Some(100)], 1_500));
        assert_eq!(engine.screen(&[], output, &[]).peaks[0], Some(80));
        assert!(!engine.set_meter([Some(20), None, Some(5), Some(100)], 1_600));
        // Past the hold it falls to the level.
        assert!(engine.set_meter([Some(20), None, Some(5), Some(100)], 1_000 + PEAK_HOLD_MS));
        assert_eq!(engine.screen(&[], output, &[]).peaks[0], Some(20));

        let mut settings = engine.settings().clone();
        settings.look.meter_style = crate::theme::MeterStyle::Off;
        engine.set_settings(settings);
        assert!(engine.set_meter([Some(90); 4], 3_000));
        assert!(!engine.set_meter([Some(90); 4], 3_100));
        let screen = engine.screen(&[], output, &[]);
        assert_eq!((screen.levels, screen.peaks), ([None; 4], [None; 4]));
    }

    #[test]
    fn a_typed_knob_name_replaces_what_it_follows() {
        let mut settings = Settings::default();
        settings.knob_names[1] = "Spotify".into();
        let engine = Engine::new(settings, KnobMap::default());
        let screen = engine.screen(&[], Output::default(), &[]);
        assert_eq!(screen.knobs[1].label, "Spotify");
        assert_ne!(screen.knobs[0].label, "");
    }

    #[test]
    fn a_lit_button_runs_its_action() {
        let mut engine = engine();
        let commands = engine.feed(&report(BUTTON_BITS[1], [0; 4]), 10, &[], Output::default());
        assert_eq!(
            commands,
            vec![Command::Action {
                id: "call.deafen".into()
            }]
        );
        // Releasing it runs nothing.
        assert!(engine
            .feed(&report(0, [0; 4]), 20, &[], Output::default())
            .is_empty());
    }

    #[test]
    fn a_knob_on_a_polaris_device_reports_detents_and_presses_and_moves_no_audio() {
        let mut settings = Settings::default();
        settings.knobs[0] = Target::Device;
        let mut engine = engine();
        engine.set_settings(settings);
        let _ = engine.feed(&report(0, [0; 4]), 0, &[], Output::default());
        let turned = engine.feed(&report(0, [60, 0, 0, 0]), 10, &[], Output::default());
        assert_eq!(
            turned,
            vec![Command::Action {
                id: "device:dial:1:3".into()
            }]
        );
        let back = engine.feed(&report(0, [20, 0, 0, 0]), 20, &[], Output::default());
        assert_eq!(
            back,
            vec![Command::Action {
                id: "device:dial:1:-2".into()
            }]
        );
        let pushed = engine.feed(
            &report(KnobMap::default().0[0], [20, 0, 0, 0]),
            30,
            &[],
            Output::default(),
        );
        assert_eq!(
            pushed,
            vec![Command::Action {
                id: "device:dialpush:1".into()
            }]
        );
    }

    #[test]
    fn a_polaris_device_is_drawn_as_the_plugin_read_it() {
        let mut settings = Settings::default();
        settings.knobs[0] = Target::Device;
        let mut engine = engine();
        engine.set_settings(settings);
        assert!(engine.set_dials([
            Some(DialFace {
                label: "Living room".into(),
                value: Some(22),
                degrees: true,
                off: false,
            }),
            None,
            None,
            None,
        ]));
        let knob = &engine.screen(&[], Output::default(), &[]).knobs[0];
        assert_eq!(
            (knob.label.as_str(), knob.volume, knob.degrees),
            ("Living room", Some(22), true)
        );
    }

    #[test]
    fn a_knob_press_runs_its_action_when_one_is_set() {
        let mut settings = Settings::default();
        settings.knob_press[1] = "custom:obs".into();
        let mut engine = engine();
        engine.set_settings(settings);
        let _ = engine.feed(&report(0, [0; 4]), 0, &[], Output::default());
        let bit = KnobMap::default().0[1];
        let commands = engine.feed(
            &report(bit, [0; 4]),
            10,
            &[session("a", "Spotify.exe", 50, false)],
            Output::default(),
        );
        assert_eq!(
            commands,
            vec![Command::Action {
                id: "custom:obs".into()
            }]
        );
    }

    #[test]
    fn the_idle_page_replaces_the_chosen_one_until_it_is_cleared() {
        let mut engine = Engine::new(Settings::default(), KnobMap::default());
        let idle = Idle {
            clock: "12:30".into(),
            rows: vec![crate::screen::IdleRow {
                label: "CPU".into(),
                value: "12%".into(),
                percent: Some(12),
            }],
        };
        assert!(engine.set_idle(Some(idle.clone())));
        assert!(!engine.set_idle(Some(idle)));
        assert!(engine.screen(&[], Output::default(), &[]).idle.is_some());
        assert!(engine.set_idle(None));
        assert!(engine.screen(&[], Output::default(), &[]).idle.is_none());
    }

    #[test]
    fn a_knob_press_toggles_mute_of_everything_it_follows() {
        let mut engine = engine();
        let sessions = [
            session("a", "Spotify.exe", 50, true),
            session("b", "vlc.exe", 50, false),
        ];
        let bit = KnobMap::default().0[1];
        let commands = engine.feed(&report(bit, [0; 4]), 10, &sessions, Output::default());
        assert_eq!(
            commands,
            vec![
                Command::SetMuted {
                    id: "a".into(),
                    muted: true
                },
                Command::SetMuted {
                    id: "b".into(),
                    muted: true
                }
            ]
        );
    }

    #[test]
    fn games_come_from_the_desktop_detection_and_disabled_does_nothing() {
        let mut engine = engine();
        engine.set_games(["eldenring".to_owned()]);
        let sessions = [session("g", "eldenring.exe", 80, false)];
        let commands = engine.feed(
            &report(0, [0, 0, DETENT_COUNTS as i16, 0]),
            1_000,
            &sessions,
            Output::default(),
        );
        assert_eq!(
            commands,
            vec![Command::SetVolume {
                id: "g".into(),
                volume: 82
            }]
        );

        let mut knobs = Settings::default().knobs;
        knobs[2] = Target::Category {
            category: Category::Games,
        };
        engine.set_settings(Settings {
            enabled: false,
            knobs,
            ..Default::default()
        });
        let commands = engine.feed(
            &report(BUTTON_BITS[0], [0, 0, 2 * DETENT_COUNTS as i16, 0]),
            2_000,
            &sessions,
            Output::default(),
        );
        assert!(commands.is_empty());
    }

    #[test]
    fn the_programs_list_names_each_once_with_its_category() {
        let mut engine = engine();
        engine.set_games(["curseforge".to_owned()]);
        engine.set_settings(Settings {
            overrides: crate::audio::overrides("games-: CurseForge; games+: javaw"),
            ..Default::default()
        });
        let sessions = [
            session("1", "C:\\Apps\\Spotify.exe", 50, false),
            session("2", "spotify.exe", 50, false),
            session("3", "CurseForge.exe", 50, false),
            session("4", "javaw.exe", 50, false),
            session("5", "", 50, false),
        ];
        assert_eq!(
            engine.programs(&sessions, &[("2".to_owned(), 0.4), ("3".to_owned(), 0.0)]),
            vec![
                Program {
                    name: "Spotify".into(),
                    playing: true,
                    category: Some(Category::Music)
                },
                Program {
                    name: "CurseForge".into(),
                    playing: false,
                    category: Some(Category::Other)
                },
                Program {
                    name: "javaw".into(),
                    playing: false,
                    category: Some(Category::Games)
                },
            ]
        );
    }

    #[test]
    fn a_category_knob_follows_the_programs_put_right_by_hand() {
        let mut engine = engine();
        engine.set_games(["eldenring".to_owned(), "curseforge".to_owned()]);
        engine.set_settings(Settings {
            overrides: crate::audio::overrides("games+: javaw; games-: CurseForge"),
            ..Default::default()
        });
        let sessions = [
            session("j", "javaw.exe", 80, false),
            session("c", "CurseForge.exe", 80, false),
            session("e", "eldenring.exe", 80, false),
        ];
        let commands = engine.feed(
            &report(0, [0, 0, DETENT_COUNTS as i16, 0]),
            1_000,
            &sessions,
            Output::default(),
        );
        assert_eq!(
            commands,
            vec![
                Command::SetVolume {
                    id: "j".into(),
                    volume: 82
                },
                Command::SetVolume {
                    id: "e".into(),
                    volume: 82
                }
            ]
        );
    }

    #[test]
    fn the_desktop_game_keys_match_however_they_are_written() {
        let mut engine = engine();
        // As the desktop's game detection writes them: `.exe` kept, any case.
        engine.set_games([r"C:\Games\EldenRing.exe".to_owned(), " ".to_owned()]);
        let sessions = [session("g", "eldenring.exe", 80, false)];
        let commands = engine.feed(
            &report(0, [0, 0, DETENT_COUNTS as i16, 0]),
            1_000,
            &sessions,
            Output::default(),
        );
        assert_eq!(
            commands,
            vec![Command::SetVolume {
                id: "g".into(),
                volume: 82
            }]
        );
    }

    #[test]
    fn a_turned_knob_is_remembered_and_given_back_to_the_app_after_a_restart() {
        let mut engine = engine();
        let sessions = [
            session("a", "Spotify.exe", 50, false),
            session("b", "Discord.exe", 40, false),
        ];
        // Both already playing when it starts: they are now seen.
        assert!(engine.restore(&sessions, 0).is_empty());
        let commands = engine.feed(
            &report(0, [-(DETENT_COUNTS as i16), 0, 0, 0]),
            1_000,
            &sessions,
            Output::default(),
        );
        assert_eq!(
            commands,
            vec![Command::SetVolume {
                id: "b".into(),
                volume: 38
            }]
        );
        let stored = engine.take_remembered().expect("the Calls knob changed");
        assert_eq!(engine.take_remembered(), None);
        // The output knob is never remembered.
        engine.feed(
            &report(0, [-(DETENT_COUNTS as i16), 0, 0, DETENT_COUNTS as i16]),
            2_000,
            &sessions,
            Output {
                volume: 30,
                muted: false,
            },
        );
        assert_eq!(engine.take_remembered(), None);

        // The next day: a new engine, the file read back, Discord at 100%.
        let mut next = Engine::new(Settings::default(), KnobMap::default());
        next.set_remembered(crate::remember::Remembered::from_json(&stored));
        let booted = [
            session("b2", "Discord.exe", 100, false),
            session("a2", "Spotify.exe", 100, false),
        ];
        assert_eq!(
            next.restore(&booted, 0),
            vec![Command::SetVolume {
                id: "b2".into(),
                volume: 38
            }]
        );
        // Put back up by another program a moment later: brought down again.
        let reset = [
            session("b2", "Discord.exe", 100, false),
            session("a2", "Spotify.exe", 100, false),
        ];
        assert_eq!(
            next.restore(&reset, 2_000),
            vec![Command::SetVolume {
                id: "b2".into(),
                volume: 38
            }]
        );
        // Turned up in the system mixer once it settled: left alone.
        let raised = [
            session("b2", "Discord.exe", 70, false),
            session("a2", "Spotify.exe", 100, false),
        ];
        assert!(next
            .restore(&raised, crate::remember::SETTLE_MS + 1)
            .is_empty());
    }

    #[test]
    fn a_remembered_level_waits_while_the_controller_is_off_and_after_a_retarget() {
        let mut stored = crate::remember::Remembered::default();
        stored.record(
            0,
            &Target::Category {
                category: Category::Calls,
            },
            3,
            false,
        );
        let mut engine = Engine::new(
            Settings {
                enabled: false,
                ..Default::default()
            },
            KnobMap::default(),
        );
        engine.set_remembered(crate::remember::Remembered::from_json(&stored.to_json()));
        let booted = [session("b", "Discord.exe", 100, false)];
        assert!(engine.restore(&booted, 0).is_empty());

        let mut knobs = crate::audio::default_targets();
        knobs[0] = Target::Program {
            program: "Discord.exe".into(),
        };
        let mut engine = Engine::new(Settings::default(), KnobMap::default());
        engine.set_remembered(crate::remember::Remembered::from_json(&stored.to_json()));
        engine.set_settings(Settings {
            knobs,
            ..Default::default()
        });
        assert!(engine.take_remembered().is_some());
        let booted = [session("b", "Discord.exe", 100, false)];
        assert!(engine.restore(&booted, 0).is_empty());
    }

    /// Two pages laid out the way Stream Control's import gives them (a
    /// synthetic layout, not anybody's own file).
    fn two_pages() -> Settings {
        let plugin = serde_json::json!({
            "knob1": "calls", "knob2": "apps", "programs": "2: Brave Browser", "knob3": "games", "knob4": "music",
            "knob2Name": "Multimedia",
            "button1": "device:discord.mute", "button2": "device:discord.deafen",
            "button3": "device:media.playPause", "button4": "device:page.next",
            "@pages": 2, "knob2@2": "apps", "programs@2": "2: Unreal Engine, Brave Browser",
            "button1@2": "device:page.previous", "button2@2": "device:media.previous",
            "button3@2": "device:media.next", "button4@2": "device:none"
        });
        crate::plugin::settings_from_plugin(plugin.as_object().unwrap())
    }

    #[test]
    fn discord_push_to_talk_talks_while_held() {
        let plugin = serde_json::json!({ "button1": "device:discord.ptt" });
        let settings = crate::plugin::settings_from_plugin(plugin.as_object().unwrap());
        let mut engine = Engine::new(settings, KnobMap::default());
        let output = Output::default();
        let base = report(0, [0; 4]);
        engine.feed(&base, 0, &[], output);
        assert_eq!(
            engine.feed(&report(BUTTON_BITS[0], [0; 4]), 10, &[], output),
            vec![Command::Action {
                id: "device:discord.ptt".to_owned()
            }]
        );
        assert_eq!(
            engine.feed(&base, 20, &[], output),
            vec![Command::Action {
                id: crate::device_actions::DISCORD_PTT_RELEASE.to_owned()
            }]
        );
        assert!(engine.feed(&base, 30, &[], output).is_empty());
    }

    #[test]
    fn pages_switch_knobs_buttons_and_names_and_discord_goes_to_the_plugin() {
        let mut engine = Engine::new(two_pages(), KnobMap::default());
        let output = Output::default();
        let sessions = vec![
            session("brave", "brave.exe", 50, false),
            session("unreal", "UnrealEditor.exe", 50, false),
            session("discord", "Discord.exe", 50, false),
        ];
        let peaks: Vec<(String, f32)> = ["brave", "unreal", "discord"]
            .iter()
            .map(|id| ((*id).to_owned(), if *id == "unreal" { 0.9 } else { 0.1 }))
            .collect();
        let base = report(0, [0; 4]);
        engine.feed(&base, 0, &sessions, output);
        let press = |engine: &mut Engine, bit: u8| {
            let mut all = engine.feed(&report(bit, [0; 4]), 10, &sessions, output);
            all.extend(engine.feed(&base, 20, &sessions, output));
            all
        };
        assert_eq!(engine.pages(), 2);
        // Page 1: the Multimedia knob follows the browser alone.
        assert_eq!(engine.levels(&sessions, &peaks, None)[1], Some(10));
        let screen = engine.screen(&sessions, output, &[]);
        assert_eq!(screen.knobs[1].label, "Multimedia");
        assert_eq!(screen.buttons[3], "Next page");
        // Discord goes to the plugin's JavaScript: the local RPC, or the keybind keys as the fallback.
        assert_eq!(
            press(&mut engine, BUTTON_BITS[0]),
            vec![Command::Action {
                id: "device:discord.mute".to_owned()
            }]
        );
        assert_eq!(
            press(&mut engine, BUTTON_BITS[1]),
            vec![Command::Action {
                id: "device:discord.deafen".to_owned()
            }]
        );
        // Next page: page 2's knob follows Unreal too, and its buttons show.
        assert!(press(&mut engine, BUTTON_BITS[3]).is_empty());
        assert_eq!(engine.page(), 1);
        assert_eq!(engine.levels(&sessions, &peaks, None)[1], Some(90));
        let screen = engine.screen(&sessions, output, &[]);
        assert_eq!((screen.page.index, screen.page.count), (1, 2));
        assert_eq!(
            screen.buttons,
            ["Prev. page", "Previous", "Next", ""].map(String::from)
        );
        assert_eq!(
            screen.knobs[0].label, "Calls",
            "a knob kept from page 1 keeps its name"
        );
        // "Nothing" on page 2 does nothing, rather than page 1's next page.
        assert!(press(&mut engine, BUTTON_BITS[3]).is_empty());
        assert_eq!(engine.page(), 1);
        assert_eq!(
            press(&mut engine, BUTTON_BITS[1]),
            vec![Command::Media {
                key: crate::device_actions::MediaKey::Previous
            }]
        );
        assert!(press(&mut engine, BUTTON_BITS[0]).is_empty());
        assert_eq!(engine.page(), 0);
        // Settings with one page left bring the device back to it.
        engine.next_page();
        engine.set_settings(Settings::default());
        assert_eq!(engine.page(), 0);
    }

    #[test]
    fn a_turn_on_page_two_is_not_remembered_for_page_one_knob() {
        let mut engine = Engine::new(two_pages(), KnobMap::default());
        engine.next_page();
        // The page shown is kept on its own; drain it so only the turn is left.
        assert!(engine.take_remembered().is_some());
        let sessions = [session("unreal", "UnrealEditor.exe", 50, false)];
        let commands = [Command::SetVolume {
            id: "unreal".into(),
            volume: 20,
        }];
        engine.remember(&sessions, &commands);
        assert_eq!(engine.take_remembered(), None);
    }

    #[test]
    fn keys_move_between_pages_wrap_and_jump_and_an_unknown_page_stays() {
        let plugin = serde_json::json!({
            "@pages": 3,
            "button1": "device:page.next", "button2": "device:page.previous",
            "button3": "device:page.goto.3", "button4": "device:page.goto.9",
            "button1@2": "device:page.next", "button2@2": "device:page.goto.1",
            "button1@3": "device:page.next", "button2@3": "device:page.previous"
        });
        let settings = crate::plugin::settings_from_plugin(plugin.as_object().unwrap());
        let mut engine = Engine::new(settings, KnobMap::default());
        let output = Output::default();
        let base = report(0, [0; 4]);
        engine.feed(&base, 0, &[], output);
        let mut now = 10;
        let mut press = |engine: &mut Engine, bit: u8| {
            engine.feed(&report(bit, [0; 4]), now, &[], output);
            engine.feed(&base, now + 5, &[], output);
            now += 10;
        };
        assert_eq!(engine.pages(), 3);
        press(&mut engine, BUTTON_BITS[1]);
        assert_eq!(
            engine.page(),
            2,
            "previous from the first wraps to the last"
        );
        press(&mut engine, BUTTON_BITS[0]);
        assert_eq!(engine.page(), 0, "next from the last wraps to the first");
        press(&mut engine, BUTTON_BITS[3]);
        assert_eq!(engine.page(), 0, "a page past the count is ignored");
        press(&mut engine, BUTTON_BITS[2]);
        assert_eq!(engine.page(), 2);
        assert!(engine.take_remembered().is_some(), "the page shown is kept");
        press(&mut engine, BUTTON_BITS[1]);
        assert_eq!(engine.page(), 1);
        press(&mut engine, BUTTON_BITS[1]);
        assert_eq!(engine.page(), 0, "go to page 1 from page 2");
        press(&mut engine, BUTTON_BITS[2]);
        assert_eq!(engine.page(), 2);
        // Settings with fewer pages bring the device back to the first.
        let two = serde_json::json!({ "@pages": 2 });
        engine.set_settings(crate::plugin::settings_from_plugin(
            two.as_object().unwrap(),
        ));
        assert_eq!(engine.page(), 0);
    }

    #[test]
    fn a_button_with_a_hold_action_presses_when_tapped_and_holds_when_held() {
        let settings = Settings {
            knobs: [
                Target::Program {
                    program: "a.exe".into(),
                },
                Target::Output,
                Target::Output,
                Target::Output,
            ],
            buttons: ["device:muteAll", "", "", ""].map(String::from),
            button_hold: ["device:media.next", "", "", ""].map(String::from),
            ..Settings::default()
        };
        let mut engine = Engine::new(settings, KnobMap::default());
        let sessions = vec![session("1", "a.exe", 50, false)];
        let output = Output {
            volume: 40,
            muted: false,
        };
        let base = report(0, [0; 4]);
        let down = report(BUTTON_BITS[0], [0; 4]);
        engine.feed(&base, 0, &sessions, output);

        // Tapped: nothing on the way down, the press on the way up.
        assert!(engine.feed(&down, 100, &sessions, output).is_empty());
        assert!(engine.holds_pending());
        let tapped = engine.feed(&base, 200, &sessions, output);
        assert!(
            tapped.contains(&Command::SetOutputMuted { muted: true }),
            "{tapped:?}"
        );
        assert!(!engine.holds_pending());

        // Held: the hold runs once it is due, while still down, and the release adds nothing.
        assert!(engine.feed(&down, 1_000, &sessions, output).is_empty());
        assert!(engine
            .tick(1_000 + HOLD_MS - 1, &sessions, output)
            .is_empty());
        let held = engine.tick(1_000 + HOLD_MS, &sessions, output);
        assert!(!held.is_empty(), "the hold ran while held");
        assert!(
            !held.contains(&Command::SetOutputMuted { muted: true }),
            "{held:?}"
        );
        assert!(
            engine
                .tick(1_000 + HOLD_MS + 100, &sessions, output)
                .is_empty(),
            "once only"
        );
        assert!(engine.feed(&base, 2_000, &sessions, output).is_empty());

        // Held with no tick in between (no timer): decided on release.
        assert!(engine.feed(&down, 3_000, &sessions, output).is_empty());
        let late = engine.feed(&base, 3_000 + HOLD_MS + 10, &sessions, output);
        assert_eq!(late, held);
    }

    #[test]
    fn a_button_without_a_hold_action_still_acts_on_the_way_down() {
        let mut engine = Engine::new(
            Settings {
                buttons: ["device:muteAll", "", "", ""].map(String::from),
                ..Settings::default()
            },
            KnobMap::default(),
        );
        let output = Output {
            volume: 40,
            muted: false,
        };
        engine.feed(&report(0, [0; 4]), 0, &[], output);
        let pressed = engine.feed(&report(BUTTON_BITS[0], [0; 4]), 10, &[], output);
        assert!(pressed.contains(&Command::SetOutputMuted { muted: true }));
        assert!(!engine.holds_pending());
    }
}
