//! What a knob controls.
//!
//! A knob follows a category of apps, not a fixed program: "Music" moves
//! Spotify today and whatever player is open tomorrow, "Calls" moves a Polaris
//! call first and Discord or Teams when that is what is running. A person can
//! still pin a knob to one program.
//!
//! Each operating system's per-app volume sits behind [`AudioSessions`]:
//! Windows Core Audio sessions (`IAudioSessionManager2`), PipeWire/PulseAudio
//! sink inputs on Linux, and Core Audio process taps on macOS 14.2+. The
//! backends are in `native` (feature `native`); this module is the shared
//! model and the rules.

use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Category {
    Music,
    Calls,
    Games,
    Browser,
    System,
    Other,
}

/// One app playing audio, as a backend reports it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    /// Backend-specific and stable while the session lives.
    pub id: String,
    /// Executable file name (`Spotify.exe`) or the backend's app id.
    pub program: String,
    pub pid: u32,
    /// The operating system's own sounds (Windows' system-sounds session,
    /// PulseAudio's event sounds).
    #[serde(default)]
    pub system: bool,
    /// Not playing right now (Windows: the session is inactive). An app's
    /// session is created before its sound starts and stays after it ends, so
    /// an idle one is still the app's, and a knob moves it ahead of time.
    #[serde(default)]
    pub idle: bool,
    /// Volume 0-100.
    pub volume: u8,
    pub muted: bool,
}

/// What one knob is set to follow.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Target {
    /// Every app of a category; Calls prefers Polaris' own call.
    Category { category: Category },
    /// One program, by executable name, whatever its category.
    Program { program: String },
    /// Programs picked by hand, by executable name or the name the volume
    /// mixer shows (`Brave Browser`), whatever their category ([`app_matches`]).
    Apps { apps: Vec<String> },
    /// The default output device as a whole.
    Output,
    /// A value in Polaris (a TV's volume, a thermostat): the plugin's to read
    /// and set; here it follows no audio.
    Device,
    /// Nothing.
    None,
}

/// The knobs' targets when nothing was chosen.
pub fn default_targets() -> [Target; 4] {
    [
        Target::Category {
            category: Category::Calls,
        },
        Target::Category {
            category: Category::Music,
        },
        Target::Category {
            category: Category::Games,
        },
        Target::Output,
    ]
}

/// Lowercased program name without directory or `.exe`.
pub fn program_key(program: &str) -> String {
    let name = program
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(program)
        .to_ascii_lowercase();
    name.strip_suffix(".exe").map(str::to_owned).unwrap_or(name)
}

/// The most programs one knob follows.
pub const MAX_KNOB_APPS: usize = 16;

/// A name reduced to its letters and digits, lowercased, without a folder or `.exe`.
fn compact(name: &str) -> String {
    program_key(name.trim())
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .collect()
}

/// Vendor words too common to stand for one program on their own.
const VENDORS: &[&str] = &["microsoft", "google", "apple", "adobe", "mozilla", "steam"];

/// Whether a program picked by name (`app`, as typed or as Stream Control
/// listed it) is the session's `program`. The volume mixer's name and the
/// executable often differ (`Brave Browser` is `brave.exe`, `Unreal Engine`
/// is `UnrealEditor.exe`), so besides the same name, one name starting with
/// the other matches, and so does the picked name's first word when it is
/// five letters or more and not a vendor's. Shorter names match only whole.
pub fn app_matches(app: &str, program: &str) -> bool {
    let (wanted, running) = (compact(app), compact(program));
    if wanted.is_empty() || running.is_empty() {
        return false;
    }
    if wanted == running {
        return true;
    }
    let (short, long) = if wanted.len() < running.len() {
        (&wanted, &running)
    } else {
        (&running, &wanted)
    };
    if short.len() >= 4 && long.starts_with(short.as_str()) {
        return true;
    }
    let first: String = app
        .split(|c: char| !c.is_ascii_alphanumeric())
        .find(|word| !word.is_empty())
        .unwrap_or_default()
        .to_ascii_lowercase();
    first.len() >= 5 && !VENDORS.contains(&first.as_str()) && running.starts_with(&first)
}

