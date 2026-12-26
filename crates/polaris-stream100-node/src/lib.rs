//! Node binding of `polaris-stream100`. Conversion only: the protocol, the knob
//! engine, the categories and the backends are the crate's.
//!
//! Values cross as JSON text in the crate's own serde shapes, so the plugin's
//! TypeScript validates one documented shape instead of a second copy of every
//! type. Every export catches panics (built with the `release-node` profile,
//! which unwinds), so a defect surfaces as an `Error` and never aborts the
//! plugin's process.

use napi::bindgen_prelude::{AsyncTask, Uint8Array};
use napi::{Env, Task};
use napi_derive::napi;
use polaris_stream100::audio::{backend_status, AudioError, AudioSessions, Session};
use polaris_stream100::engine::{Command, DialFace, Engine, Output};
use polaris_stream100::native::input::Input;
use polaris_stream100::plugin::Locale;
use polaris_stream100::remember::{Remembered, MAX_STORED_BYTES};
use polaris_stream100::report::KnobMap;
use polaris_stream100::screen::{self, Call, NowPlaying};
use polaris_stream100::settings::{schema, Settings};
use polaris_stream100::transport::TransportError;
use polaris_stream100::{manifest, native, ownership, plugin};
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn json(value: &impl serde::Serialize) -> napi::Result<String> {
    serde_json::to_string(value).map_err(|error| napi::Error::from_reason(error.to_string()))
}

fn audio_error(error: AudioError) -> napi::Error {
    napi::Error::from_reason(error.to_string())
}

/// The device plugin manifest (`clients/device-plugins/hercules-stream100/manifest.json`).
#[napi(catch_unwind)]
pub fn manifest_json() -> napi::Result<String> {
    json(&manifest::manifest())
}

/// Presses the keys of Discord's "Toggle Mute" (`"mute"`) or "Toggle Deafen"
/// (`"deafen"`) keybind: the fallback while Discord's local RPC is not
/// connected. False for anything else, which has no keybind.
#[napi(catch_unwind)]
pub fn press_discord_keys(action: String) -> bool {
    use polaris_stream100::device_actions::{discord_keys, DiscordAction};
    let action = match action.as_str() {
        "mute" => DiscordAction::Mute,
        "deafen" => DiscordAction::Deafen,
        _ => return false,
    };
    match discord_keys(action) {
        Some(keys) => matches!(
            std::panic::catch_unwind(|| native::keys::press(keys)),
            Ok(Ok(()))
        ),
        None => false,
    }
}

/// The declarative settings schema the plugin's settings page draws.
#[napi(catch_unwind)]
pub fn schema_json() -> napi::Result<String> {
    json(&schema())
}

/// The plugin manifest's `settings` list (flat switches, choices, ranges, actions).
#[napi(catch_unwind)]
pub fn plugin_settings_json() -> napi::Result<String> {
    json(&plugin::plugin_settings())
}

/// The plugin page's stored flat values (a JSON object) as the full settings
/// [`Controller`] takes; anything missing or not fitting keeps its default.
#[napi(catch_unwind)]
pub fn settings_from_plugin(values: String) -> napi::Result<String> {
    let values = serde_json::from_str::<serde_json::Value>(&values).unwrap_or_default();
    let empty = serde_json::Map::new();
    json(&plugin::settings_from_plugin(
        values.as_object().unwrap_or(&empty),
    ))
}

/// Stored settings brought to a complete, in-range form (defaults for anything
/// missing or damaged).
#[napi(catch_unwind)]
pub fn normalize_settings(stored: String) -> napi::Result<String> {
    json(&Settings::from_json(&stored))
}

/// Who holds the controller on this machine and what Polaris can offer:
/// `{ observed, ownership }`. Read-only: it lists devices and processes.
#[napi(catch_unwind)]
pub fn ownership_json() -> napi::Result<String> {
    let observed = native::observe();
    let decided = ownership::decide(&observed);
    json(&serde_json::json!({
        "observed": {
            "os": observed.os,
            "service": observed.service,
            "streamControlRunning": observed.stream_control_running,
            "present": observed.present,
        },
        "ownership": decided,
    }))
}

