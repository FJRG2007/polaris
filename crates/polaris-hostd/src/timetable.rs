//! Runs the scheduled commands of the services on this server, from the server.
//!
//! A job that only fires while Polaris can be reached stops the day the machine
//! Polaris runs on loses its power or its connection. So the timetable is kept here
//! and this is the only thing that runs it: Polaris hands it over, and collects what
//! each run printed when it can. With one owner there is nothing to agree on, so an
//! outage between the two neither loses a run nor starts it twice.
//!
//! Polaris parses the schedules and works out the time zones. What arrives is the
//! minutes, hours and days each job fires on, and when its zone's clocks change over
//! the next years, which is all that is needed to go on alone.
//!
//! A firing is written down before its command starts, so a crash in between skips it
//! instead of repeating it. Firings missed while the machine was off run once, when
//! it is back.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const MINUTE: u64 = 60;
/// How far back a missed firing is still run.
const CATCH_UP_S: u64 = 7 * 24 * 3600;
/// Seconds past a job's own timeout before it is given up on.
#[cfg_attr(not(unix), allow(dead_code))]
const GRACE_S: u64 = 30;
/// The end of the output kept per run. The end of a log is where the reason is.
const OUTPUT_LIMIT: usize = 64 * 1024;
/// Finished runs kept per job until Polaris collects them.
const KEPT_RUNS: usize = 100;
/// How much one collection prints. What is left goes in the next.
const COLLECT_BYTES: usize = 1024 * 1024;
const MAX_JOBS: usize = 20_000;
const MAX_COMMAND: usize = 16 * 1024;
/// How far clocks go back in any zone in use, in minutes.
const SETBACKS: [u64; 3] = [30, 60, 120];

/// `timeout` where the image has one, so the command stops inside the container when
/// its time is up. Positional arguments, so the command reaches `sh` as written.
#[cfg_attr(not(unix), allow(dead_code))]
const WRAPPER: &str = r#"if command -v timeout >/dev/null 2>&1; then exec timeout "$2" sh -c "$1"; else exec sh -c "$1"; fi"#;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Job {
    pub id: String,
    /// The container it runs in, and the project to look in when a deploy has just
    /// given it another name.
    pub container: String,
    pub project: Option<String>,
    pub command: String,
    pub timeout_seconds: u64,
    pub max_attempts: u32,
    pub retry_delay_seconds: u64,
    /// Unix seconds. Only what is due after this is run here.
    pub since: u64,
    pub minutes: Vec<u32>,
    pub hours: Vec<u32>,
    pub days: Vec<u32>,
    pub months: Vec<u32>,
    /// Sunday is 0.
    pub weekdays: Vec<u32>,
    pub any_day: bool,
    pub any_weekday: bool,
    /// From when, in Unix seconds, the zone is how many minutes ahead of UTC.
    pub offsets: Vec<(u64, i64)>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Timetable {
    /// What Polaris calls this version, to tell whether it has to send another.
    pub stamp: String,
    pub jobs: Vec<Job>,
}

fn is_name(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 128
        && text.starts_with(|c: char| c.is_ascii_alphanumeric())
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

/// Read a timetable sent by the dashboard, refusing anything that is not one.
pub fn parse(raw: &[u8]) -> Result<Timetable, &'static str> {
    let table: Timetable = serde_json::from_slice(raw).map_err(|_| "invalid timetable")?;
    if table.jobs.len() > MAX_JOBS {
        return Err("too many jobs in the timetable");
    }
    if !is_name(&table.stamp) {
        return Err("invalid timetable stamp");
    }
    let within = |list: &[u32], from: u32, to: u32| {
        !list.is_empty() && list.iter().all(|one| (from..=to).contains(one))
    };
    for job in &table.jobs {
        let named = is_name(&job.id)
            && is_name(&job.container)
            && job.project.as_deref().is_none_or(is_name);
        let timed = within(&job.minutes, 0, 59)
            && within(&job.hours, 0, 23)
            && within(&job.days, 1, 31)
            && within(&job.months, 1, 12)
            && within(&job.weekdays, 0, 6)
            && !job.offsets.is_empty()
            && job.offsets.len() <= 64
            && job.offsets.iter().all(|(_, ahead)| ahead.abs() <= 24 * 60);
        let bounded = (1..=86_400).contains(&job.timeout_seconds)
            && (1..=10).contains(&job.max_attempts)
            && job.retry_delay_seconds <= 86_400
            && !job.command.is_empty()
            && job.command.len() <= MAX_COMMAND
            && !job.command.contains('\0');
        if !(named && timed && bounded) {
            return Err("invalid job in the timetable");
        }
    }
    Ok(table)
}