/// The programs each knob follows, from one line that names the knob before
/// its programs (`2: Brave Browser, Spotify; 4: VLC`). An entry without a
/// knob number 1-4 is left out; a knob named twice keeps the first.
pub fn knob_apps(text: &str) -> [Vec<String>; 4] {
    let mut knobs: [Vec<String>; 4] = Default::default();
    for entry in text.split([';', '\n']) {
        let Some((number, apps)) = entry.split_once([':', '=']) else {
            continue;
        };
        let Ok(knob @ 1..=4) = number.trim().parse::<usize>() else {
            continue;
        };
        if knobs[knob - 1].is_empty() {
            knobs[knob - 1] = app_list(apps);
        }
    }
    knobs
}

/// Programs typed as one line (`Brave Browser, Spotify`), each trimmed, empty
/// ones and control characters dropped, at most [`MAX_KNOB_APPS`].
pub fn app_list(text: &str) -> Vec<String> {
    text.split([',', ';', '\n'])
        .map(|app| app.chars().filter(|c| !c.is_control()).collect::<String>())
        .map(|app| app.trim().chars().take(120).collect::<String>())
        .filter(|app| !app.is_empty())
        .take(MAX_KNOB_APPS)
        .collect()
}

const POLARIS: &[&str] = &["polaris", "polaris desktop"];
const CALLS: &[&str] = &[
    "discord",
    "discordptb",
    "discordcanary",
    "teams",
    "ms-teams",
    "msteams",
    "zoom",
    "slack",
    "skype",
    "webex",
    "ciscocollabhost",
    "whatsapp",
    "telegram",
    "signal",
    "element",
    "mumble",
    "teamspeak",
    "ts3client_win64",
    "facetime",
    "jitsi meet",
    "zoom.us",
    "microsoft teams",
    "microsoft teams (work or school)",
    "webex meetings",
];
const MUSIC: &[&str] = &[
    "spotify",
    "applemusic",
    "music",
    "itunes",
    "tidal",
    "deezer",
    "amazon music",
    "amazonmusic",
    "foobar2000",
    "musicbee",
    "aimp",
    "winamp",
    "vlc",
    "rhythmbox",
    "elisa",
    "clementine",
    "strawberry",
    "audacious",
    "cider",
    "youtube music",
    "qobuz",
];
const BROWSERS: &[&str] = &[
    "chrome",
    "msedge",
    "firefox",
    "brave",
    "opera",
    "opera_gx",
    "vivaldi",
    "arc",
    "safari",
    "chromium",
    "librewolf",
    "zen",
    "waterfox",
    "thorium",
    "google chrome",
    "microsoft edge",
    "brave browser",
    "opera gx",
    "zen browser",
    // Safari, and every other WebKit app, plays through WebKit's GPU process.
    "com.apple.webkit.gpu",
];
const SYSTEM: &[&str] = &[
    "explorer",
    "shellexperiencehost",
    "systemsettings",
    "pulseaudio",
    "gnome-shell",
    "systemuiserver",
    "systemsoundserverd",
];

/// Programs that are audio infrastructure, not apps: a virtual-device manager
/// (SteelSeries Sonar and GG, VoiceMeeter, Elgato Wave Link, Nahimic), the
/// Windows audio engine, and the official Stream Control. They hold sessions
/// on every channel they mix, and moving one would turn the mixer's own
/// channel up or down, so no knob follows them and no list offers them.
const INFRASTRUCTURE: &[&str] = &[
    "audiodg",
    "stream-control",
    "wavelink",
    "wave link",
    "elgatowavelink",
    "equalizerapo",
];
/// Name prefixes of the same kind (`SteelSeriesSonar`, `voicemeeter8x64`).
const INFRASTRUCTURE_PREFIXES: &[&str] = &["steelseries", "voicemeeter", "nahimic"];

/// Whether `program` is an audio manager's own process ([`INFRASTRUCTURE`]).
pub fn is_infrastructure(program: &str) -> bool {
    let key = program_key(program);
    INFRASTRUCTURE.contains(&key.as_str())
        || INFRASTRUCTURE_PREFIXES
            .iter()
            .any(|prefix| key.starts_with(prefix))
}

