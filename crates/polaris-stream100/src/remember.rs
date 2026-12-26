//! The level each knob was last set to, kept across restarts.
//!
//! A knob changes the operating system's per-app volume of the sessions alive
//! when it turns, and nothing else. An app that starts again (a reboot, an
//! update that moves its executable, a call app reopening its audio) gets a
//! new session at the system's default, 100%, so a Calls knob turned down to
//! 3% one evening plays at full volume the next morning.
//!
//! So each knob remembers the level and mute it was last set to, with the
//! target it was set for, and a session of that target that appears later is
//! brought to that level. The output is not remembered: the system keeps the
//! device's own volume across a restart.
//!
//! A new session is watched for [`SETTLE_MS`] after it appears: whatever moves
//! it off the knob's level in that time is undone. Other programs restore
//! their own per-app volume to a session they see start - Hercules Stream
//! Control puts its stored 100% back on the Polaris desktop app's new session
//! a moment after the knob gave it 6% (BUG-0302), and some call apps set their
//! own volume as they open - so a level applied once loses to whichever comes
//! second. After the window the session is left alone: a person who changes an
//! app's volume in the system mixer keeps it until the knob turns. The same
//! settle-then-hands-off shape is what Windows' own per-app volume memory
//! does, applied as a session starts and never again.

use crate::audio::{members_with, Overrides, Session, Target};
use crate::engine::Command;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// The most bytes of a stored file read; anything longer is not ours.
pub const MAX_STORED_BYTES: u64 = 16 * 1024;
/// Longest program name kept for a pinned knob, in characters.
const MAX_PROGRAM: usize = 260;
/// Most session ids kept as seen; a machine never plays from more at once.
const MAX_SEEN: usize = 1_024;
/// The stored file's format.
const VERSION: u32 = 1;
/// How long after a session appears it is held at its knob's level against
/// other programs, in milliseconds.
pub const SETTLE_MS: u64 = 30_000;

/// What one knob was last set to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Level {
    /// The target it was set for: a knob given another target starts from the
    /// live volume, never from this.
    pub target: Target,
    pub volume: u8,
    pub muted: bool,
}

impl Level {
    /// A level worth keeping: an app target, a volume in range, a program
    /// name of sane length.
    fn valid(self) -> Option<Self> {
        let kept = match &self.target {
            Target::Category { .. } => true,
            Target::Program { program } => {
                !program.trim().is_empty() && program.chars().count() <= MAX_PROGRAM
            }
            Target::Apps { apps } => {
                !apps.is_empty()
                    && apps.len() <= crate::audio::MAX_KNOB_APPS
                    && apps.iter().all(|app| app.chars().count() <= MAX_PROGRAM)
            }
            Target::Output | Target::None | Target::Device => false,
        };
        (kept && self.volume <= 100).then_some(self)
    }
}

#[derive(Serialize, Deserialize)]
struct Stored {
    version: u32,
    knobs: Vec<serde_json::Value>,
    /// The page the controls were on, 0 the first; a file from before pages
    /// has none and starts on the first.
    #[serde(default)]
    page: u8,
}

/// The four knobs' remembered levels and the sessions already seen.
#[derive(Debug, Default)]
pub struct Remembered {
    levels: [Option<Level>; 4],
    /// Session ids present at the last [`Remembered::restore`].
    seen: HashSet<String>,
    /// Sessions of a remembered knob that appeared less than [`SETTLE_MS`]
    /// ago, with when they appeared.
    settling: HashMap<String, u64>,
    /// The page the controls are on, 0 the first.
    page: u8,
    /// A level changed since the last [`Remembered::take_changed`].
    changed: bool,
}

impl Remembered {
    /// Reads a stored file. Anything that does not parse, is too long, or is
    /// out of range is dropped knob by knob, never trusted.
    pub fn from_json(json: &str) -> Self {
        let mut remembered = Self::default();
        if json.len() as u64 > MAX_STORED_BYTES {
            return remembered;
        }
        let Ok(stored) = serde_json::from_str::<Stored>(json) else {
            return remembered;
        };
        if stored.version != VERSION {
            return remembered;
        }
        remembered.page = stored.page.min(crate::settings::MAX_DEVICE_PAGES as u8 - 1);
        for (slot, value) in remembered.levels.iter_mut().zip(stored.knobs) {
            *slot = serde_json::from_value::<Level>(value)
                .ok()
                .and_then(Level::valid);
        }
        remembered
    }