/// What the clock on the wall says, to the minute.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Wall {
    year: i64,
    month: u32,
    day: u32,
    hour: u32,
    minute: u32,
    weekday: u32,
}

impl Job {
    fn wall(&self, at: u64) -> Wall {
        let ahead = self
            .offsets
            .iter()
            .rev()
            .find(|(from, _)| *from <= at)
            .or(self.offsets.first())
            .map_or(0, |(_, ahead)| *ahead);
        let minutes = (at / MINUTE) as i64 + ahead;
        let days = minutes.div_euclid(24 * 60);
        let of_day = minutes.rem_euclid(24 * 60) as u32;
        // Days since 1970 to a date, by eras of 400 years that start in March.
        let shifted = days + 719_468;
        let era = shifted.div_euclid(146_097);
        let of_era = shifted.rem_euclid(146_097);
        let year_of_era = (of_era - of_era / 1_460 + of_era / 36_524 - of_era / 146_096) / 365;
        let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
        let from_march = (5 * of_year + 2) / 153;
        let month = if from_march < 10 {
            from_march + 3
        } else {
            from_march - 9
        } as u32;
        Wall {
            year: year_of_era + era * 400 + i64::from(month <= 2),
            month,
            day: (of_year - (153 * from_march + 2) / 5 + 1) as u32,
            hour: of_day / 60,
            minute: of_day % 60,
            // The first day of 1970 was a Thursday.
            weekday: (days + 4).rem_euclid(7) as u32,
        }
    }

    /// Whether it fires on the minute `at` falls in, by the rules of the dashboard's
    /// own `nextCronRun`: either day field is enough when both are restricted, and a
    /// minute the clocks repeat fires once, unless the job runs every hour.
    fn fires(&self, at: u64) -> bool {
        let wall = self.wall(at);
        if !self.minutes.contains(&wall.minute)
            || !self.hours.contains(&wall.hour)
            || !self.months.contains(&wall.month)
        {
            return false;
        }
        let (by_day, by_weekday) = (
            self.days.contains(&wall.day),
            self.weekdays.contains(&wall.weekday),
        );
        let on_day = match (self.any_day, self.any_weekday) {
            (true, true) => true,
            (true, false) => by_weekday,
            (false, true) => by_day,
            (false, false) => by_day || by_weekday,
        };
        let every_hour = (0..24).all(|hour| self.hours.contains(&hour));
        on_day
            && (every_hour
                || !SETBACKS
                    .iter()
                    .any(|back| self.wall(at.saturating_sub(back * MINUTE)) == wall))
    }

    /// The last minute it fired on after `seen`, up to `now`.
    fn due(&self, seen: u64, now: u64) -> Option<u64> {
        let from = seen.max(self.since).max(now.saturating_sub(CATCH_UP_S));
        let mut at = now / MINUTE * MINUTE;
        while at > from {
            if self.fires(at) {
                return Some(at);
            }
            at -= MINUTE;
        }
        None
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct Retry {
    at: u64,
    attempt: u32,
}

/// What has to outlive a restart of this program.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct State {
    /// Up to when each job's firings have been dealt with.
    seen: HashMap<String, u64>,
    retries: HashMap<String, Retry>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Running,
    Succeeded,
    Failed,
    TimedOut,
    Skipped,
}

/// One run, as Polaris collects it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub job: String,
    /// schedule | retry
    pub trigger: String,
    pub attempt: u32,
    pub status: Outcome,
    pub exit_code: Option<i64>,
    /// notRunning | exited | timedOut | notStarted | interrupted | busy
    pub reason: Option<String>,
    pub output: String,
    pub started_at: u64,
    pub finished_at: Option<u64>,
    /// Another try follows, so this is not the last word.
    pub retrying: bool,
    /// The engine's name for the command, to find it again after a restart.
    #[serde(default)]
    pub exec: Option<String>,
}