/// The endpoints the master knob moves together: the default one, and when
/// that is a channel of a virtual-device manager (SteelSeries Sonar's
/// `Sonar - Gaming`, VoiceMeeter's inputs), every other output channel of the
/// same virtual driver, since the default alone moves one channel and not what
/// is heard. `endpoints` are `(id, friendly name)` and the friendly name is
/// `Channel (Driver)` as Windows writes it. A channel named Microphone is the
/// manager's own capture path and is left out.
pub fn output_group(default: &str, endpoints: &[(String, String)]) -> Vec<String> {
    let driver = |name: &str| -> Option<String> {
        let open = name.rfind('(')?;
        let inner = name[open + 1..].trim_end().strip_suffix(')')?;
        Some(inner.trim().to_ascii_lowercase())
    };
    let channel = |name: &str| {
        name.split(" (")
            .next()
            .unwrap_or(name)
            .trim()
            .to_ascii_lowercase()
    };
    let is_virtual = |driver: &str| {
        [
            "virtual",
            "sonar",
            "voicemeeter",
            "vb-audio",
            "wave link",
            "nahimic",
        ]
        .iter()
        .any(|word| driver.contains(word))
    };
    let Some((_, name)) = endpoints.iter().find(|(id, _)| id == default) else {
        return vec![default.to_owned()];
    };
    let Some(wanted) = driver(name).filter(|d| is_virtual(d)) else {
        return vec![default.to_owned()];
    };
    let mut group: Vec<String> = endpoints
        .iter()
        .filter(|(id, other)| {
            id == default
                || (driver(other).as_deref() == Some(wanted.as_str())
                    && !channel(other).ends_with("microphone"))
        })
        .map(|(id, _)| id.clone())
        .collect();
    group.dedup();
    group
}

/// The category of a session. `is_game` comes from the desktop app's game
/// detection (its known-games list and launcher stores), which knows far more
/// games than any list here could.
pub fn classify(session: &Session, is_game: impl Fn(&str) -> bool) -> Category {
    if session.system {
        return Category::System;
    }
    let key = program_key(&session.program);
    if POLARIS.contains(&key.as_str()) || CALLS.contains(&key.as_str()) {
        Category::Calls
    } else if MUSIC.contains(&key.as_str()) {
        Category::Music
    } else if is_game(&key) {
        Category::Games
    } else if BROWSERS.contains(&key.as_str()) {
        Category::Browser
    } else if SYSTEM.contains(&key.as_str()) {
        Category::System
    } else {
        Category::Other
    }
}

/// Programs moved into or out of a category by hand, so a launcher the
/// automatic rules call a game (CurseForge) or a game they miss (`javaw`) can
/// be put right. Read from the same line as the knobs' programs by
/// [`overrides`]; an exclusion wins over an inclusion and over the rules.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Overrides {
    pub include: Vec<(Category, String)>,
    pub exclude: Vec<(Category, String)>,
}

impl Category {
    /// The category a lowercase name stands for (`games`), as serde spells it.
    pub fn from_key(key: &str) -> Option<Category> {
        match key {
            "music" => Some(Category::Music),
            "calls" => Some(Category::Calls),
            "games" => Some(Category::Games),
            "browser" => Some(Category::Browser),
            "system" => Some(Category::System),
            "other" => Some(Category::Other),
            _ => None,
        }
    }
}

/// The category overrides in a line of entries (`games+: javaw; games-:
/// CurseForge`): `+` puts the programs in that category, `-` takes them out.
/// Anything else - a knob's own entry (`2: Spotify`), an unknown category -
/// is left alone, so [`knob_apps`] and this read the same line.
pub fn overrides(text: &str) -> Overrides {
    let mut found = Overrides::default();
    for entry in text.split([';', '\n']) {
        let Some((name, apps)) = entry.split_once([':', '=']) else {
            continue;
        };
        let name = name.trim().to_ascii_lowercase();
        let (key, list) = if let Some(key) = name.strip_suffix('+') {
            (key, &mut found.include)
        } else if let Some(key) = name.strip_suffix('-') {
            (key, &mut found.exclude)
        } else {
            continue;
        };
        let Some(category) = Category::from_key(key.trim()) else {
            continue;
        };
        for app in app_list(apps) {
            if !list
                .iter()
                .any(|(c, named)| *c == category && compact(named) == compact(&app))
            {
                list.push((category, app));
            }
        }
    }
    found
}