/// Where this system's per-app volume stands, in words a screen can show.
#[napi(catch_unwind)]
pub fn audio_status() -> String {
    backend_status(std::env::consts::OS).to_owned()
}

/// Whether per-app volume can be used on this system (`native::per_app_access`):
/// the plugin's page header says so when it cannot.
#[napi(catch_unwind)]
pub fn audio_access() -> String {
    native::per_app_access().to_owned()
}

/// Shows the system's prompt for what per-app volume needs (macOS: recording
/// system audio). Only the desktop app calls it; the answer is read back with
/// `audioAccess`.
#[napi(catch_unwind)]
pub fn request_audio_access() {
    native::request_per_app_access();
}

/// The controller: input reports in; volume and mute applied through this
/// system's per-app volume; Polaris actions handed back to the caller.
///
/// Create and use it on one thread (the plugin's main thread): the Windows
/// backend's COM objects belong to the thread that made them.
#[napi]
pub struct Controller {
    engine: Engine,
    mixer: Option<Box<dyn AudioSessions>>,
    /// Where the knobs' remembered levels are kept; none keeps them in memory only.
    levels_file: Option<PathBuf>,
    /// The monotonic clock [`Controller::keep`] times settling sessions by.
    started: Instant,
}

/// The stored levels, at most [`MAX_STORED_BYTES`] of them; a missing or
/// unreadable file is nothing remembered.
fn read_levels(path: &Path) -> Remembered {
    let mut text = String::new();
    let read = std::fs::File::open(path)
        .and_then(|file| file.take(MAX_STORED_BYTES + 1).read_to_string(&mut text));
    match read {
        Ok(_) => Remembered::from_json(&text),
        Err(_) => Remembered::default(),
    }
}

/// Written beside the file and renamed over it, so an interrupted write never
/// leaves half a file to read back.
fn write_levels(path: &Path, json: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut temp = path.as_os_str().to_owned();
    temp.push(format!(".{}.tmp", std::process::id()));
    let temp = PathBuf::from(temp);
    std::fs::write(&temp, json)?;
    std::fs::rename(&temp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&temp);
    })
}

/// Applies the volume and mute changes through `mixer` and answers the deck
/// action ids among them. A change the backend refuses (the app closed
/// meanwhile) is skipped.
fn apply_commands(mixer: &mut Box<dyn AudioSessions>, commands: Vec<Command>) -> Vec<String> {
    let mut actions = Vec::new();
    for command in commands {
        let _ = match command {
            Command::SetVolume { id, volume } => mixer.set_volume(&id, volume),
            Command::SetMuted { id, muted } => mixer.set_muted(&id, muted),
            Command::SetOutputVolume { volume } => mixer.set_output_volume(volume),
            Command::SetOutputMuted { muted } => mixer.set_output_muted(muted),
            Command::Action { id } => {
                actions.push(id);
                Ok(())
            }
            Command::Media { key } => {
                // Off the report thread: the media session can take a moment to answer.
                std::thread::spawn(move || {
                    let _ = std::panic::catch_unwind(|| native::media::control(key));
                });
                Ok(())
            }
            Command::Keys { keys } => {
                let _ = std::panic::catch_unwind(|| native::keys::press(keys));
                Ok(())
            }
        };
    }
    actions
}

impl Controller {
    /// Posts the page as it stands now, without waiting for a knob; with no
    /// audio backend it follows at the next report instead.
    fn repaint(&mut self) {
        if let Ok(mixer) = self.mixer() {
            if let (Ok(sessions), Ok((volume, muted))) = (mixer.sessions(), mixer.output_volume()) {
                screen::post(self.engine.screen(&sessions, Output { volume, muted }, &[]));
            }
        }
    }

    fn mixer(&mut self) -> napi::Result<&mut Box<dyn AudioSessions>> {
        if self.mixer.is_none() {
            self.mixer = Some(native::open().map_err(audio_error)?);
        }
        self.mixer
            .as_mut()
            .ok_or_else(|| napi::Error::from_reason("no audio backend"))
    }
}