/// What to start now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Start {
    pub job: Job,
    pub attempt: u32,
    /// The last one is still going: written down, not started.
    pub busy: bool,
}

impl State {
    /// Everything due, noted as dealt with. Touches nothing else.
    pub fn take_due(&mut self, table: &Timetable, busy: &HashSet<String>, now: u64) -> Vec<Start> {
        let held: HashSet<&str> = table.jobs.iter().map(|job| job.id.as_str()).collect();
        self.seen.retain(|id, _| held.contains(id.as_str()));
        self.retries.retain(|id, _| held.contains(id.as_str()));
        let mut starts = Vec::new();
        for job in &table.jobs {
            let seen = self.seen.get(&job.id).copied().unwrap_or(0);
            let is_busy = busy.contains(&job.id);
            if let Some(at) = job.due(seen, now) {
                self.seen.insert(job.id.clone(), at);
                // A new firing takes the place of a retry of the last one.
                self.retries.remove(&job.id);
                starts.push(Start {
                    job: job.clone(),
                    attempt: 1,
                    busy: is_busy,
                });
            } else if let (Some(retry), false) = (self.retries.get(&job.id).copied(), is_busy) {
                if retry.at <= now {
                    self.retries.remove(&job.id);
                    starts.push(Start {
                        job: job.clone(),
                        attempt: retry.attempt,
                        busy: false,
                    });
                }
            }
        }
        starts
    }

    /// Plan another try of a run that did not succeed. Whether there is one.
    fn retry(&mut self, job: &Job, attempt: u32, now: u64) -> bool {
        if attempt >= job.max_attempts {
            return false;
        }
        let at = now + job.retry_delay_seconds * u64::from(attempt);
        let attempt = attempt + 1;
        self.retries.insert(job.id.clone(), Retry { at, attempt });
        true
    }
}

/// The end of what a command printed, out of the engine's frames: a byte for the
/// stream, three of nothing, four for the length, and that many of text.
#[derive(Default)]
#[cfg_attr(not(unix), allow(dead_code))]
struct Printed {
    header: Vec<u8>,
    left: usize,
    tail: Vec<u8>,
}

#[cfg_attr(not(unix), allow(dead_code))]
impl Printed {
    fn take(&mut self, mut bytes: &[u8]) {
        while !bytes.is_empty() {
            if self.left == 0 {
                let wanted = (8 - self.header.len()).min(bytes.len());
                self.header.extend_from_slice(&bytes[..wanted]);
                bytes = &bytes[wanted..];
                if self.header.len() == 8 {
                    let size = [
                        self.header[4],
                        self.header[5],
                        self.header[6],
                        self.header[7],
                    ];
                    self.left = u32::from_be_bytes(size) as usize;
                    self.header.clear();
                }
                continue;
            }
            let wanted = self.left.min(bytes.len());
            self.tail.extend_from_slice(&bytes[..wanted]);
            self.left -= wanted;
            bytes = &bytes[wanted..];
            if self.tail.len() > 2 * OUTPUT_LIMIT {
                self.tail.drain(..self.tail.len() - OUTPUT_LIMIT);
            }
        }
    }

    fn text(&self) -> String {
        let from = self.tail.len().saturating_sub(OUTPUT_LIMIT);
        // A NUL cannot be stored where this ends up.
        String::from_utf8_lossy(&self.tail[from..]).replace('\0', "")
    }
}

// --- Files -----------------------------------------------------------------

fn table_file(dir: &Path) -> PathBuf {
    dir.join("timetable.json")
}

#[cfg_attr(not(unix), allow(dead_code))]
fn state_file(dir: &Path) -> PathBuf {
    dir.join("timetable-state.json")
}

fn runs_dir(dir: &Path) -> PathBuf {
    dir.join("runs")
}

pub fn write(dir: &Path, table: &Timetable) -> io::Result<()> {
    crate::guard::write_whole(&table_file(dir), &serde_json::to_vec(table)?)
}

fn read(dir: &Path) -> Timetable {
    fs::read(table_file(dir))
        .ok()
        .and_then(|raw| parse(&raw).ok())
        .unwrap_or_default()
}