/// The category a session counts in once the overrides apply, or `None` when
/// it was taken out of its own category and out of Other as well. A program
/// put in a category by hand is there unless also taken out of it; one taken
/// out of the category the rules give it falls to Other.
pub fn category_of(
    session: &Session,
    is_game: impl Fn(&str) -> bool,
    overrides: &Overrides,
) -> Option<Category> {
    if is_infrastructure(&session.program) {
        return None;
    }
    let excluded = |category: Category| {
        overrides
            .exclude
            .iter()
            .any(|(c, app)| *c == category && app_matches(app, &session.program))
    };
    if let Some((category, _)) = overrides
        .include
        .iter()
        .find(|(c, app)| app_matches(app, &session.program) && !excluded(*c))
    {
        return Some(*category);
    }
    let automatic = classify(session, is_game);
    if !excluded(automatic) {
        Some(automatic)
    } else if !excluded(Category::Other) {
        Some(Category::Other)
    } else {
        None
    }
}

/// The sessions a knob moves right now, by id. `None` means the default
/// output device itself; an empty list means the knob has nothing to move,
/// and the caller then discards its pending counts.
pub fn resolve<'a>(
    target: &Target,
    sessions: &'a [Session],
    is_game: impl Fn(&str) -> bool,
) -> Option<Vec<&'a str>> {
    resolve_with(target, sessions, is_game, &Overrides::default())
}

/// [`resolve`] with the categories put right by hand ([`category_of`]).
pub fn resolve_with<'a>(
    target: &Target,
    sessions: &'a [Session],
    is_game: impl Fn(&str) -> bool,
    overrides: &Overrides,
) -> Option<Vec<&'a str>> {
    match target {
        Target::Output => None,
        Target::None | Target::Device => Some(Vec::new()),
        Target::Program { program } => {
            let wanted = program_key(program);
            Some(
                sessions
                    .iter()
                    .filter(|s| program_key(&s.program) == wanted && !is_infrastructure(&s.program))
                    .map(|s| s.id.as_str())
                    .collect(),
            )
        }
        Target::Apps { apps } => Some(
            sessions
                .iter()
                .filter(|s| !is_infrastructure(&s.program))
                .filter(|s| apps.iter().any(|app| app_matches(app, &s.program)))
                .map(|s| s.id.as_str())
                .collect(),
        ),
        Target::Category { category } => {
            if *category == Category::Calls {
                // A Polaris call is the call: while one plays audio, the knob
                // moves it alone and leaves a Discord idling in the tray alone.
                // Polaris keeps an idle session open all the time, so only an
                // active one counts, or Slack and Discord would never be moved.
                // Taken out of Calls by hand, it no longer stands in for them.
                let polaris: Vec<&str> = sessions
                    .iter()
                    .filter(|s| POLARIS.contains(&program_key(&s.program).as_str()) && !s.idle)
                    .filter(|s| category_of(s, &is_game, overrides) == Some(Category::Calls))
                    .map(|s| s.id.as_str())
                    .collect();
                if !polaris.is_empty() {
                    return Some(polaris);
                }
            }
            Some(
                sessions
                    .iter()
                    .filter(|s| category_of(s, &is_game, overrides) == Some(*category))
                    .map(|s| s.id.as_str())
                    .collect(),
            )
        }
    }
}

/// Every session that belongs to a knob's target, whether or not the knob
/// moves it right now: [`resolve`] without the Calls rule that a Polaris call
/// stands in for every other call app. A Discord opened while Polaris plays
/// audio is still one of the Calls knob's apps. `None` for the output.
pub fn members<'a>(
    target: &Target,
    sessions: &'a [Session],
    is_game: impl Fn(&str) -> bool,
) -> Option<Vec<&'a str>> {
    members_with(target, sessions, is_game, &Overrides::default())
}

/// [`members`] with the categories put right by hand ([`category_of`]).
pub fn members_with<'a>(
    target: &Target,
    sessions: &'a [Session],
    is_game: impl Fn(&str) -> bool,
    overrides: &Overrides,
) -> Option<Vec<&'a str>> {
    match target {
        Target::Category { category } => Some(
            sessions
                .iter()
                .filter(|s| category_of(s, &is_game, overrides) == Some(*category))
                .map(|s| s.id.as_str())
                .collect(),
        ),
        other => resolve_with(other, sessions, is_game, overrides),
    }
}
// The volume shown for a knob following several sessions: the loudest one,
/// so turning down always visibly starts from what is heard.
pub fn shown_volume(sessions: &[Session], ids: &[&str]) -> Option<u8> {
    sessions
        .iter()
        .filter(|s| ids.contains(&s.id.as_str()))
        .map(|s| s.volume)
        .max()
}