#[napi]
impl Controller {
    #[napi(constructor, catch_unwind)]
    pub fn new(settings: String) -> Self {
        Self {
            engine: Engine::new(Settings::from_json(&settings), KnobMap::default()),
            mixer: None,
            levels_file: None,
            started: Instant::now(),
        }
    }

    /// Keeps the knobs' levels in the file at `path` from now on, and reads
    /// back what it holds: the level each knob was last set to, given to apps
    /// that start later ([`Controller::keep`]).
    #[napi(catch_unwind)]
    pub fn remember(&mut self, path: String) {
        let path = PathBuf::from(path);
        self.engine.set_remembered(read_levels(&path));
        self.levels_file = Some(path);
    }

    /// Once a second: brings each app that started playing since the last
    /// call, or within the last moments (`remember::SETTLE_MS`), to the level
    /// its knob was last set to, and stores the levels when
    /// a knob changed one. Answers how many changes it made.
    #[napi(catch_unwind)]
    pub fn keep(&mut self) -> napi::Result<u32> {
        let sessions: Vec<Session> = self.mixer()?.sessions().map_err(audio_error)?;
        let now_ms = u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX);
        let commands = self.engine.restore(&sessions, now_ms);
        let count = commands.len() as u32;
        if !commands.is_empty() {
            let (volume, muted) = self.mixer()?.output_volume().map_err(audio_error)?;
            screen::post(
                self.engine
                    .screen(&sessions, Output { volume, muted }, &commands),
            );
            apply_commands(self.mixer()?, commands);
        }
        if let Some(json) = self.engine.take_remembered() {
            if let Some(path) = &self.levels_file {
                write_levels(path, &json).map_err(|error| {
                    napi::Error::from_reason(format!("could not keep the knobs' levels: {error}"))
                })?;
            }
        }
        Ok(count)
    }

    #[napi(catch_unwind)]
    pub fn set_settings(&mut self, settings: String) {
        self.engine.set_settings(Settings::from_json(&settings));
        // The screen follows a new mode or brightness without waiting for a knob.
        self.repaint();
    }

    /// The desktop app's language (`es-ES`, `en-US`, ...) for the screen's
    /// words; any language Polaris does not ship draws in English.
    #[napi(catch_unwind)]
    pub fn set_locale(&mut self, locale: String) {
        if self.engine.set_locale(Locale::from_tag(&locale)) {
            self.repaint();
        }
    }

    /// The Polaris call as the app answers `polaris.state` (its `call`: JSON,
    /// `null` when there is none). Anything not of that shape is no call.
    #[napi(catch_unwind)]
    pub fn set_call(&mut self, call: String) {
        let call = serde_json::from_str::<Option<Call>>(&call).unwrap_or_default();
        if self.engine.set_call(call) {
            self.repaint();
        }
    }

    /// What is playing, as [`now_playing`] answers it (JSON, `null` for nothing).
    #[napi(catch_unwind)]
    pub fn set_now_playing(&mut self, playing: String) {
        let playing = serde_json::from_str::<Option<NowPlaying>>(&playing)
            .ok()
            .flatten()
            .and_then(|now| NowPlaying::new(&now.title, &now.artist, now.playing));
        if self.engine.set_now_playing(playing) {
            self.repaint();
        }
    }

    /// What each knob on a Polaris device shows: `(DialFace | null)[4]` JSON.
    #[napi(catch_unwind)]
    pub fn set_dials(&mut self, dials: String) {
        let dials = serde_json::from_str::<[Option<DialFace>; 4]>(&dials).unwrap_or_default();
        if self.engine.set_dials(dials) {
            self.repaint();
        }
    }

    /// The idle page to show instead of the chosen one (`Idle` JSON), or
    /// `null` to go back to it: the plugin decides when nobody is touching.
    #[napi(catch_unwind)]
    pub fn set_idle(&mut self, idle: String) {
        let idle = serde_json::from_str::<Option<screen::Idle>>(&idle)
            .ok()
            .flatten();
        if self.engine.set_idle(idle) {
            self.repaint();
        }
    }

    /// Whether the computer is locked: the look's lock page shows while it is.
    #[napi(catch_unwind)]
    pub fn set_locked(&mut self, locked: bool) {
        if self.engine.set_locked(locked) {
            self.repaint();
        }
    }

    /// The names of the app's own actions, as JSON `{"custom:<id>": "name"}`
    /// (`actions` in the app's `polaris.state` answer), for the action zone.
    /// Anything not of that shape names nothing.
    #[napi(catch_unwind)]
    pub fn set_action_names(&mut self, names: String) {
        let names = serde_json::from_str::<std::collections::HashMap<String, String>>(&names)
            .unwrap_or_default();
        if self.engine.set_action_names(names) {
            self.repaint();
        }
    }

    /// Program keys of the running games the desktop's game detection found.
    #[napi(catch_unwind)]
    pub fn set_games(&mut self, keys: Vec<String>) {
        self.engine.set_games(keys);
    }

    /// Forgets the baseline and pending turns (reconnect, locked session).
    #[napi(catch_unwind)]
    pub fn reset(&mut self) {
        self.engine.reset();
    }

    /// What each knob's channel plays at this instant, 0-100 or `null`, as
    /// JSON (`[42,null,7,80]`): the operating system's peak meters, a cheap
    /// read; the sessions behind them are the kept ones (a second old at most).
    #[napi(catch_unwind)]
    pub fn levels_json(&mut self) -> napi::Result<String> {
        let mixer = self.mixer()?;
        let sessions = mixer.sessions().map_err(audio_error)?;
        let peaks = mixer.peaks().map_err(audio_error)?;
        let output = mixer.output_peak().map_err(audio_error)?;
        json(&self.engine.levels(&sessions, &peaks, output))
    }

    /// [`Controller::levels_json`], also handed to the device's meter at
    /// `nowMs` (the look's `meterStyle`): the screen follows when a level
    /// or a held peak moved, through its palette alone.
    #[napi(catch_unwind)]
    pub fn meter_json(&mut self, now_ms: f64) -> napi::Result<String> {
        let now = if now_ms.is_finite() && now_ms > 0.0 {
            now_ms as u64
        } else {
            0
        };
        let mixer = self.mixer()?;
        let sessions = mixer.sessions().map_err(audio_error)?;
        let peaks = mixer.peaks().map_err(audio_error)?;
        let output = mixer.output_peak().map_err(audio_error)?;
        let levels = self.engine.levels(&sessions, &peaks, output);
        if self.engine.set_meter(levels, now) {
            self.repaint();
        }
        json(&levels)
    }

    /// The apps playing audio now, as `Session[]` JSON.
    #[napi(catch_unwind)]
    pub fn sessions_json(&mut self) -> napi::Result<String> {
        let sessions = self.mixer()?.sessions().map_err(audio_error)?;
        json(&sessions)
    }

    /// The programs with audio open, once each, with the category they count
    /// in after the overrides and whether they are making sound, as
    /// `{ name, playing, category }[]` JSON for the settings view.
    #[napi(catch_unwind)]
    pub fn programs_json(&mut self) -> napi::Result<String> {
        let mixer = self.mixer()?;
        let sessions = mixer.sessions().map_err(audio_error)?;
        let peaks = mixer.peaks().map_err(audio_error)?;
        json(&self.engine.programs(&sessions, &peaks))
    }

    /// One input report. Applies its volume and mute changes and answers the
    /// deck action ids it asked for (`["call.mic"]`), for the caller to run.
    /// A change the backend refuses (the app closed meanwhile) is skipped.
    #[napi(catch_unwind)]
    pub fn feed(&mut self, report: Uint8Array, now_ms: f64) -> napi::Result<Vec<String>> {
        let now = if now_ms.is_finite() && now_ms > 0.0 {
            now_ms as u64
        } else {
            0
        };
        let mixer = self.mixer()?;
        let sessions: Vec<Session> = mixer.sessions().map_err(audio_error)?;
        let (volume, muted) = mixer.output_volume().map_err(audio_error)?;
        let commands = self
            .engine
            .feed(&report, now, &sessions, Output { volume, muted });
        screen::post(
            self.engine
                .screen(&sessions, Output { volume, muted }, &commands),
        );
        Ok(apply_commands(self.mixer()?, commands))
    }

    /// One of the device's own actions (`device:page.next`, a media key, mute
    /// all) as one step of a control's list, run as a press would run it.
    /// False for an id that is none of them, or one that lasts while held.
    #[napi(catch_unwind)]
    pub fn run_action(&mut self, id: String) -> napi::Result<bool> {
        let mixer = self.mixer()?;
        let sessions: Vec<Session> = mixer.sessions().map_err(audio_error)?;
        let (volume, muted) = mixer.output_volume().map_err(audio_error)?;
        let output = Output { volume, muted };
        let Some(commands) = self.engine.run_step(&id, &sessions, output) else {
            return Ok(false);
        };
        screen::post(self.engine.screen(&sessions, output, &commands));
        apply_commands(self.mixer()?, commands);
        Ok(true)
    }

    /// Time passing with no report: runs a held button's hold once it is due
    /// (the controller sends nothing while a button stays down). Nothing to do,
    /// and nothing read, while no button with a hold action is down.
    #[napi]
    pub fn tick(&mut self, now_ms: f64) -> napi::Result<Vec<String>> {
        if !self.engine.holds_pending() {
            return Ok(Vec::new());
        }
        let now = if now_ms.is_finite() && now_ms > 0.0 {
            now_ms as u64
        } else {
            0
        };
        let mixer = self.mixer()?;
        let sessions: Vec<Session> = mixer.sessions().map_err(audio_error)?;
        let (volume, muted) = mixer.output_volume().map_err(audio_error)?;
        let commands = self.engine.tick(now, &sessions, Output { volume, muted });
        if commands.is_empty() {
            return Ok(Vec::new());
        }
        screen::post(
            self.engine
                .screen(&sessions, Output { volume, muted }, &commands),
        );
        Ok(apply_commands(self.mixer()?, commands))
    }
}