fn write_run(dir: &Path, run: &Run) -> io::Result<()> {
    let file = runs_dir(dir).join(format!("{}.json", run.id));
    crate::guard::write_whole(&file, &serde_json::to_vec(run)?)
}

/// The names of the runs kept, oldest first.
fn run_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(runs_dir(dir))
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter_map(|name| name.strip_suffix(".json").map(ToString::to_string))
        .collect();
    names.sort();
    names
}

fn read_run(dir: &Path, name: &str) -> Option<Run> {
    serde_json::from_slice(&fs::read(runs_dir(dir).join(format!("{name}.json"))).ok()?).ok()
}

/// What Polaris collects: the version of the timetable held, and the runs, oldest
/// first, as many as fit.
pub fn collect(dir: &Path) -> serde_json::Value {
    let mut runs = Vec::new();
    let mut size = 0;
    let mut more = false;
    for name in run_names(dir) {
        let Some(run) = read_run(dir, &name) else {
            continue;
        };
        size += run.output.len() + 512;
        if size > COLLECT_BYTES && !runs.is_empty() {
            more = true;
            break;
        }
        runs.push(run);
    }
    serde_json::json!({ "stamp": read(dir).stamp, "runs": runs, "more": more })
}

/// Let go of the finished runs Polaris says it has.
pub fn collected(dir: &Path, raw: &[u8]) -> Result<(), &'static str> {
    let names: Vec<String> = serde_json::from_slice(raw).map_err(|_| "invalid list of runs")?;
    if !names.iter().all(|name| is_name(name)) {
        return Err("invalid name in the list of runs");
    }
    for name in names {
        if read_run(dir, &name).is_some_and(|run| run.status != Outcome::Running) {
            let _ = fs::remove_file(runs_dir(dir).join(format!("{name}.json")));
        }
    }
    Ok(())
}

/// Keep the newest finished runs of a job while nobody collects them.
#[cfg_attr(not(unix), allow(dead_code))]
fn prune(dir: &Path, job: &str) {
    let ending = format!("-{job}");
    let mut names = run_names(dir);
    names.retain(|name| name.ends_with(&ending));
    let spare = names.len().saturating_sub(KEPT_RUNS);
    for name in names.into_iter().take(spare) {
        if read_run(dir, &name).is_none_or(|run| run.status != Outcome::Running) {
            let _ = fs::remove_file(runs_dir(dir).join(format!("{name}.json")));
        }
    }
}

// --- The loop --------------------------------------------------------------

#[cfg(unix)]
pub use run::run;

#[cfg(unix)]
mod run {
    use super::*;
    use crate::docker::socket_request;
    use std::io::{Read, Write};
    use std::os::unix::net::UnixStream;
    use std::sync::mpsc::{channel, Sender};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    const TICK: Duration = Duration::from_secs(5);

    fn since_epoch() -> Duration {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
    }

    fn now() -> u64 {
        since_epoch().as_secs()
    }

    fn get(socket: &Path, path: &str) -> Option<serde_json::Value> {
        let (status, body) = socket_request(socket, "GET", path, None).ok()?;
        (status == 200).then(|| serde_json::from_slice(&body).ok())?
    }

    /// The running container a job belongs in: the one named, or else the newest of
    /// its project, which is what a deploy leaves when it changes the name.
    fn container(socket: &Path, job: &Job) -> Option<String> {
        let all = get(socket, "/containers/json")?;
        let rows = all.as_array()?;
        let wanted = format!("/{}", job.container);
        let named = rows.iter().find(|row| {
            row["Names"]
                .as_array()
                .is_some_and(|names| names.iter().any(|name| name.as_str() == Some(&wanted)))
        });
        let found = named.or_else(|| {
            let project = job.project.as_deref()?;
            let release = format!("{project}-");
            rows.iter()
                .filter(|row| {
                    row["Labels"]["com.docker.compose.project"]
                        .as_str()
                        .is_some_and(|label| label == project || label.starts_with(&release))
                })
                .max_by_key(|row| row["Created"].as_i64())
        });
        found?["Id"].as_str().map(ToString::to_string)
    }