#[derive(Debug, thiserror::Error)]
pub enum AudioError {
    #[error("per-app volume is not available on this system yet")]
    Unsupported,
    #[error("Polaris is not allowed to change app audio on this system")]
    NotAllowed,
    #[error("that app stopped playing audio")]
    Gone,
    #[error("the audio service refused the change: {0}")]
    Backend(String),
}

/// One operating system's per-app volume.
pub trait AudioSessions {
    fn sessions(&mut self) -> Result<Vec<Session>, AudioError>;
    fn set_volume(&mut self, id: &str, volume: u8) -> Result<(), AudioError>;
    fn set_muted(&mut self, id: &str, muted: bool) -> Result<(), AudioError>;
    fn output_volume(&mut self) -> Result<(u8, bool), AudioError>;
    fn set_output_volume(&mut self, volume: u8) -> Result<(), AudioError>;
    fn set_output_muted(&mut self, muted: bool) -> Result<(), AudioError>;
    /// What each session from the last [`AudioSessions::sessions`] plays at
    /// this instant, by id, 0.0-1.0 (the operating system's own peak meter, a
    /// cheap read). A backend without meters has none.
    fn peaks(&mut self) -> Result<Vec<(String, f32)>, AudioError> {
        Ok(Vec::new())
    }
    /// The default output's peak meter, 0.0-1.0; `None` without one.
    fn output_peak(&mut self) -> Result<Option<f32>, AudioError> {
        Ok(None)
    }
}

/// How long a read of the sessions and the output is reused. A knob report
/// comes every few milliseconds while it turns; asking the audio service for
/// every app on every output each time is what made a turn lag. An app that
/// starts or stops playing shows within this long.
pub const AUDIO_FRESH: Duration = Duration::from_millis(1_000);

/// Any [`AudioSessions`] with its reads kept for [`AUDIO_FRESH`]. Its own
/// changes are written through to what it keeps, so the next report starts
/// from the volume just set; a change the backend refuses (the app closed,
/// the output went away) drops what it keeps, and the next read asks again.
pub struct Cached<A> {
    inner: A,
    fresh: Duration,
    sessions: Option<(Instant, Vec<Session>)>,
    output: Option<(Instant, (u8, bool))>,
}

impl<A: AudioSessions> Cached<A> {
    pub fn new(inner: A) -> Self {
        Self::fresh_for(inner, AUDIO_FRESH)
    }

    /// Reads kept for `fresh` instead of [`AUDIO_FRESH`].
    pub fn fresh_for(inner: A, fresh: Duration) -> Self {
        Self {
            inner,
            fresh,
            sessions: None,
            output: None,
        }
    }

    pub fn inner(&self) -> &A {
        &self.inner
    }

    /// Forgets everything kept: the next read asks the backend.
    pub fn invalidate(&mut self) {
        self.sessions = None;
        self.output = None;
    }

    fn is_fresh(&self, at: Instant) -> bool {
        at.elapsed() < self.fresh
    }

    fn after<T>(&mut self, result: Result<T, AudioError>) -> Result<T, AudioError> {
        if result.is_err() {
            self.invalidate();
        }
        result
    }

    fn update(&mut self, id: &str, change: impl FnOnce(&mut Session)) {
        if let Some(session) = self
            .sessions
            .as_mut()
            .and_then(|(_, sessions)| sessions.iter_mut().find(|session| session.id == id))
        {
            change(session);
        }
    }
}

impl<A: AudioSessions> AudioSessions for Cached<A> {
    fn peaks(&mut self) -> Result<Vec<(String, f32)>, AudioError> {
        self.inner.peaks()
    }

    fn output_peak(&mut self) -> Result<Option<f32>, AudioError> {
        self.inner.output_peak()
    }