/// What each knob shows on the screen now (`{"knobs":[{"label","volume","muted"}]}`),
/// and, once there are two pages, which one is shown (`"page":{"index","count","slots"}`,
/// `slots` naming the setting each button and press runs from on it), for the
/// plugin's page to follow live; `null` before the first page.
#[napi(catch_unwind)]
pub fn latest_screen_json() -> String {
    let Some(latest) = screen::latest() else {
        return "null".to_owned();
    };
    let knobs: Vec<serde_json::Value> = latest
        .knobs
        .iter()
        .map(|knob| serde_json::json!({ "label": knob.label, "volume": knob.volume, "muted": knob.muted }))
        .collect();
    let mut read = serde_json::json!({ "knobs": knobs });
    if let Some(page) = page_json(latest.page) {
        read["page"] = page;
    }
    read.to_string()
}

/// The page shown, for the plugin's drawing of the device to follow: on a
/// later page, each knob, button and press reads from its paged setting
/// (`button1@2` for the first button of page 2).
fn page_json(mark: screen::PageMark) -> Option<serde_json::Value> {
    if mark.count < 2 {
        return None;
    }
    let mut slots = serde_json::Map::new();
    if mark.index > 0 {
        let page = mark.index + 1;
        for index in 1..=4 {
            for kind in ["button", "press", "knob"] {
                slots.insert(
                    format!("{kind}{index}"),
                    format!("{kind}{index}@{page}").into(),
                );
            }
        }
    }
    Some(serde_json::json!({ "index": mark.index, "count": mark.count, "slots": slots }))
}