    pub fn to_json(&self) -> String {
        let stored = Stored {
            version: VERSION,
            knobs: self
                .levels
                .iter()
                .map(|level| serde_json::to_value(level).unwrap_or(serde_json::Value::Null))
                .collect(),
            page: self.page,
        };
        serde_json::to_string(&stored).unwrap_or_default()
    }

    /// The page the controls were last on, 0 the first.
    pub fn page(&self) -> u8 {
        self.page
    }

    /// The controls turned to `page`, kept so a restart comes back to it.
    pub fn set_page(&mut self, page: u8) {
        if self.page != page {
            self.page = page;
            self.changed = true;
        }
    }

    pub fn level(&self, knob: usize) -> Option<&Level> {
        self.levels.get(knob).and_then(Option::as_ref)
    }

    /// The knob was just set: `volume` and `muted` are what it shows now.
    /// The output and an unset knob are not remembered.
    pub fn record(&mut self, knob: usize, target: &Target, volume: u8, muted: bool) {
        let Some(slot) = self.levels.get_mut(knob) else {
            return;
        };
        let next = Level {
            target: target.clone(),
            volume: volume.min(100),
            muted,
        }
        .valid();
        if *slot != next {
            *slot = next;
            self.changed = true;
        }
    }

    /// The knobs' targets changed: a knob now following something else
    /// forgets what it was set to.
    pub fn retarget(&mut self, targets: &[Target; 4]) {
        for (slot, target) in self.levels.iter_mut().zip(targets) {
            if slot.as_ref().is_some_and(|level| level.target != *target) {
                *slot = None;
                self.changed = true;
            }
        }
    }

    /// The changes that bring each session that appeared since the last call,
    /// or less than [`SETTLE_MS`] before `now_ms`, to the level of the knob it
    /// belongs to. Sessions older than that are left as they are, whatever
    /// their volume. The first call after a start sees every session as new:
    /// that is the restart this exists for. `now_ms` is a monotonic clock.
    pub fn restore(
        &mut self,
        targets: &[Target; 4],
        sessions: &[Session],
        is_game: impl Fn(&str) -> bool,
        now_ms: u64,
    ) -> Vec<Command> {
        self.restore_with(targets, sessions, is_game, &Overrides::default(), now_ms)
    }

    /// [`Self::restore`] with the categories put right by hand
    /// ([`crate::audio::category_of`]).
    pub fn restore_with(
        &mut self,
        targets: &[Target; 4],
        sessions: &[Session],
        is_game: impl Fn(&str) -> bool,
        overrides: &Overrides,
        now_ms: u64,
    ) -> Vec<Command> {
        let seen = &self.seen;
        let settling = &mut self.settling;
        settling.retain(|id, since| {
            now_ms.saturating_sub(*since) < SETTLE_MS && sessions.iter().any(|s| s.id == *id)
        });
        let fresh: Vec<&Session> = sessions
            .iter()
            .filter(|session| !seen.contains(&session.id))
            .collect();
        let mut commands = Vec::new();
        if !fresh.is_empty() || !settling.is_empty() {
            for (level, target) in self.levels.iter().zip(targets) {
                let Some(level) = level.as_ref().filter(|level| level.target == *target) else {
                    continue;
                };
                let Some(ids) = members_with(target, sessions, &is_game, overrides) else {
                    continue;
                };
                let held: Vec<&Session> = sessions
                    .iter()
                    .filter(|s| {
                        ids.contains(&s.id.as_str())
                            && (settling.contains_key(&s.id) || !seen.contains(&s.id))
                    })
                    .collect();
                for session in held {
                    if settling.len() < MAX_SEEN {
                        settling.entry(session.id.clone()).or_insert(now_ms);
                    }
                    let volume = Command::SetVolume {
                        id: session.id.clone(),
                        volume: level.volume,
                    };
                    if session.volume != level.volume && !commands.contains(&volume) {
                        commands.push(volume);
                    }
                    let muted = Command::SetMuted {
                        id: session.id.clone(),
                        muted: level.muted,
                    };
                    if session.muted != level.muted && !commands.contains(&muted) {
                        commands.push(muted);
                    }
                }
            }
        }
        self.seen = sessions
            .iter()
            .take(MAX_SEEN)
            .map(|session| session.id.clone())
            .collect();
        commands
    }