    fn sessions(&mut self) -> Result<Vec<Session>, AudioError> {
        if let Some((at, sessions)) = &self.sessions {
            if self.is_fresh(*at) {
                return Ok(sessions.clone());
            }
        }
        let read = self.inner.sessions();
        let sessions = self.after(read)?;
        self.sessions = Some((Instant::now(), sessions.clone()));
        Ok(sessions)
    }

    fn set_volume(&mut self, id: &str, volume: u8) -> Result<(), AudioError> {
        let result = self.inner.set_volume(id, volume);
        self.after(result)?;
        self.update(id, |session| session.volume = volume.min(100));
        Ok(())
    }

    fn set_muted(&mut self, id: &str, muted: bool) -> Result<(), AudioError> {
        let result = self.inner.set_muted(id, muted);
        self.after(result)?;
        self.update(id, |session| session.muted = muted);
        Ok(())
    }

    fn output_volume(&mut self) -> Result<(u8, bool), AudioError> {
        if let Some((at, output)) = self.output {
            if self.is_fresh(at) {
                return Ok(output);
            }
        }
        let read = self.inner.output_volume();
        let output = self.after(read)?;
        self.output = Some((Instant::now(), output));
        Ok(output)
    }

    fn set_output_volume(&mut self, volume: u8) -> Result<(), AudioError> {
        let result = self.inner.set_output_volume(volume);
        self.after(result)?;
        if let Some((_, output)) = self.output.as_mut() {
            output.0 = volume.min(100);
        }
        Ok(())
    }

    fn set_output_muted(&mut self, muted: bool) -> Result<(), AudioError> {
        let result = self.inner.set_output_muted(muted);
        self.after(result)?;
        if let Some((_, output)) = self.output.as_mut() {
            output.1 = muted;
        }
        Ok(())
    }
}

/// Where each operating system's backend stands, said plainly so a screen can
/// tell a person instead of failing silently.
pub fn backend_status(os: &str) -> &'static str {
    match os {
        "windows" => "Core Audio sessions on every active output",
        "linux" => "the PulseAudio protocol, served by PulseAudio and PipeWire",
        "macos" => {
            "Core Audio process taps on macOS 14.2 and later; the whole output only before 14.2"
        }
        _ => "not supported",
    }
}

/// A macOS program's name from its executable's path: the outermost `.app`
/// bundle, so a browser's or Electron app's helper processes (`Google Chrome
/// Helper.app` inside `Google Chrome.app`) count as the app itself, else the
/// file name.
pub fn bundle_program(path: &str) -> String {
    path.split('/')
        .find_map(|part| part.strip_suffix(".app"))
        .filter(|name| !name.is_empty())
        .or_else(|| path.rsplit('/').next())
        .unwrap_or(path)
        .to_owned()
}

/// The amplitude a process tap plays an app back at: cubic, like PulseAudio's
/// software volume, so each step of the knob sounds like the same step.
pub fn tap_gain(volume: u8, muted: bool) -> f32 {
    if muted {
        return 0.0;
    }
    let level = f32::from(volume.min(100)) / 100.0;
    level * level * level
}