/// Changes each time the device is handed a different page: the plugin
/// draws its preview again only then.
#[napi(catch_unwind)]
pub fn screen_generation() -> f64 {
    screen::generation() as f64
}

/// The device's page as its screen shows it, drawn by the device's own
/// renderer, as a `data:image/png;base64,...` URL; "" before the first page
/// and while the screen is off.
#[napi(catch_unwind)]
pub fn latest_screen_png() -> String {
    screen::latest_png().unwrap_or_default()
}

/// One read of the system's media session, on a worker thread: the
/// Windows one waits on its own asynchronous calls.
pub struct ReadNowPlaying;

impl Task for ReadNowPlaying {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> napi::Result<String> {
        let playing = std::panic::catch_unwind(native::media::now_playing)
            .map_err(|_| napi::Error::from_reason("reading what is playing failed"))?
            .map_err(napi::Error::from_reason)?;
        json(&playing)
    }

    fn resolve(&mut self, _env: Env, output: String) -> napi::Result<String> {
        Ok(output)
    }
}

/// What the system's media session says is playing, as `NowPlaying` JSON
/// (`null` for nothing, and always on macOS), for `Controller.setNowPlaying`.
#[napi(ts_return_type = "Promise<string>")]
pub fn now_playing() -> AsyncTask<ReadNowPlaying> {
    AsyncTask::new(ReadNowPlaying)
}