    /// The file to store when a level changed since the last call, else `None`.
    pub fn take_changed(&mut self) -> Option<String> {
        std::mem::take(&mut self.changed).then(|| self.to_json())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::Category;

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

    fn calls() -> Target {
        Target::Category {
            category: Category::Calls,
        }
    }

    fn targets() -> [Target; 4] {
        crate::audio::default_targets()
    }

    #[test]
    fn a_new_session_of_the_knob_gets_its_level_and_mute() {
        let mut remembered = Remembered::default();
        remembered.record(0, &calls(), 3, true);
        let sessions = [
            session("discord", "Discord.exe", 100, false),
            session("spotify", "Spotify.exe", 100, false),
        ];
        assert_eq!(
            remembered.restore(&targets(), &sessions, |_| false, 0),
            vec![
                Command::SetVolume {
                    id: "discord".into(),
                    volume: 3
                },
                Command::SetMuted {
                    id: "discord".into(),
                    muted: true
                },
            ]
        );
    }

    #[test]
    fn a_session_already_seen_is_not_forced_again() {
        let mut remembered = Remembered::default();
        remembered.record(0, &calls(), 3, false);
        let first = [session("discord", "Discord.exe", 100, false)];
        assert_eq!(
            remembered.restore(&targets(), &first, |_| false, 0).len(),
            1
        );
        // Set to 60 in the system mixer once it settled: left alone.
        let later = [session("discord", "Discord.exe", 60, false)];
        assert!(remembered
            .restore(&targets(), &later, |_| false, SETTLE_MS)
            .is_empty());
        // Discord restarts: a new session, brought back down.
        let restarted = [session("discord-2", "Discord.exe", 100, false)];
        assert_eq!(
            remembered.restore(&targets(), &restarted, |_| false, SETTLE_MS + 1_000),
            vec![Command::SetVolume {
                id: "discord-2".into(),
                volume: 3
            }]
        );
    }

    /// BUG-0302: Hercules Stream Control puts its own stored 100% back on the
    /// Polaris desktop app's new session a moment after the knob gave it 6%.
    #[test]
    fn a_new_session_put_back_up_by_another_program_is_brought_down_again() {
        let mut remembered = Remembered::default();
        remembered.record(0, &calls(), 6, false);
        let booted = [session("polaris", "Polaris.exe", 100, false)];
        let down = vec![Command::SetVolume {
            id: "polaris".into(),
            volume: 6,
        }];
        assert_eq!(
            remembered.restore(&targets(), &booted, |_| false, 1_000),
            down
        );
        // Applied; a second later the vendor program sets 100% again.
        let applied = [session("polaris", "Polaris.exe", 6, false)];
        assert!(remembered
            .restore(&targets(), &applied, |_| false, 2_000)
            .is_empty());
        let reset = [session("polaris", "Polaris.exe", 100, false)];
        assert_eq!(
            remembered.restore(&targets(), &reset, |_| false, 3_000),
            down
        );
        // A mute flipped by someone else in the window is undone too.
        let muted = [session("polaris", "Polaris.exe", 6, true)];
        assert_eq!(
            remembered.restore(&targets(), &muted, |_| false, 4_000),
            vec![Command::SetMuted {
                id: "polaris".into(),
                muted: false
            }]
        );
        // Once the window has passed, a change stays.
        let raised = [session("polaris", "Polaris.exe", 80, false)];
        assert!(remembered
            .restore(&targets(), &raised, |_| false, 1_000 + SETTLE_MS)
            .is_empty());
        assert!(remembered.settling.is_empty());
    }

    #[test]
    fn a_session_of_no_remembered_knob_is_never_held() {
        let mut remembered = Remembered::default();
        remembered.record(0, &calls(), 6, false);
        let sessions = [session("spotify", "Spotify.exe", 100, false)];
        assert!(remembered
            .restore(&targets(), &sessions, |_| false, 0)
            .is_empty());
        assert!(remembered.settling.is_empty());
    }

    #[test]
    fn a_session_that_goes_away_stops_settling() {
        let mut remembered = Remembered::default();
        remembered.record(0, &calls(), 6, false);
        let booted = [session("discord", "Discord.exe", 100, false)];
        remembered.restore(&targets(), &booted, |_| false, 0);
        assert!(remembered.settling.contains_key("discord"));
        remembered.restore(&targets(), &[], |_| false, 1_000);
        assert!(remembered.settling.is_empty());
    }

    #[test]
    fn a_session_already_at_the_level_needs_nothing() {
        let mut remembered = Remembered::default();
        remembered.record(0, &calls(), 3, false);
        let sessions = [session("discord", "Discord.exe", 3, false)];
        assert!(remembered
            .restore(&targets(), &sessions, |_| false, 0)
            .is_empty());
    }

    #[test]
    fn a_call_app_beside_a_polaris_call_is_still_a_calls_app() {
        let mut remembered = Remembered::default();
        remembered.record(0, &calls(), 10, false);
        let sessions = [
            session("polaris", "Polaris.exe", 10, false),
            session("discord", "Discord.exe", 100, false),
        ];
        assert_eq!(
            remembered.restore(&targets(), &sessions, |_| false, 0),
            vec![Command::SetVolume {
                id: "discord".into(),
                volume: 10
            }]
        );
    }

    #[test]
    fn a_knob_given_another_target_starts_from_the_live_volume() {
        let mut remembered = Remembered::default();
        remembered.record(0, &calls(), 3, false);
        let mut changed = targets();
        changed[0] = Target::Category {
            category: Category::Music,
        };
        // A stored level for another target is never applied...
        let sessions = [session("spotify", "Spotify.exe", 100, false)];
        assert!(remembered
            .restore(&changed, &sessions, |_| false, 0)
            .is_empty());
        // ...and is forgotten once the settings say so.
        remembered.retarget(&changed);
        assert_eq!(remembered.level(0), None);
    }

    #[test]
    fn the_output_and_an_unset_knob_are_not_remembered() {
        let mut remembered = Remembered::default();
        remembered.record(3, &Target::Output, 20, false);
        remembered.record(2, &Target::None, 20, false);
        assert_eq!(remembered.level(3), None);
        assert_eq!(remembered.level(2), None);
        assert_eq!(remembered.take_changed(), None);
    }

    #[test]
    fn a_stored_level_reads_back_and_is_written_only_when_it_changed() {
        let mut remembered = Remembered::default();
        let spotify = Target::Program {
            program: "Spotify.exe".into(),
        };
        remembered.record(0, &calls(), 3, false);
        remembered.record(1, &spotify, 40, true);
        let stored = remembered.take_changed().expect("changed");
        assert_eq!(remembered.take_changed(), None);
        remembered.record(0, &calls(), 3, false);
        assert_eq!(remembered.take_changed(), None);

        let read = Remembered::from_json(&stored);
        assert_eq!(
            read.level(0),
            Some(&Level {
                target: calls(),
                volume: 3,
                muted: false
            })
        );
        assert_eq!(
            read.level(1),
            Some(&Level {
                target: spotify,
                volume: 40,
                muted: true
            })
        );
        assert_eq!(read.level(2), None);
    }

    #[test]
    fn a_damaged_or_foreign_file_is_never_trusted() {
        for json in [
            "",
            "not json",
            "[]",
            r#"{"version":2,"knobs":[{"target":{"kind":"category","category":"calls"},"volume":3,"muted":false}]}"#,
        ] {
            let read = Remembered::from_json(json);
            assert!((0..4).all(|knob| read.level(knob).is_none()), "{json}");
        }
        let long = format!(
            "{{\"version\":1,\"knobs\":[],\"pad\":\"{}\"}}",
            "x".repeat(20_000)
        );
        assert!(Remembered::from_json(&long).level(0).is_none());

        // Knob by knob: a bad one is dropped, the good one kept.
        let read = Remembered::from_json(&format!(
            r#"{{"version":1,"knobs":[
                {{"target":{{"kind":"category","category":"calls"}},"volume":250,"muted":false}},
                {{"target":{{"kind":"category","category":"music"}},"volume":-1,"muted":false}},
                {{"target":{{"kind":"program","program":"{}"}},"volume":5,"muted":false}},
                {{"target":{{"kind":"output"}},"volume":5,"muted":false}},
                {{"target":{{"kind":"category","category":"games"}},"volume":7,"muted":true}}
            ]}}"#,
            "p".repeat(300)
        ));
        assert!((0..4).all(|knob| read.level(knob).is_none()));

        let read = Remembered::from_json(
            r#"{"version":1,"knobs":[null,{"target":{"kind":"category","category":"music"},"volume":"loud","muted":false},{"target":{"kind":"category","category":"games"},"volume":7,"muted":true}]}"#,
        );
        assert_eq!(read.level(0), None);
        assert_eq!(read.level(1), None);
        assert_eq!(
            read.level(2),
            Some(&Level {
                target: Target::Category {
                    category: Category::Games
                },
                volume: 7,
                muted: true
            })
        );
    }

    #[test]
    fn the_sessions_kept_as_seen_are_bounded() {
        let mut remembered = Remembered::default();
        let many: Vec<Session> = (0..MAX_SEEN + 10)
            .map(|i| session(&format!("s{i}"), "app.exe", 50, false))
            .collect();
        remembered.restore(&targets(), &many, |_| false, 0);
        assert_eq!(remembered.seen.len(), MAX_SEEN);
    }
}