    fn prepare(socket: &Path, id: &str, job: &Job) -> Option<String> {
        let create = serde_json::json!({
            "AttachStdout": true,
            "AttachStderr": true,
            "Cmd": [
                "sh", "-c", WRAPPER, "polaris",
                job.command, job.timeout_seconds.to_string(),
            ],
        })
        .to_string();
        let path = format!("/containers/{id}/exec");
        let (status, body) = socket_request(socket, "POST", &path, Some(&create)).ok()?;
        if status != 201 {
            return None;
        }
        let made: serde_json::Value = serde_json::from_slice(&body).ok()?;
        made["Id"].as_str().map(ToString::to_string)
    }

    /// Whether it is still going, and the code it left with.
    fn look(socket: &Path, exec: &str) -> Option<(bool, Option<i64>)> {
        let said = get(socket, &format!("/exec/{exec}/json"))?;
        Some((said["Running"].as_bool()?, said["ExitCode"].as_i64()))
    }

    /// Start a prepared command and read what it prints until it ends or its time,
    /// with some to spare, is up.
    fn follow(socket: &Path, exec: &str, until: u64) -> io::Result<String> {
        let mut stream = UnixStream::connect(socket)?;
        stream.set_write_timeout(Some(Duration::from_secs(30)))?;
        stream.set_read_timeout(Some(TICK))?;
        let body = r#"{"Detach":false,"Tty":false}"#;
        write!(
            stream,
            "POST /exec/{exec}/start HTTP/1.1\r\nHost: docker\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )?;
        let mut head: Option<Vec<u8>> = Some(Vec::new());
        let mut printed = Printed::default();
        let mut chunk = [0u8; 16 * 1024];
        loop {
            match stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(read) => match head.as_mut() {
                    None => printed.take(&chunk[..read]),
                    Some(kept) => {
                        kept.extend_from_slice(&chunk[..read]);
                        let end = kept.windows(4).position(|four| four == b"\r\n\r\n");
                        if let Some(end) = end {
                            printed.take(&kept[end + 4..]);
                            head = None;
                        } else if kept.len() > 64 * 1024 {
                            return Err(io::ErrorKind::InvalidData.into());
                        }
                    }
                },
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock
                            | io::ErrorKind::TimedOut
                            | io::ErrorKind::Interrupted
                    ) =>
                {
                    // Something it left behind may hold its output open for good.
                    let ended = matches!(look(socket, exec), Some((false, Some(_))));
                    if ended || now() >= until {
                        break;
                    }
                }
                Err(_) => break,
            }
            if now() >= until {
                break;
            }
        }
        Ok(printed.text())
    }

    /// Say how a command ended, once it is no longer read.
    fn settle(run: &mut Run, seen: Option<(bool, Option<i64>)>) {
        let (status, reason) = match seen {
            Some((true, _)) => (Outcome::TimedOut, Some("timedOut")),
            Some((false, Some(code))) => {
                run.exit_code = Some(code);
                match code {
                    0 => (Outcome::Succeeded, None),
                    // What `timeout` leaves with when it had to stop the command.
                    124 => (Outcome::TimedOut, Some("timedOut")),
                    _ => (Outcome::Failed, Some("exited")),
                }
            }
            _ => (Outcome::Failed, Some("interrupted")),
        };
        run.status = status;
        run.reason = reason.map(ToString::to_string);
    }

    fn carry_out(dir: &Path, socket: &Path, job: &Job, run: &mut Run) {
        let fail = |run: &mut Run, reason: &str| {
            run.status = Outcome::Failed;
            run.reason = Some(reason.to_string());
        };
        let Some(id) = container(socket, job) else {
            return fail(run, "notRunning");
        };
        let Some(exec) = prepare(socket, &id, job) else {
            return fail(run, "notStarted");
        };
        run.exec = Some(exec.clone());
        keep(dir, run);
        match follow(
            socket,
            &exec,
            run.started_at + job.timeout_seconds + GRACE_S,
        ) {
            Ok(output) => {
                run.output = output;
                settle(run, look(socket, &exec));
            }
            Err(_) => fail(run, "notStarted"),
        }
    }

    /// Wait for a command that was going when this program was replaced. What it
    /// prints meanwhile is lost; how it ends is not.
    fn pick_up(socket: &Path, job: Option<&Job>, run: &mut Run) {
        let until = run.started_at + job.map_or(0, |job| job.timeout_seconds) + GRACE_S;
        let seen = loop {
            let seen = run.exec.as_deref().and_then(|exec| look(socket, exec));
            if !matches!(seen, Some((true, _))) || now() >= until {
                break seen;
            }
            std::thread::sleep(TICK);
        };
        settle(run, seen);
    }

    fn keep(dir: &Path, run: &Run) {
        if let Err(error) = write_run(dir, run) {
            eprintln!("polaris-hostd: a scheduled run could not be kept: {error}");
        }
    }

    type Ended = (Option<Job>, Run);

    /// Work on a run in a thread of its own, and say when it is over. One that cannot
    /// have a thread is over at once.
    fn spawn(
        tx: &Sender<Ended>,
        job: Option<Job>,
        run: Run,
        work: impl FnOnce(&mut Run) + Send + 'static,
    ) {
        let (sender, mut going, theirs) = (tx.clone(), run.clone(), job.clone());
        let made = std::thread::Builder::new()
            .stack_size(256 * 1024)
            .spawn(move || {
                work(&mut going);
                going.finished_at = Some(now());
                let _ = sender.send((theirs, going));
            });
        if made.is_err() {
            let mut run = run;
            run.status = Outcome::Failed;
            run.reason = Some("notStarted".into());
            let _ = tx.send((job, run));
        }
    }

    /// Run this server's timetable until the process ends.
    pub fn run(dir: &Path, socket: &Path) {
        let mut state: State = fs::read(state_file(dir))
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default();
        let mut busy: HashSet<String> = HashSet::new();
        let (tx, rx) = channel::<Ended>();
        let table = read(dir);
        for name in run_names(dir) {
            let Some(run) = read_run(dir, &name).filter(|run| run.status == Outcome::Running)
            else {
                continue;
            };
            busy.insert(run.job.clone());
            let job = table.jobs.iter().find(|job| job.id == run.job).cloned();
            let (socket, theirs) = (socket.to_path_buf(), job.clone());
            spawn(&tx, job, run, move |run| {
                pick_up(&socket, theirs.as_ref(), run)
            });
        }
        loop {
            let before = state.clone();
            for (job, mut run) in rx.try_iter() {
                busy.remove(&run.job);
                run.finished_at = run.finished_at.or(Some(now()));
                run.retrying = run.status != Outcome::Succeeded
                    && job.is_some_and(|job| state.retry(&job, run.attempt, now()));
                keep(dir, &run);
                prune(dir, &run.job);
            }
            let starts = state.take_due(&read(dir), &busy, now());
            if state != before {
                let bytes = serde_json::to_vec(&state).unwrap_or_default();
                // Before anything starts: a firing not written down could run twice.
                if let Err(error) = crate::guard::write_whole(&state_file(dir), &bytes) {
                    eprintln!("polaris-hostd: the timetable could not be kept: {error}");
                }
            }
            for start in starts {
                let Start {
                    job,
                    attempt,
                    busy: still,
                } = start;
                let trigger = if attempt > 1 { "retry" } else { "schedule" };
                let mut run = Run {
                    id: format!("{}-{}", since_epoch().as_millis(), job.id),
                    job: job.id.clone(),
                    trigger: trigger.into(),
                    attempt,
                    status: Outcome::Running,
                    exit_code: None,
                    reason: None,
                    output: String::new(),
                    started_at: now(),
                    finished_at: None,
                    retrying: false,
                    exec: None,
                };
                if still {
                    run.status = Outcome::Skipped;
                    run.reason = Some("busy".into());
                    run.finished_at = Some(now());
                    keep(dir, &run);
                    prune(dir, &run.job);
                    continue;
                }
                keep(dir, &run);
                busy.insert(job.id.clone());
                let (dir, socket, theirs) = (dir.to_path_buf(), socket.to_path_buf(), job.clone());
                spawn(&tx, Some(job), run, move |run| {
                    carry_out(&dir, &socket, &theirs, run)
                });
            }
            std::thread::sleep(TICK);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2027-01-04 00:00 UTC, a Monday.
    const MONDAY: u64 = 1_799_020_800;
    const HOUR: u64 = 3600;
    const DAY: u64 = 24 * HOUR;

    fn all(from: u32, to: u32) -> Vec<u32> {
        (from..=to).collect()
    }

    /// Every day at 03:30.
    fn nightly() -> Job {
        Job {
            id: "job-1".into(),
            container: "web".into(),
            project: Some("polaris-abc".into()),
            command: "true".into(),
            timeout_seconds: 60,
            max_attempts: 1,
            retry_delay_seconds: 60,
            since: MONDAY,
            minutes: vec![30],
            hours: vec![3],
            days: all(1, 31),
            months: all(1, 12),
            weekdays: all(0, 6),
            any_day: true,
            any_weekday: true,
            offsets: vec![(0, 0)],
        }
    }

    fn table(job: Job) -> Timetable {
        Timetable {
            stamp: "one".into(),
            jobs: vec![job],
        }
    }

    /// What the dashboard sends, checked there too in `service-timetable.test.ts`.
    #[test]
    fn the_timetable_the_dashboard_sends_is_read() {
        let table = parse(include_bytes!("timetable.example.json")).unwrap();
        assert_eq!(table.jobs.len(), 1);
        let job = &table.jobs[0];
        // 09:00 in Madrid, in winter and in summer.
        assert!(job.fires(MONDAY + 8 * HOUR));
        assert!(!job.fires(MONDAY + 9 * HOUR));
        assert!(job.fires(MONDAY + 182 * DAY + 7 * HOUR));
    }

    #[test]
    fn a_timetable_that_is_not_one_is_refused() {
        let refused = |change: fn(&mut Job)| {
            let mut job = nightly();
            change(&mut job);
            parse(&serde_json::to_vec(&table(job)).unwrap()).is_err()
        };
        assert!(!refused(|_| ()));
        assert!(refused(|job| job.id = "../../etc".into()));
        assert!(refused(|job| job.container = "a/b".into()));
        assert!(refused(|job| job.minutes = vec![60]));
        assert!(refused(|job| job.days = Vec::new()));
        assert!(refused(|job| job.offsets = Vec::new()));
        assert!(refused(|job| job.command = "a\0b".into()));
    }

    #[test]
    fn dates_are_read_right() {
        let job = nightly();
        let wall = job.wall(MONDAY);
        assert_eq!(
            (wall.year, wall.month, wall.day, wall.weekday),
            (2027, 1, 4, 1)
        );
        // 2028-02-29 12:34, a Tuesday.
        let wall = job.wall(1_835_440_440);
        assert_eq!(
            (
                wall.year,
                wall.month,
                wall.day,
                wall.hour,
                wall.minute,
                wall.weekday
            ),
            (2028, 2, 29, 12, 34, 2)
        );
    }

    #[test]
    fn a_firing_runs_once_and_a_missed_one_runs_when_the_machine_is_back() {
        let (table, none) = (table(nightly()), HashSet::new());
        let mut state = State::default();
        let at = MONDAY + 3 * HOUR + 30 * MINUTE;
        assert!(state.take_due(&table, &none, at - 1).is_empty());
        assert_eq!(state.take_due(&table, &none, at + 4).len(), 1);
        assert!(state.take_due(&table, &none, at + 9).is_empty());
        // Off for three days: one run, not three.
        assert_eq!(state.take_due(&table, &none, at + 3 * DAY + HOUR).len(), 1);
        assert!(state
            .take_due(&table, &none, at + 3 * DAY + HOUR + 5)
            .is_empty());
    }

    #[test]
    fn what_polaris_already_ran_is_not_run_here() {
        let at = MONDAY + 3 * HOUR + 30 * MINUTE;
        let job = Job {
            since: at,
            ..nightly()
        };
        let mut state = State::default();
        assert!(state
            .take_due(&table(job), &HashSet::new(), at + 30)
            .is_empty());
    }

    #[test]
    fn one_still_going_is_noted_and_not_started_again() {
        let mut state = State::default();
        let busy = HashSet::from(["job-1".to_string()]);
        let at = MONDAY + 3 * HOUR + 30 * MINUTE;
        let starts = state.take_due(&table(nightly()), &busy, at);
        assert_eq!(starts.len(), 1);
        assert!(starts[0].busy);
    }

    #[test]
    fn a_failed_run_is_tried_again_as_often_as_it_says() {
        let job = Job {
            max_attempts: 2,
            ..nightly()
        };
        let (table, none) = (table(job.clone()), HashSet::new());
        let mut state = State::default();
        let at = MONDAY + 3 * HOUR + 30 * MINUTE;
        state.take_due(&table, &none, at);
        assert!(state.retry(&job, 1, at));
        assert!(state.take_due(&table, &none, at + 59).is_empty());
        let again = state.take_due(&table, &none, at + 60);
        assert_eq!(again[0].attempt, 2);
        assert!(!state.retry(&job, 2, at + 60));
    }

    #[test]
    fn the_hour_the_clocks_repeat_fires_once() {
        // Madrid goes from two hours ahead to one at 01:00 UTC on 2027-10-31.
        let change = MONDAY + 300 * DAY + HOUR;
        let mut job = Job {
            hours: vec![2],
            offsets: vec![(0, 120), (change, 60)],
            ..nightly()
        };
        assert!(job.fires(change - 30 * MINUTE));
        assert!(!job.fires(change + 30 * MINUTE));
        // One that runs every hour names no time that could happen twice.
        job.hours = all(0, 23);
        assert!(job.fires(change + 30 * MINUTE));
    }

    #[test]
    fn either_day_field_is_enough_when_both_are_given() {
        let job = Job {
            days: vec![15],
            weekdays: vec![1],
            any_day: false,
            any_weekday: false,
            ..nightly()
        };
        let at = MONDAY + 3 * HOUR + 30 * MINUTE;
        assert!(job.fires(at));
        assert!(!job.fires(at + DAY));
        // Friday the 15th.
        assert!(job.fires(at + 11 * DAY));
    }

    #[test]
    fn output_is_read_however_it_is_cut_and_keeps_its_end() {
        let frame = |stream: u8, text: &str| {
            let mut bytes = vec![stream, 0, 0, 0];
            bytes.extend((text.len() as u32).to_be_bytes());
            bytes.extend(text.as_bytes());
            bytes
        };
        let all = [frame(1, "out\n"), frame(2, "err\n")].concat();
        for size in 1..all.len() {
            let mut printed = Printed::default();
            all.chunks(size).for_each(|part| printed.take(part));
            assert_eq!(printed.text(), "out\nerr\n");
        }
        let mut printed = Printed::default();
        printed.take(&frame(1, &"a".repeat(5 * OUTPUT_LIMIT)));
        printed.take(&frame(1, "the end"));
        assert_eq!(printed.text().len(), OUTPUT_LIMIT);
        assert!(printed.text().ends_with("the end"));
    }

    #[test]
    fn runs_wait_until_they_are_collected() {
        let dir = std::env::temp_dir().join(format!("polaris-timetable-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let run = |id: &str, status| Run {
            id: id.into(),
            job: "job-1".into(),
            trigger: "schedule".into(),
            attempt: 1,
            status,
            exit_code: Some(0),
            reason: None,
            output: "done".into(),
            started_at: 1,
            finished_at: Some(2),
            retrying: false,
            exec: None,
        };
        write(&dir, &table(nightly())).unwrap();
        write_run(&dir, &run("1-job-1", Outcome::Succeeded)).unwrap();
        write_run(&dir, &run("2-job-1", Outcome::Running)).unwrap();
        let said = collect(&dir);
        assert_eq!(said["stamp"], "one");
        assert_eq!(said["runs"].as_array().unwrap().len(), 2);
        assert!(collected(&dir, br#"["../timetable"]"#).is_err());
        collected(&dir, br#"["1-job-1","2-job-1","gone"]"#).unwrap();
        assert_eq!(run_names(&dir), ["2-job-1"]);
        for at in 10..10 + KEPT_RUNS + 5 {
            write_run(&dir, &run(&format!("{at:04}-job-1"), Outcome::Succeeded)).unwrap();
        }
        prune(&dir, "job-1");
        assert!(run_names(&dir).len() <= KEPT_RUNS + 1);
        assert!(run_names(&dir).contains(&"2-job-1".to_string()));
        let _ = fs::remove_dir_all(&dir);
    }
}