/// What one [`Reader::next`] answers: a report, nothing within the wait, or
/// why the controller could not be read (`notFound`, `busy`, `noAccess`,
/// `unsupported`, `io`). After an error the next call opens the controller afresh.
#[napi(object)]
pub struct Read {
    pub report: Option<Uint8Array>,
    pub error: Option<String>,
}

fn error_code(error: &TransportError) -> &'static str {
    match error {
        TransportError::NotFound => "notFound",
        TransportError::Busy => "busy",
        TransportError::NoAccess => "noAccess",
        TransportError::Unsupported => "unsupported",
        TransportError::Io(_) => "io",
    }
}

#[derive(Default)]
struct ReaderState {
    input: Mutex<Option<Input>>,
    closed: AtomicBool,
}

/// One wait for a report, run on a worker thread so the plugin's main
/// thread (and the Controller's audio objects on it) never block on the device.
pub struct NextRead {
    state: Arc<ReaderState>,
    timeout: Duration,
}

impl Task for NextRead {
    type Output = (Option<Vec<u8>>, Option<&'static str>);
    type JsValue = Read;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        let mut input = self
            .state
            .input
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if self.state.closed.load(Ordering::Acquire) {
            *input = None;
            return Ok((None, None));
        }
        if input.is_none() {
            match Input::open() {
                Ok(opened) => *input = Some(opened),
                Err(error) => return Ok((None, Some(error_code(&error)))),
            }
        }
        let Some(open) = input.as_mut() else {
            return Ok((None, None));
        };
        let read = open.next(self.timeout);
        if self.state.closed.load(Ordering::Acquire) {
            *input = None;
            return Ok((None, None));
        }
        match read {
            Ok(report) => Ok((report.map(|report| report.to_bytes().to_vec()), None)),
            Err(error) => {
                *input = None;
                Ok((None, Some(error_code(&error))))
            }
        }
    }

    fn resolve(&mut self, _env: Env, (report, error): Self::Output) -> napi::Result<Read> {
        Ok(Read {
            report: report.map(Uint8Array::from),
            error: error.map(String::from),
        })
    }
}

/// The controller's input reports, read on a worker thread: `await
/// reader.next(500)` answers each report as bytes `Controller.feed` takes.
/// Read-only: nothing is ever written to the device.
#[napi]
pub struct Reader {
    state: Arc<ReaderState>,
}

#[napi]
impl Reader {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            state: Arc::default(),
        }
    }

    /// Waits up to `timeoutMs` (at most 5 s) for the next report.
    #[napi(ts_return_type = "Promise<Read>")]
    pub fn next(&self, timeout_ms: u32) -> AsyncTask<NextRead> {
        AsyncTask::new(NextRead {
            state: Arc::clone(&self.state),
            timeout: Duration::from_millis(u64::from(timeout_ms.min(5_000))),
        })
    }

    /// Lets the controller go; a read in flight answers nothing.
    #[napi]
    pub fn close(&self) {
        self.state.closed.store(true, Ordering::Release);
        if let Ok(mut input) = self.state.input.try_lock() {
            *input = None;
        }
    }
}

impl Default for Reader {
    fn default() -> Self {
        Self::new()
    }
}