/// One IO cycle of a tap: `input` (interleaved, `in_channels` wide) into
/// `output` (interleaved, `out_channels` wide) at `gain`. Output channels past
/// the input's repeat it (a stereo tap on a 5.1 device fills every speaker
/// pair), and output frames past the input's are silence.
pub fn mix(input: &[f32], in_channels: usize, output: &mut [f32], out_channels: usize, gain: f32) {
    if in_channels == 0 || out_channels == 0 {
        output.fill(0.0);
        return;
    }
    let frames = (input.len() / in_channels).min(output.len() / out_channels);
    for frame in 0..frames {
        for channel in 0..out_channels {
            output[frame * out_channels + channel] =
                input[frame * in_channels + channel % in_channels] * gain;
        }
    }
    output[frames * out_channels..].fill(0.0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picked_program_matches_its_executable_and_its_mixer_name() {
        for (app, program) in [
            ("Brave Browser", "brave.exe"),
            ("brave", "C:\\Program Files\\Brave\\brave.exe"),
            ("Unreal Engine", "UnrealEditor.exe"),
            ("Spotify", "Spotify.exe"),
            ("Brave Browser", "Brave Browser"),
        ] {
            assert!(app_matches(app, program), "{app} / {program}");
        }
        for (app, program) in [
            ("Microsoft Teams", "Microsoft.Photos.exe"),
            ("Zen", "zenity"),
            ("", "brave.exe"),
            ("Brave Browser", "chrome.exe"),
        ] {
            assert!(!app_matches(app, program), "{app} / {program}");
        }
    }

    #[test]
    fn a_typed_program_list_is_trimmed_and_bounded() {
        assert_eq!(
            app_list(" Brave Browser , ,Unreal Engine;x"),
            ["Brave Browser", "Unreal Engine", "x"]
        );
        assert_eq!(app_list(&"a,".repeat(40)).len(), MAX_KNOB_APPS);
        let apps = Target::Apps {
            apps: app_list("Brave Browser"),
        };
        let sessions = [
            Session {
                id: "1".into(),
                program: "brave.exe".into(),
                pid: 1,
                system: false,
                idle: false,
                volume: 50,
                muted: false,
            },
            Session {
                id: "2".into(),
                program: "chrome.exe".into(),
                pid: 2,
                system: false,
                idle: false,
                volume: 50,
                muted: false,
            },
        ];
        assert_eq!(resolve(&apps, &sessions, |_| false), Some(vec!["1"]));
    }
    fn running(id: &str, program: &str) -> Session {
        Session {
            id: id.into(),
            program: program.into(),
            pid: 1,
            system: false,
            idle: false,
            volume: 50,
            muted: false,
        }
    }

    fn games() -> Target {
        Target::Category {
            category: Category::Games,
        }
    }

    #[test]
    fn overrides_are_read_beside_the_knobs_programs() {
        let line = "2: Brave Browser, Spotify; games-: CurseForge; Games+ : javaw, javaw.exe; music+: VLC; bogus+: x; 5: y";
        let found = overrides(line);
        assert_eq!(
            found.include,
            [
                (Category::Games, "javaw".to_string()),
                (Category::Music, "VLC".to_string())
            ]
        );
        assert_eq!(found.exclude, [(Category::Games, "CurseForge".to_string())]);
        // The knobs read the same line and skip what is not theirs.
        let knobs = knob_apps(line);
        assert_eq!(knobs[1], ["Brave Browser", "Spotify"]);
        assert!(knobs[0].is_empty() && knobs[2].is_empty() && knobs[3].is_empty());
        assert_eq!(overrides("2: Spotify"), Overrides::default());
        assert_eq!(overrides(""), Overrides::default());
    }

    #[test]
    fn a_program_put_in_a_category_moves_with_it() {
        let sessions = [running("1", "javaw.exe"), running("2", "brave.exe")];
        assert_eq!(resolve(&games(), &sessions, |_| false), Some(vec![]));
        let picked = overrides("games+: javaw");
        assert_eq!(
            resolve_with(&games(), &sessions, |_| false, &picked),
            Some(vec!["1"])
        );
        assert_eq!(
            category_of(&sessions[0], |_| false, &picked),
            Some(Category::Games)
        );
        // Brave stays a browser.
        assert_eq!(
            category_of(&sessions[1], |_| false, &picked),
            Some(Category::Browser)
        );
    }

    #[test]
    fn a_program_taken_out_of_a_category_falls_to_other() {
        let sessions = [
            running("1", "CurseForge.exe"),
            running("2", "eldenring.exe"),
        ];
        let is_game = |key: &str| key == "curseforge" || key == "eldenring";
        let taken = overrides("games-: CurseForge");
        assert_eq!(
            members_with(&games(), &sessions, is_game, &taken),
            Some(vec!["2"])
        );
        assert_eq!(
            category_of(&sessions[0], is_game, &taken),
            Some(Category::Other)
        );
        let other = Target::Category {
            category: Category::Other,
        };
        assert_eq!(
            resolve_with(&other, &sessions, is_game, &taken),
            Some(vec!["1"])
        );
        // Out of Other as well, it belongs nowhere.
        let nowhere = overrides("games-: CurseForge; other-: CurseForge");
        assert_eq!(category_of(&sessions[0], is_game, &nowhere), None);
    }

    #[test]
    fn an_exclusion_wins_over_an_inclusion() {
        let sessions = [running("1", "javaw.exe")];
        let both = overrides("games+: javaw; games-: javaw");
        assert_eq!(
            resolve_with(&games(), &sessions, |_| false, &both),
            Some(vec![])
        );
        assert_eq!(
            category_of(&sessions[0], |_| false, &both),
            Some(Category::Other)
        );
    }

    #[test]
    fn no_overrides_change_nothing() {
        let sessions = [
            running("1", "Spotify.exe"),
            running("2", "Discord.exe"),
            running("3", "game.exe"),
            running("4", "brave.exe"),
        ];
        let is_game = |key: &str| key == "game";
        for category in [
            Category::Music,
            Category::Calls,
            Category::Games,
            Category::Browser,
            Category::System,
            Category::Other,
        ] {
            let target = Target::Category { category };
            assert_eq!(
                resolve_with(&target, &sessions, is_game, &Overrides::default()),
                resolve(&target, &sessions, is_game)
            );
        }
        for session in &sessions {
            assert_eq!(
                category_of(session, is_game, &Overrides::default()),
                Some(classify(session, is_game))
            );
        }
    }

    #[test]
    fn polaris_taken_out_of_calls_no_longer_stands_in_for_them() {
        let sessions = [running("1", "Polaris.exe"), running("2", "Discord.exe")];
        let calls = Target::Category {
            category: Category::Calls,
        };
        assert_eq!(resolve(&calls, &sessions, |_| false), Some(vec!["1"]));
        let taken = overrides("calls-: Polaris");
        assert_eq!(
            resolve_with(&calls, &sessions, |_| false, &taken),
            Some(vec!["2"])
        );
    }

    #[test]
    fn an_idle_polaris_session_does_not_shadow_slack_and_discord() {
        let mut polaris = running("1", "polaris.exe");
        polaris.idle = true;
        let sessions = [
            polaris,
            running("2", "Slack.exe"),
            running("3", "Discord.exe"),
        ];
        let calls = Target::Category {
            category: Category::Calls,
        };
        assert_eq!(
            resolve(&calls, &sessions, |_| false),
            Some(vec!["1", "2", "3"])
        );
    }

    #[test]
    fn audio_managers_are_never_moved_by_a_knob() {
        let sessions = [
            running("1", "SteelSeriesSonar.exe"),
            running("2", "SteelSeriesGGClient.exe"),
            running("3", "audiodg.exe"),
            running("4", "voicemeeter8x64.exe"),
            running("5", "Stream-control.exe"),
            running("6", "Slack.exe"),
        ];
        for target in [
            Target::Program {
                program: "audiodg".into(),
            },
            Target::Apps {
                apps: vec![
                    "SteelSeries Sonar".into(),
                    "audiodg".into(),
                    "Stream Control".into(),
                ],
            },
            Target::Category {
                category: Category::Other,
            },
            Target::Category {
                category: Category::System,
            },
        ] {
            assert_eq!(
                resolve(&target, &sessions, |_| false),
                Some(vec![]),
                "{target:?}"
            );
        }
        let calls = Target::Category {
            category: Category::Calls,
        };
        assert_eq!(resolve(&calls, &sessions, |_| false), Some(vec!["6"]));
    }

    #[test]
    fn the_master_knob_moves_every_channel_of_a_virtual_driver() {
        let endpoints: Vec<(String, String)> = [
            (
                "g",
                "SteelSeries Sonar - Gaming (SteelSeries Sonar Virtual Audio Device)",
            ),
            (
                "c",
                "SteelSeries Sonar - Chat (SteelSeries Sonar Virtual Audio Device)",
            ),
            (
                "m",
                "SteelSeries Sonar - Media (SteelSeries Sonar Virtual Audio Device)",
            ),
            (
                "mic",
                "SteelSeries Sonar - Microphone (SteelSeries Sonar Virtual Audio Device)",
            ),
            ("h", "Headphones (2- Arctis Nova Elite)"),
            ("o", "Headphones (Oculus Virtual Audio Device)"),
        ]
        .map(|(id, name)| (id.to_owned(), name.to_owned()))
        .into();
        assert_eq!(output_group("g", &endpoints), ["g", "c", "m"]);
        assert_eq!(output_group("c", &endpoints), ["g", "c", "m"]);
        // A physical default moves alone; so does an unknown one.
        assert_eq!(output_group("h", &endpoints), ["h"]);
        assert_eq!(output_group("zz", &endpoints), ["zz"]);
    }
}
