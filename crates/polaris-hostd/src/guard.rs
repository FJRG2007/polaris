//! Keeps this machine answering when something on it runs away.
//!
//! A leaking service, a query that eats every core or a fork bomb does not only
//! hurt itself: the whole machine starts to thrash, and by the time anybody
//! looks, nothing on it answers any more, SSH included. So this runs on the
//! machine itself, on a short timer, and never waits to be asked from outside.
//!
//! In order, from what nobody notices to what somebody does:
//!
//! 1. a ceiling on every container that has none: all of the machine's memory
//!    but a reserve, and a bounded number of processes. One container alone can
//!    then no longer take the machine with it;
//! 2. when memory runs short, the container that is growing is held to what it
//!    uses plus part of what is left. If it goes on growing, the kernel ends a
//!    process inside that container instead of picking one on the machine. When
//!    it is PostgreSQL, the query behind it is canceled first: a process killed
//!    there takes every other connection with it;
//! 3. when the processor is saturated by one container, that container is held
//!    to most of the machine rather than all of it;
//! 4. when the machine is about to stop answering anyway, the biggest container
//!    that is not protected is restarted, a bounded number of times an hour.
//!
//! Apart from all that, a service that was healthy and has stopped passing its own
//! health check is restarted: it runs, so the engine leaves it there, answering
//! nobody. One whose check never passed is left alone, since what is broken then may
//! be the check.
//!
//! It also keeps what used the memory in the last minutes, on disk, so a machine
//! that did go down says why once it is back.
//!
//! What was held is let go once the machine has been calm for a while. Every
//! limit is changed on the running container, so nothing restarts for 1 to 3.
//!
//! The decision is `Guard::decide`, which touches nothing: the loop reads,
//! decides and applies. State and policy are files, so the same code serves the
//! host daemon and the standalone `polaris-hostd guard` other servers run.

use std::collections::HashMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

const MIB: u64 = 1024 * 1024;
const GIB: u64 = 1024 * MIB;

/// How often the machine is read. Reading it is two files under `/proc`.
#[cfg_attr(not(unix), allow(dead_code))]
const TICK: Duration = Duration::from_secs(2);
/// How often containers are read while nothing is wrong, in ticks.
#[cfg_attr(not(unix), allow(dead_code))]
const CALM_EVERY: u64 = 10;

/// The most processes a container without a limit of its own may hold. Far past
/// what a busy database or a JVM uses; a fork bomb reaches it in a second.
const PIDS_CEILING: i64 = 16_384;
/// The processor weight of Polaris's own containers (the default is 1024), so
/// the dashboard and the edge keep answering on a saturated machine.
const CORE_SHARES: i64 = 4096;

/// How far back a container's growth is measured.
const GROWTH_WINDOW_S: u64 = 60;
/// Consecutive critical readings before anything is restarted.
const CRITICAL_TICKS: u32 = 3;
/// Seconds between two restarts, for the first to take effect.
const RESTART_GAP_S: u64 = 60;
const RESTARTS_PER_HOUR: usize = 3;
/// Seconds a service goes on failing its health check, after the engine has already
/// given up on it, before it is restarted.
const HUNG_S: u64 = 60;
/// What a restart for that reason carries, beside the kind every dashboard knows.
const NOT_ANSWERING: &str = "not-answering";
/// How the projects Polaris starts are named.
const OWN_PROJECTS: &str = "polaris-";
/// Seconds a container has to saturate the processor before it is held back.
const CPU_SUSTAINED_S: u64 = 60;
/// Seconds of calm before what was held is let go; doubled every time the same
/// container has to be held again, so the two do not take turns.
const CALM_S: u64 = 300;
const MAX_CALM_S: u64 = 3600;
/// Hold records of containers not seen for this long are forgotten.
const FORGET_HOLDS_S: u64 = 24 * 3600;

const MAX_EVENTS: usize = 200;
/// Readings kept of the last minutes: three while memory is short, half an hour
/// while it is not.
const MAX_TRAIL: usize = 90;
/// The containers named in each of them.
const TRAIL_TOP: usize = 3;
/// Seconds a query has to end after being canceled before it is asked again.
const QUERY_GRACE_S: u64 = 4;
const MAX_POLICY_NAMES: usize = 2000;

/// What the operator chose. Everything on is the default, for a machine nobody
/// has configured.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    /// Off changes nothing any more and lets go of what is held.
    pub enabled: bool,
    /// Whether step 4 may restart a container.
    pub restart: bool,
    /// Projects or containers never restarted.
    #[serde(default)]
    pub protect: Vec<String>,
    /// Projects or containers restarted before any other.
    #[serde(default)]
    pub expendable: Vec<String>,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            enabled: true,
            restart: true,
            protect: Vec::new(),
            expendable: Vec::new(),
        }
    }
}

/// Read a policy sent by the dashboard, refusing anything that is not one.
pub fn parse_policy(raw: &[u8]) -> Result<Policy, &'static str> {
    let policy: Policy = serde_json::from_slice(raw).map_err(|_| "invalid guard policy")?;
    let names = policy.protect.iter().chain(&policy.expendable);
    if policy.protect.len() + policy.expendable.len() > MAX_POLICY_NAMES {
        return Err("too many names in the guard policy");
    }
    for name in names {
        let shaped = !name.is_empty()
            && name.len() <= 128
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'));
        if !shaped {
            return Err("invalid name in the guard policy");
        }
    }
    Ok(policy)
}

/// The machine at one moment.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    pub memory_total: u64,
    pub memory_available: u64,
    /// Share of the last 10 s every task spent waiting for memory, 0-100. None
    /// on a kernel without pressure information.
    pub memory_stall: Option<f64>,
    /// Share of the last 60 s some task waited for a processor, 0-100.
    pub cpu_stall: Option<f64>,
    pub cores: u32,
}

/// The limits a container runs with, as the engine reports them.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    /// 0 is no limit.
    pub memory: i64,
    pub memory_swap: i64,
    pub nano_cpus: i64,
    pub cpu_quota: i64,
    pub cpu_shares: i64,
    pub pids: i64,
}

/// One running container at one moment.
#[derive(Debug, Clone, PartialEq)]
pub struct Reading {
    pub id: String,
    pub name: String,
    pub project: Option<String>,
    /// One of Polaris's own: never held back, never restarted.
    pub core: bool,
    pub postgres: bool,
    /// Whether it passes its health check; None without one, or not known yet.
    pub healthy: Option<bool>,
    /// Memory it cannot give back, without the page cache.
    pub memory: u64,
    /// Processor time used since it started, in nanoseconds.
    pub cpu_total: u64,
    pub limits: Limits,
}

/// A change to one container.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    Update {
        id: String,
        change: Change,
    },
    Restart {
        id: String,
    },
    /// Cancel the query using the most memory in a PostgreSQL container, or end
    /// its connection when it is the one that was already canceled.
    StopQuery {
        id: String,
        least_kb: u64,
        canceled: Option<u32>,
    },
}

/// The limits to set on a running container; None leaves one as it is.
#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq, Eq)]
pub struct Change {
    #[serde(rename = "Memory", skip_serializing_if = "Option::is_none")]
    pub memory: Option<i64>,
    #[serde(rename = "MemorySwap", skip_serializing_if = "Option::is_none")]
    pub memory_swap: Option<i64>,
    #[serde(rename = "CpuPeriod", skip_serializing_if = "Option::is_none")]
    pub cpu_period: Option<i64>,
    #[serde(rename = "CpuQuota", skip_serializing_if = "Option::is_none")]
    pub cpu_quota: Option<i64>,
    #[serde(rename = "CpuShares", skip_serializing_if = "Option::is_none")]
    pub cpu_shares: Option<i64>,
    #[serde(rename = "PidsLimit", skip_serializing_if = "Option::is_none")]
    pub pids: Option<i64>,
}

impl Change {
    fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum EventKind {
    MemoryHeld,
    CpuHeld,
    Released,
    Restarted,
    /// A query was canceled, or its connection ended.
    QueryStopped,
    /// The machine restarted having run short of memory; `container` is what
    /// was using the most.
    WentDown,
    /// The machine is about to stop answering and there is nothing left that
    /// may be restarted.
    Helpless,
}

/// Something the guard did, for the dashboard to show and tell.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    /// Grows by one per event and never repeats, so a reader knows where it was.
    pub seq: u64,
    /// Unix seconds.
    pub at: u64,
    pub kind: EventKind,
    pub container: Option<String>,
    pub project: Option<String>,
    /// What the container used: bytes, or hundredths of the machine's processor.
    pub used: u64,
    /// What it was held to, in the same unit; 0 when nothing was.
    pub limit: u64,
    pub memory_available: u64,
    pub memory_total: u64,
    /// Whose query it was: the database's user and name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// What a container used, in a reading that is kept.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Used {
    pub container: String,
    pub project: Option<String>,
    pub memory: u64,
}

/// One reading that is kept, to tell later what led to a machine going down.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Moment {
    pub at: u64,
    pub memory_available: u64,
    pub top: Vec<Used>,
}

/// A limit the guard put on a container, and what it had before.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hold {
    pub container: String,
    pub project: Option<String>,
    pub limit: i64,
    pub since: u64,
    before: i64,
    before_swap: i64,
}

/// How often one container had to be held, which is how long the next hold lasts.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
struct Repeat {
    count: u32,
    last: u64,
}

/// What survives a restart of the guard: without it, a limit it set would look
/// like one somebody chose and never be lifted.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    next_seq: u64,
    pub events: Vec<Event>,
    /// By container id: a recreated container starts with its own limits.
    pub memory_holds: HashMap<String, Hold>,
    pub cpu_holds: HashMap<String, Hold>,
    repeats: HashMap<String, Repeat>,
    /// By container name, when it was restarted within the last hour.
    restarts: HashMap<String, Vec<u64>>,
    last_restart: u64,
    /// The start of the machine these readings are from.
    boot: String,
    pub trail: Vec<Moment>,
}

/// The query that was last stopped in a container.
struct Asked {
    at: u64,
    process: Option<u32>,
}

struct Sample {
    at: u64,
    memory: u64,
    cpu_total: u64,
}

/// The deciding half: what it remembers between readings.
#[derive(Default)]
pub struct Guard {
    pub state: State,
    samples: HashMap<String, Vec<Sample>>,
    critical_for: u32,
    calm_since: Option<u64>,
    cpu_calm_since: Option<u64>,
    cpu_hot_since: HashMap<String, u64>,
    told_helpless: bool,
    asked: HashMap<String, Asked>,
    /// By container id, since when it fails its check; None while it passes it.
    /// One that never passed it is not here.
    failing_since: HashMap<String, Option<u64>>,
}

/// The memory kept free for the system, the engine and Polaris: a twelfth, at
/// least 256 MB and at most 4 GB, but never more than a quarter of the machine.
pub fn reserve(total: u64) -> u64 {
    (total / 12).clamp(256 * MIB, 4 * GIB).min(total / 4)
}

/// Under this much free, the machine is seconds from not answering.
fn critical_floor(total: u64) -> u64 {
    (total / 40).max(96 * MIB).min(reserve(total) / 2)
}

fn is_critical(machine: &Machine) -> bool {
    machine.memory_available < critical_floor(machine.memory_total)
        || (machine.memory_available < reserve(machine.memory_total)
            && machine.memory_stall.is_some_and(|stall| stall >= 40.0))
}

/// Whether memory is short enough to read containers on every tick.
pub fn is_short(machine: &Machine) -> bool {
    machine.memory_available < reserve(machine.memory_total) * 2
        || machine.memory_stall.is_some_and(|stall| stall >= 10.0)
}

fn listed(names: &[String], reading: &Reading) -> bool {
    names
        .iter()
        .any(|name| *name == reading.name || Some(name) == reading.project.as_ref())
}

fn to_i64(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

impl Guard {
    pub fn new(state: State) -> Self {
        Self {
            state,
            ..Self::default()
        }
    }

    /// What to change, given the machine and its running containers now.
    pub fn decide(
        &mut self,
        policy: &Policy,
        machine: &Machine,
        readings: &[Reading],
        now: u64,
    ) -> Vec<Action> {
        if machine.memory_total == 0 {
            return Vec::new();
        }
        self.remember(readings, now);
        self.keep_moment(machine, readings, now);
        if !policy.enabled {
            self.critical_for = 0;
            self.calm_since = None;
            self.cpu_calm_since = None;
            return self.release(machine, readings, now, true, true);
        }
        let mut actions = self.baseline(machine, readings);
        actions.extend(self.stop_query(machine, readings, now));
        actions.extend(self.hold_memory(machine, readings, now));
        actions.extend(self.hold_cpu(machine, readings, now));
        let relieved = self.relieve(policy, machine, readings, now);
        if relieved.is_empty() {
            actions.extend(self.revive(policy, machine, readings, now));
        }
        actions.extend(relieved);
        actions.extend(self.let_go(machine, readings, now));
        actions
    }

    fn remember(&mut self, readings: &[Reading], now: u64) {
        let running = |id: &String| readings.iter().any(|one| one.id == *id);
        self.samples.retain(|id, _| running(id));
        self.cpu_hot_since.retain(|id, _| running(id));
        self.asked.retain(|id, _| running(id));
        self.failing_since.retain(|id, _| running(id));
        for one in readings {
            match one.healthy {
                Some(true) => {
                    self.failing_since.insert(one.id.clone(), None);
                }
                Some(false) => {
                    if let Some(since) = self.failing_since.get_mut(&one.id) {
                        since.get_or_insert(now);
                    }
                }
                None => {}
            }
        }
        // A container that is gone took its limits with it.
        self.state.memory_holds.retain(|id, _| running(id));
        self.state.cpu_holds.retain(|id, _| running(id));
        self.state
            .repeats
            .retain(|_, repeat| now.saturating_sub(repeat.last) < FORGET_HOLDS_S);
        for times in self.state.restarts.values_mut() {
            times.retain(|at| now.saturating_sub(*at) < 3600);
        }
        self.state.restarts.retain(|_, times| !times.is_empty());
        for one in readings {
            let samples = self.samples.entry(one.id.clone()).or_default();
            samples.retain(|sample| now.saturating_sub(sample.at) <= GROWTH_WINDOW_S);
            samples.push(Sample {
                at: now,
                memory: one.memory,
                cpu_total: one.cpu_total,
            });
        }
    }

    /// How much a container's memory grew over the window it was watched.
    fn growth(&self, id: &str, memory: u64) -> u64 {
        self.samples
            .get(id)
            .and_then(|samples| samples.iter().map(|sample| sample.memory).min())
            .map_or(0, |least| memory.saturating_sub(least))
    }

    /// A container's share of the machine's processor since the last reading, 0-1.
    fn cpu_share(&self, id: &str, cores: u32) -> f64 {
        let Some([.., before, after]) = self.samples.get(id).map(Vec::as_slice) else {
            return 0.0;
        };
        let seconds = after.at.saturating_sub(before.at);
        if seconds == 0 || cores == 0 {
            return 0.0;
        }
        let used = after.cpu_total.saturating_sub(before.cpu_total) as f64 / 1e9;
        used / seconds as f64 / f64::from(cores)
    }

    fn baseline(&self, machine: &Machine, readings: &[Reading]) -> Vec<Action> {
        let ceiling = machine.memory_total - reserve(machine.memory_total);
        readings
            .iter()
            .filter_map(|one| {
                let mut change = Change::default();
                // Not while it is nearly there already: setting a limit under
                // what is in use is itself what would end it.
                if one.limits.memory <= 0 && one.memory < ceiling / 10 * 9 {
                    change.memory = Some(to_i64(ceiling));
                    change.memory_swap = Some(-1);
                }
                if one.limits.pids <= 0 {
                    change.pids = Some(PIDS_CEILING);
                }
                if one.core && matches!(one.limits.cpu_shares, 0 | 1024) {
                    change.cpu_shares = Some(CORE_SHARES);
                }
                (!change.is_empty()).then(|| Action::Update {
                    id: one.id.clone(),
                    change,
                })
            })
            .collect()
    }

    fn keep_moment(&mut self, machine: &Machine, readings: &[Reading], now: u64) {
        let mut largest: Vec<&Reading> = readings.iter().collect();
        largest.sort_by_key(|one| std::cmp::Reverse(one.memory));
        self.state.trail.push(Moment {
            at: now,
            memory_available: machine.memory_available,
            top: largest
                .into_iter()
                .take(TRAIL_TOP)
                .map(|one| Used {
                    container: one.name.clone(),
                    project: one.project.clone(),
                    memory: one.memory,
                })
                .collect(),
        });
        let extra = self.state.trail.len().saturating_sub(MAX_TRAIL);
        self.state.trail.drain(..extra);
    }

    /// Told once, when the guard starts: the machine it is on started again since
    /// the last reading, and that one was of a machine running out of memory. One
    /// that was fine until the end was restarted by somebody, or lost its power.
    pub fn woke(&mut self, boot: &str, memory_total: u64) {
        let same = self.state.boot.is_empty() || boot.is_empty() || self.state.boot == boot;
        if !boot.is_empty() {
            self.state.boot = boot.to_string();
        }
        if same {
            return;
        }
        // Counted again from nothing: the limits set before are gone or real.
        let Some(last) = self.state.trail.last().cloned() else {
            return;
        };
        if last.memory_available >= reserve(memory_total) * 2 {
            return;
        }
        let top = last.top.first();
        self.push(Event {
            seq: 0,
            at: last.at,
            kind: EventKind::WentDown,
            container: top.map(|one| one.container.clone()),
            project: top.and_then(|one| one.project.clone()),
            used: top.map_or(0, |one| one.memory),
            limit: 0,
            memory_available: last.memory_available,
            memory_total,
            detail: None,
        });
    }

    /// Bytes a second a container grew by between its last two readings.
    fn pace(&self, id: &str) -> u64 {
        let Some([.., before, after]) = self.samples.get(id).map(Vec::as_slice) else {
            return 0;
        };
        after.memory.saturating_sub(before.memory) / after.at.saturating_sub(before.at).max(1)
    }

    /// A database that is about to take the memory: stop the query, not the
    /// database. Polaris's own included, which nothing else here may touch.
    fn stop_query(&mut self, machine: &Machine, readings: &[Reading], now: u64) -> Vec<Action> {
        if !is_short(machine) {
            self.asked.clear();
            return Vec::new();
        }
        let least = (machine.memory_total / 20).max(128 * MIB);
        let available = machine.memory_available;
        let short = available < reserve(machine.memory_total);
        let runaway = readings
            .iter()
            .filter(|one| one.postgres && !self.asked_lately(&one.id, now))
            .map(|one| (self.growth(&one.id, one.memory), one))
            .filter(|(growth, one)| {
                *growth >= least && (short || self.pace(&one.id).saturating_mul(15) >= available)
            })
            .max_by_key(|(growth, _)| *growth);
        let Some((_, one)) = runaway else {
            return Vec::new();
        };
        let canceled = self.asked.get(&one.id).and_then(|asked| asked.process);
        self.asked.insert(
            one.id.clone(),
            Asked {
                at: now,
                process: canceled,
            },
        );
        vec![Action::StopQuery {
            id: one.id.clone(),
            least_kb: least / 2 / 1024,
            canceled,
        }]
    }

    fn asked_lately(&self, id: &str, now: u64) -> bool {
        self.asked
            .get(id)
            .is_some_and(|asked| now.saturating_sub(asked.at) < QUERY_GRACE_S)
    }

    /// The query that was stopped, as the container answered.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub fn query_stopped(&mut self, one: &Reading, query: &Stopped, machine: &Machine, now: u64) {
        if let Some(asked) = self.asked.get_mut(&one.id) {
            asked.process = Some(query.process);
        }
        self.push(Event {
            seq: 0,
            at: now,
            kind: EventKind::QueryStopped,
            container: Some(one.name.clone()),
            project: one.project.clone(),
            used: query.memory,
            limit: 0,
            memory_available: machine.memory_available,
            memory_total: machine.memory_total,
            detail: query.whose.clone(),
        });
    }

    fn hold_memory(&mut self, machine: &Machine, readings: &[Reading], now: u64) -> Vec<Action> {
        let total = machine.memory_total;
        if machine.memory_available >= reserve(total) {
            return Vec::new();
        }
        let least = (total / 100).max(64 * MIB);
        let grower = readings
            .iter()
            .filter(|one| !one.core && !self.state.memory_holds.contains_key(&one.id))
            // Its query has just been canceled: held now, the kernel would end a
            // process of the database before it had a chance to let go.
            .filter(|one| is_critical(machine) || !self.asked_lately(&one.id, now))
            .map(|one| (self.growth(&one.id, one.memory), one))
            .filter(|(growth, _)| *growth >= least)
            .max_by_key(|(growth, _)| *growth);
        let Some((_, one)) = grower else {
            return Vec::new();
        };
        let room = (machine.memory_available / 2).max(32 * MIB);
        let limit = to_i64(one.memory.saturating_add(room));
        // It is already held tighter than this by a limit of its own.
        if one.limits.memory > 0 && one.limits.memory <= limit {
            return Vec::new();
        }
        self.state.memory_holds.insert(
            one.id.clone(),
            Hold {
                container: one.name.clone(),
                project: one.project.clone(),
                limit,
                since: now,
                before: one.limits.memory,
                before_swap: one.limits.memory_swap,
            },
        );
        self.held_again(&one.name, now);
        self.record(
            EventKind::MemoryHeld,
            Some(one),
            one.memory,
            limit.unsigned_abs(),
            machine,
            now,
        );
        vec![Action::Update {
            id: one.id.clone(),
            change: Change {
                memory: Some(limit),
                // No swap on top: a runaway in swap is what makes a machine crawl.
                memory_swap: Some(limit),
                ..Change::default()
            },
        }]
    }

    fn hold_cpu(&mut self, machine: &Machine, readings: &[Reading], now: u64) -> Vec<Action> {
        let mut actions = Vec::new();
        let saturated = machine.cpu_stall.is_some_and(|stall| stall >= 80.0);
        for one in readings {
            let share = self.cpu_share(&one.id, machine.cores);
            let free = one.limits.nano_cpus <= 0 && one.limits.cpu_quota <= 0;
            // On one core there is no "most of the machine" worth the name.
            let hot = saturated && !one.core && free && machine.cores > 1 && share >= 0.6;
            if !hot || self.state.cpu_holds.contains_key(&one.id) {
                self.cpu_hot_since.remove(&one.id);
                continue;
            }
            let since = *self.cpu_hot_since.entry(one.id.clone()).or_insert(now);
            if now.saturating_sub(since) < CPU_SUSTAINED_S {
                continue;
            }
            self.cpu_hot_since.remove(&one.id);
            let quota = i64::from(machine.cores) * 70_000;
            self.state.cpu_holds.insert(
                one.id.clone(),
                Hold {
                    container: one.name.clone(),
                    project: one.project.clone(),
                    limit: quota,
                    since: now,
                    before: one.limits.cpu_quota,
                    before_swap: 0,
                },
            );
            self.held_again(&one.name, now);
            self.record(
                EventKind::CpuHeld,
                Some(one),
                (share.min(1.0) * 100.0).round() as u64,
                70,
                machine,
                now,
            );
            actions.push(Action::Update {
                id: one.id.clone(),
                change: Change {
                    cpu_period: Some(100_000),
                    cpu_quota: Some(quota),
                    ..Change::default()
                },
            });
        }
        actions
    }

    fn relieve(
        &mut self,
        policy: &Policy,
        machine: &Machine,
        readings: &[Reading],
        now: u64,
    ) -> Vec<Action> {
        if !is_critical(machine) {
            self.critical_for = 0;
            if !is_short(machine) {
                self.told_helpless = false;
            }
            return Vec::new();
        }
        self.critical_for = self.critical_for.saturating_add(1);
        if self.critical_for < CRITICAL_TICKS
            || (self.state.last_restart > 0
                && now.saturating_sub(self.state.last_restart) < RESTART_GAP_S)
        {
            return Vec::new();
        }
        // Restarting something that holds little frees little and only adds an
        // outage to the one that is coming.
        let least = (machine.memory_total / 20).max(64 * MIB);
        let candidate = readings
            .iter()
            .filter(|one| {
                policy.restart
                    && !one.core
                    && !listed(&policy.protect, one)
                    && one.memory >= least
                    && self
                        .state
                        .restarts
                        .get(&one.name)
                        .is_none_or(|times| times.len() < RESTARTS_PER_HOUR)
            })
            .max_by_key(|one| (listed(&policy.expendable, one), one.memory));
        let Some(one) = candidate else {
            if !self.told_helpless {
                self.told_helpless = true;
                self.record(EventKind::Helpless, None, 0, 0, machine, now);
            }
            return Vec::new();
        };
        self.critical_for = 0;
        self.state.last_restart = now;
        self.state
            .restarts
            .entry(one.name.clone())
            .or_default()
            .push(now);
        self.record(EventKind::Restarted, Some(one), one.memory, 0, machine, now);
        vec![Action::Restart { id: one.id.clone() }]
    }

    /// Restart one service that runs and no longer answers, the one waiting longest.
    /// Never a database: what it may be busy with is its own recovery.
    fn revive(
        &mut self,
        policy: &Policy,
        machine: &Machine,
        readings: &[Reading],
        now: u64,
    ) -> Option<Action> {
        if !policy.restart {
            return None;
        }
        let (_, one) = readings
            .iter()
            .filter(|one| {
                !one.core
                    && !one.postgres
                    && !listed(&policy.protect, one)
                    && one
                        .project
                        .as_ref()
                        .is_some_and(|project| project.starts_with(OWN_PROJECTS))
                    && self
                        .state
                        .restarts
                        .get(&one.name)
                        .is_none_or(|times| times.len() < RESTARTS_PER_HOUR)
            })
            .filter_map(|one| {
                let since = (*self.failing_since.get(&one.id)?)?;
                (now.saturating_sub(since) >= HUNG_S).then_some((since, one))
            })
            .min_by_key(|(since, _)| *since)?;
        // It has to pass its check again before it can be restarted again.
        self.failing_since.remove(&one.id);
        self.state
            .restarts
            .entry(one.name.clone())
            .or_default()
            .push(now);
        self.push(Event {
            seq: 0,
            at: now,
            kind: EventKind::Restarted,
            container: Some(one.name.clone()),
            project: one.project.clone(),
            used: one.memory,
            limit: 0,
            memory_available: machine.memory_available,
            memory_total: machine.memory_total,
            detail: Some(NOT_ANSWERING.to_string()),
        });
        Some(Action::Restart { id: one.id.clone() })
    }

    /// Let go of what was held once the machine has been calm for long enough.
    fn let_go(&mut self, machine: &Machine, readings: &[Reading], now: u64) -> Vec<Action> {
        if is_short(machine) {
            self.calm_since = None;
        } else {
            self.calm_since.get_or_insert(now);
        }
        if machine.cpu_stall.is_some_and(|stall| stall >= 40.0) {
            self.cpu_calm_since = None;
        } else {
            self.cpu_calm_since.get_or_insert(now);
        }
        let memory = self.calm_since.is_some();
        let cpu = self.cpu_calm_since.is_some();
        self.release(machine, readings, now, memory, cpu)
    }

    fn release(
        &mut self,
        machine: &Machine,
        readings: &[Reading],
        now: u64,
        memory: bool,
        cpu: bool,
    ) -> Vec<Action> {
        // Turned off, there is no calm to wait for: `let_go` never ran.
        let waited = |since: Option<u64>, name: &str, state: &State| {
            since.is_none_or(|since| {
                let count = state.repeats.get(name).map_or(1, |repeat| repeat.count);
                let wait = CALM_S
                    .saturating_mul(1 << count.saturating_sub(1).min(6))
                    .min(MAX_CALM_S);
                now.saturating_sub(since) >= wait
            })
        };
        let mut actions = Vec::new();
        for one in readings {
            let mut change = Change::default();
            if memory && waited(self.calm_since, &one.name, &self.state) {
                if let Some(hold) = self.state.memory_holds.remove(&one.id) {
                    // The engine takes 0 as "leave it", so no limit comes back
                    // as the ceiling every container has.
                    let ceiling = to_i64(machine.memory_total - reserve(machine.memory_total));
                    let had_one = hold.before > 0;
                    change.memory = Some(if had_one { hold.before } else { ceiling });
                    change.memory_swap = Some(if had_one && hold.before_swap != 0 {
                        hold.before_swap
                    } else {
                        -1
                    });
                }
            }
            if cpu
                && waited(self.cpu_calm_since, &one.name, &self.state)
                && self.state.cpu_holds.remove(&one.id).is_some()
            {
                change.cpu_period = Some(100_000);
                // Every core, which is no limit; -1 is not taken by every engine.
                change.cpu_quota = Some(i64::from(machine.cores.max(1)) * 100_000);
            }
            if change.is_empty() {
                continue;
            }
            self.record(EventKind::Released, Some(one), one.memory, 0, machine, now);
            actions.push(Action::Update {
                id: one.id.clone(),
                change,
            });
        }
        actions
    }

    /// The engine refused a change to a container, so what was noted about it is
    /// not true: put back what was known before, and take back what was told.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub fn undo(&mut self, before: &State, id: &str, name: Option<&str>) {
        for (now, then) in [
            (&mut self.state.memory_holds, &before.memory_holds),
            (&mut self.state.cpu_holds, &before.cpu_holds),
        ] {
            match then.get(id) {
                Some(hold) => now.insert(id.to_string(), hold.clone()),
                None => now.remove(id),
            };
        }
        let told = before.next_seq;
        self.state
            .events
            .retain(|event| event.seq <= told || event.container.as_deref() != name);
    }

    fn held_again(&mut self, name: &str, now: u64) {
        let repeat = self.state.repeats.entry(name.to_string()).or_default();
        repeat.count = repeat.count.saturating_add(1);
        repeat.last = now;
    }

    fn record(
        &mut self,
        kind: EventKind,
        one: Option<&Reading>,
        used: u64,
        limit: u64,
        machine: &Machine,
        now: u64,
    ) {
        self.push(Event {
            seq: 0,
            at: now,
            kind,
            container: one.map(|one| one.name.clone()),
            project: one.and_then(|one| one.project.clone()),
            used,
            limit,
            memory_available: machine.memory_available,
            memory_total: machine.memory_total,
            detail: None,
        });
    }

    fn push(&mut self, event: Event) {
        self.state.next_seq += 1;
        self.state.events.push(Event {
            seq: self.state.next_seq,
            ..event
        });
        let extra = self.state.events.len().saturating_sub(MAX_EVENTS);
        self.state.events.drain(..extra);
    }
}

// --- Reading ---------------------------------------------------------------

/// `/proc/meminfo` and the two pressure files as a reading of the machine.
pub fn parse_machine(
    meminfo: &str,
    memory_pressure: &str,
    cpu_pressure: &str,
    cores: u32,
) -> Option<Machine> {
    let field = |name: &str| {
        meminfo.lines().find_map(|line| {
            let kb = line.strip_prefix(name)?.strip_prefix(':')?;
            kb.split_whitespace().next()?.parse::<u64>().ok()
        })
    };
    Some(Machine {
        memory_total: field("MemTotal")? * 1024,
        memory_available: field("MemAvailable")? * 1024,
        memory_stall: pressure(memory_pressure, "full", "avg10"),
        cpu_stall: pressure(cpu_pressure, "some", "avg60"),
        cores,
    })
}

/// One figure of a `/proc/pressure` file.
fn pressure(text: &str, line: &str, figure: &str) -> Option<f64> {
    text.lines()
        .find_map(|one| one.strip_prefix(line)?.strip_prefix(' '))?
        .split_whitespace()
        .find_map(|pair| pair.strip_prefix(figure)?.strip_prefix('='))?
        .parse()
        .ok()
}

/// Memory a container cannot give back, and its processor time, from one stats
/// answer of the engine. None while it has none (a container just stopping).
pub fn parse_stats(stats: &serde_json::Value) -> Option<(u64, u64)> {
    let memory = &stats["memory_stats"];
    let usage = memory["usage"].as_u64()?;
    let cache = memory["stats"]["inactive_file"]
        .as_u64()
        .or_else(|| memory["stats"]["total_inactive_file"].as_u64())
        .unwrap_or(0);
    let cpu = stats["cpu_stats"]["cpu_usage"]["total_usage"]
        .as_u64()
        .unwrap_or(0);
    Some((usage.saturating_sub(cache), cpu))
}

pub fn parse_limits(inspect: &serde_json::Value) -> Limits {
    let host = &inspect["HostConfig"];
    let number = |key: &str| host[key].as_i64().unwrap_or(0);
    Limits {
        memory: number("Memory"),
        memory_swap: number("MemorySwap"),
        nano_cpus: number("NanoCpus"),
        cpu_quota: number("CpuQuota"),
        cpu_shares: number("CpuShares"),
        pids: number("PidsLimit"),
    }
}

/// A container as the engine lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub id: String,
    pub name: String,
    pub project: Option<String>,
    pub core: bool,
    pub postgres: bool,
    pub healthy: Option<bool>,
}

/// The project label compose gives every container it starts.
const PROJECT_LABEL: &str = "com.docker.compose.project";
const SERVICE_LABEL: &str = "com.docker.compose.service";
/// What Polaris runs on a server that is not its own, outside any project.
const SERVER_PARTS: &[&str] = &["polaris-traefik", "polaris-edge-guard", CONTAINER];
/// The container this runs in on a server that is not Polaris's own.
pub const CONTAINER: &str = "polaris-guard";

/// The engines Polaris runs, by what their images are called.
const DATABASES: &[&str] = &["mysql", "mariadb", "mongo", "redis", "valkey"];

/// What the engine says of a container's health check, in its one line about it. Not
/// asked of a database, whichever member of one it is: see `Guard::revive`.
fn health(row: &serde_json::Value) -> Option<bool> {
    let image = row["Image"].as_str().unwrap_or_default();
    if is_postgres(row) || DATABASES.iter().any(|name| image.contains(name)) {
        return None;
    }
    let status = row["Status"].as_str()?;
    if status.ends_with("(healthy)") {
        return Some(true);
    }
    status.ends_with("(unhealthy)").then_some(false)
}

/// Whether PostgreSQL runs in a container, by its image or its command. A wrong
/// yes costs nothing: no process in there is one of its connections.
fn is_postgres(row: &serde_json::Value) -> bool {
    ["Image", "Command"].iter().any(|key| {
        row[key].as_str().is_some_and(|text| {
            ["postgres", "postgis", "pgvector", "timescale"]
                .iter()
                .any(|name| text.contains(name))
        })
    })
}

/// Run inside a PostgreSQL container: find the connection holding the most memory
/// of its own and cancel its query, the way `pg_cancel_backend` does. Asked again
/// for the same one, end the connection. Signals rather than SQL, because a server
/// out of memory may not take a new connection, and nothing here has a password.
/// Never one of the database's own processes, and never SIGKILL, which would take
/// every connection down.
///
/// `$1` the least memory worth stopping in kB, `$2` the process canceled last,
/// `$3` where processes are listed (for the test).
#[cfg_attr(not(unix), allow(dead_code))]
const STOP_QUERY: &str = r#"
root=${3:-/proc}; best=0; pid=; title=
for dir in "$root"/[0-9]*; do
    text=$(tr '\000' ' ' 2>/dev/null <"$dir/cmdline") || continue
    case $text in "postgres: "*) ;; *) continue ;; esac
    case $text in *checkpointer*|*"background w"*|*walwriter*|*autovacuum*|*walsender*|*walreceiver*|*archiver*|*startup*|*"logical replication"*|*"io worker"*) continue ;; esac
    kb=$(sed -n 's/^RssAnon:[^0-9]*\([0-9]*\).*/\1/p' "$dir/status" 2>/dev/null)
    if [ "${kb:-0}" -gt "$best" ]; then best=$kb; pid=${dir##*/}; title=$text; fi
done
[ "$best" -ge "$1" ] || exit 0
case $title in *"parallel worker for PID "*)
    pid=${title##*for PID }; pid=${pid%% *}
    title=$(tr '\000' ' ' 2>/dev/null <"$root/$pid/cmdline") || exit 0 ;;
esac
signal=INT; [ "$pid" = "$2" ] && signal=TERM
kill -$signal "$pid" && echo "$pid $best $title"
"#;

/// A query that was stopped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stopped {
    pub process: u32,
    pub memory: u64,
    pub whose: Option<String>,
}

/// What `STOP_QUERY` printed. The title is PostgreSQL's own,
/// `postgres: <cluster:> user database host(port) command`: the user and the
/// database are kept, where it came from is not.
#[cfg_attr(not(unix), allow(dead_code))]
pub fn parse_stopped(said: &str) -> Option<Stopped> {
    said.lines().find_map(|line| {
        let mut words = line.split_whitespace();
        let process = words.next()?.parse().ok()?;
        let memory = words.next()?.parse::<u64>().ok()?.checked_mul(1024)?;
        if words.next()? != "postgres:" {
            return None;
        }
        let title: Vec<&str> = words.collect();
        let from = title
            .iter()
            .position(|word| word.ends_with(')') || *word == "[local]");
        let whose = from
            .filter(|at| *at >= 2)
            .map(|at| title[at - 2..at].join(" "))
            .map(|text| text.chars().take(120).collect());
        Some(Stopped {
            process,
            memory,
            whose,
        })
    })
}

/// Every running container, with Polaris's own marked. Those are the ones in
/// the project the host daemon itself belongs to, whatever it was named.
pub fn parse_list(list: &serde_json::Value) -> Vec<Listed> {
    let rows = list.as_array().map(Vec::as_slice).unwrap_or_default();
    let label = |row: &serde_json::Value| {
        row["Labels"][PROJECT_LABEL]
            .as_str()
            .map(ToString::to_string)
    };
    let own = rows
        .iter()
        .find(|row| {
            // By its service too: the engine lists a bare image id once an update
            // has pulled a newer one under the same name.
            row["Labels"][SERVICE_LABEL].as_str() == Some("hostd")
                || row["Image"]
                    .as_str()
                    .is_some_and(|image| image.contains("/polaris-hostd"))
        })
        .and_then(label);
    rows.iter()
        .filter_map(|row| {
            let name = row["Names"][0]
                .as_str()?
                .trim_start_matches('/')
                .to_string();
            let project = label(row);
            let core =
                (project.is_some() && project == own) || SERVER_PARTS.contains(&name.as_str());
            Some(Listed {
                id: row["Id"].as_str()?.to_string(),
                name,
                project,
                core,
                postgres: is_postgres(row),
                healthy: health(row),
            })
        })
        .collect()
}

// --- Files -----------------------------------------------------------------

/// What the dashboard reads.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Unix seconds of the last reading; an old one means the guard stopped.
    pub at: u64,
    pub policy: Policy,
    pub machine: Machine,
    pub reserve: u64,
    pub state: State,
}

pub fn status_file(dir: &Path) -> PathBuf {
    dir.join("status.json")
}

fn policy_file(dir: &Path) -> PathBuf {
    dir.join("policy.json")
}

/// The policy kept here, or the default when there is none or it is damaged:
/// a broken file must not be what leaves a machine unprotected.
pub fn read_policy(dir: &Path) -> Policy {
    fs::read(policy_file(dir))
        .ok()
        .and_then(|raw| parse_policy(&raw).ok())
        .unwrap_or_default()
}

pub fn write_policy(dir: &Path, policy: &Policy) -> io::Result<()> {
    write_whole(&policy_file(dir), &serde_json::to_vec(policy)?)
}

pub fn read_status(dir: &Path) -> Option<serde_json::Value> {
    serde_json::from_slice(&fs::read(status_file(dir)).ok()?).ok()
}

/// Written beside the target and renamed over it, so a reader never finds half
/// a file and a full disk never empties the old one.
pub(crate) fn write_whole(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let part = path.with_extension("part");
    let mut file = fs::File::create(&part)?;
    file.write_all(bytes)?;
    // On the disk, not only in memory: it is read after a machine went down.
    file.sync_all()?;
    drop(file);
    fs::rename(&part, path)
}

// --- The loop --------------------------------------------------------------

#[cfg(unix)]
pub use run::run;

#[cfg(not(unix))]
pub fn run(_dir: &Path, _socket: &Path) {
    eprintln!("polaris-hostd: the guard only runs on Linux");
}

#[cfg(unix)]
mod run {
    use super::*;
    use crate::docker::socket_request;
    use std::sync::mpsc::{channel, sync_channel, Receiver, Sender};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn now() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_secs())
    }

    fn get(socket: &Path, path: &str) -> Option<serde_json::Value> {
        let (status, body) = socket_request(socket, "GET", path, None).ok()?;
        (status == 200).then(|| serde_json::from_slice(&body).ok())?
    }

    fn read_machine() -> Option<Machine> {
        let read = |path: &str| fs::read_to_string(path).unwrap_or_default();
        let cores = std::thread::available_parallelism().map_or(1, |n| n.get() as u32);
        parse_machine(
            &read("/proc/meminfo"),
            &read("/proc/pressure/memory"),
            &read("/proc/pressure/cpu"),
            cores,
        )
    }

    /// Every running container. None when the engine did not answer, which is
    /// not the same as nothing running.
    fn read_containers(socket: &Path) -> Option<Vec<Reading>> {
        let listed = parse_list(&get(socket, "/containers/json")?);
        Some(
            listed
                .into_iter()
                .filter_map(|one| {
                    let stats = get(
                        socket,
                        &format!("/containers/{}/stats?stream=false&one-shot=true", one.id),
                    )?;
                    let (memory, cpu_total) = parse_stats(&stats)?;
                    let limits =
                        parse_limits(&get(socket, &format!("/containers/{}/json", one.id))?);
                    Some(Reading {
                        id: one.id,
                        name: one.name,
                        project: one.project,
                        core: one.core,
                        postgres: one.postgres,
                        healthy: one.healthy,
                        memory,
                        cpu_total,
                        limits,
                    })
                })
                .collect(),
        )
    }

    fn apply(socket: &Path, action: &Action) -> Result<(), String> {
        let (path, body) = match action {
            Action::Update { id, change } => (
                format!("/containers/{id}/update"),
                Some(serde_json::to_string(change).map_err(|e| e.to_string())?),
            ),
            // Long enough to save what it holds, short enough to matter.
            Action::Restart { id } => (format!("/containers/{id}/restart?t=15"), None),
            // Answered later, on a thread of its own.
            Action::StopQuery { .. } => return Ok(()),
        };
        let (status, body) =
            socket_request(socket, "POST", &path, body.as_deref()).map_err(|e| e.to_string())?;
        if (200..300).contains(&status) {
            return Ok(());
        }
        Err(format!(
            "{status}: {}",
            String::from_utf8_lossy(&body)
                .chars()
                .take(200)
                .collect::<String>()
        ))
    }

    /// Run `STOP_QUERY` in a container. As the container's own user first, then
    /// as the database's, for a container whose root may not signal others.
    fn stop_query(
        socket: &Path,
        id: &str,
        least_kb: u64,
        canceled: Option<u32>,
    ) -> Option<Stopped> {
        ["", "postgres"].iter().find_map(|user| {
            let create = serde_json::json!({
                "AttachStdout": true,
                "Tty": true,
                "User": user,
                "Cmd": [
                    "sh", "-c", STOP_QUERY, "stop-query",
                    least_kb.to_string(),
                    canceled.map_or_else(String::new, |pid| pid.to_string()),
                ],
            })
            .to_string();
            let path = format!("/containers/{id}/exec");
            let (status, body) = socket_request(socket, "POST", &path, Some(&create)).ok()?;
            if status != 201 {
                return None;
            }
            let made: serde_json::Value = serde_json::from_slice(&body).ok()?;
            let path = format!("/exec/{}/start", made["Id"].as_str()?);
            let start = r#"{"Detach":false,"Tty":true}"#;
            let (_, said) = socket_request(socket, "POST", &path, Some(start)).ok()?;
            parse_stopped(&String::from_utf8_lossy(&said))
        })
    }

    /// Keeps the status on disk without the loop waiting for the disk, which on a
    /// machine short of memory is the slowest thing there is. Only the newest
    /// matters, so one that finds the last still being written is dropped.
    fn keeper(dir: &Path) -> impl Fn(Vec<u8>) {
        let file = status_file(dir);
        let (tx, rx) = sync_channel::<Vec<u8>>(1);
        std::thread::spawn(move || {
            let mut failing = false;
            for bytes in rx {
                let written = write_whole(&file, &bytes);
                if let (Err(error), false) = (&written, failing) {
                    eprintln!("polaris-hostd: the guard could not keep its state: {error}");
                }
                failing = written.is_err();
            }
        });
        move |bytes| {
            let _ = tx.try_send(bytes);
        }
    }

    type Answer = (Reading, Stopped);

    /// Watch this machine until the process ends.
    pub fn run(dir: &Path, socket: &Path) {
        // The last thing the kernel should end when memory runs out.
        let _ = fs::write("/proc/self/oom_score_adj", "-900");
        let kept = fs::read(status_file(dir))
            .ok()
            .and_then(|raw| serde_json::from_slice::<Status>(&raw).ok())
            .map(|status| status.state)
            .unwrap_or_default();
        let mut guard = Guard::new(kept);
        let boot = fs::read_to_string("/proc/sys/kernel/random/boot_id").unwrap_or_default();
        let total = read_machine().map_or(0, |machine| machine.memory_total);
        guard.woke(boot.trim(), total);
        let keep = keeper(dir);
        let (tx, rx) = channel::<Answer>();
        // Changes the engine refused, not asked again for the same container.
        let mut refused: HashMap<String, Change> = HashMap::new();
        let mut tick: u64 = 0;
        loop {
            if let Some(machine) = read_machine() {
                if tick % CALM_EVERY == 0 || is_short(&machine) {
                    turn(dir, socket, &mut guard, &mut refused, &machine, &tx, &rx);
                    let status = Status {
                        at: now(),
                        policy: read_policy(dir),
                        machine,
                        reserve: reserve(machine.memory_total),
                        state: guard.state.clone(),
                    };
                    if let Ok(bytes) = serde_json::to_vec(&status) {
                        keep(bytes);
                    }
                }
            }
            tick = tick.wrapping_add(1);
            std::thread::sleep(TICK);
        }
    }

    fn turn(
        dir: &Path,
        socket: &Path,
        guard: &mut Guard,
        refused: &mut HashMap<String, Change>,
        machine: &Machine,
        tx: &Sender<Answer>,
        rx: &Receiver<Answer>,
    ) {
        for (one, query) in rx.try_iter() {
            guard.query_stopped(&one, &query, machine, now());
        }
        let policy = read_policy(dir);
        let before = guard.state.clone();
        if let Some(readings) = read_containers(socket) {
            refused.retain(|id, _| readings.iter().any(|one| one.id == *id));
            for action in guard.decide(&policy, machine, &readings, now()) {
                let (Action::Update { id, .. }
                | Action::Restart { id }
                | Action::StopQuery { id, .. }) = &action;
                let name = readings
                    .iter()
                    .find(|one| one.id == *id)
                    .map(|one| one.name.as_str());
                if let Action::StopQuery {
                    least_kb, canceled, ..
                } = action
                {
                    if let Some(one) = readings.iter().find(|one| one.id == *id).cloned() {
                        let (socket, tx) = (socket.to_path_buf(), tx.clone());
                        std::thread::spawn(move || {
                            if let Some(query) = stop_query(&socket, &one.id, least_kb, canceled) {
                                let _ = tx.send((one, query));
                            }
                        });
                    }
                    continue;
                }
                if let Action::Update { id, change } = &action {
                    if refused.get(id) == Some(change) {
                        guard.undo(&before, id, name);
                        continue;
                    }
                }
                if let Err(reason) = apply(socket, &action) {
                    eprintln!("polaris-hostd: the guard could not change a container: {reason}");
                    if let Action::Update { id, change } = &action {
                        guard.undo(&before, id, name);
                        refused.insert(id.clone(), *change);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The dashboard reads the same file in `overload-guard/report.test.ts`, so a
    /// field renamed on one side alone fails a test.
    #[test]
    fn the_status_the_dashboard_reads_keeps_its_shape() {
        let example: serde_json::Value =
            serde_json::from_str(include_str!("guard-status.example.json")).unwrap();
        let status: Status = serde_json::from_value(example.clone()).unwrap();
        assert_eq!(serde_json::to_value(&status).unwrap(), example);
    }

    const TOTAL: u64 = 16 * GIB;

    fn machine(available: u64) -> Machine {
        Machine {
            memory_total: TOTAL,
            memory_available: available,
            memory_stall: Some(0.0),
            cpu_stall: Some(0.0),
            cores: 4,
        }
    }

    /// A container that already has the ceiling, so only what is under test shows.
    fn reading(id: &str, memory: u64) -> Reading {
        Reading {
            id: id.into(),
            name: format!("{id}-web-1"),
            project: Some(id.into()),
            core: false,
            postgres: false,
            healthy: None,
            memory,
            cpu_total: 0,
            limits: Limits {
                memory: to_i64(TOTAL - reserve(TOTAL)),
                memory_swap: -1,
                pids: PIDS_CEILING,
                ..Limits::default()
            },
        }
    }

    fn database(memory: u64) -> Reading {
        Reading {
            postgres: true,
            ..reading("db", memory)
        }
    }

    fn stops(actions: &[Action]) -> Vec<Option<u32>> {
        actions
            .iter()
            .filter_map(|action| match action {
                Action::StopQuery { canceled, .. } => Some(*canceled),
                _ => None,
            })
            .collect()
    }

    /// A real one: a query joining a table with itself 201 times took an 8 GB
    /// server down in 30 seconds, with nothing left to say why.
    #[test]
    fn a_runaway_query_is_stopped_while_the_machine_still_answers() {
        let total = 8 * GIB;
        let mut guard = Guard::default();
        let mut stopped_with = None;
        let mut at = 0;
        // Read every 20 s while calm and every 2 s once short, as the loop does.
        while at <= 40 {
            let used = GIB + at * 270 * MIB;
            let machine = Machine {
                memory_total: total,
                memory_available: total.saturating_sub(used + 512 * MIB),
                ..machine(0)
            };
            if at % 20 == 0 || is_short(&machine) {
                let actions =
                    guard.decide(&Policy::default(), &machine, &[database(used)], 100 + at);
                if !stops(&actions).is_empty() {
                    stopped_with = Some(machine.memory_available);
                    break;
                }
            }
            at += 2;
        }
        assert!(stopped_with.is_some_and(|left| left > 512 * MIB));
    }

    #[test]
    fn a_query_that_ignores_being_canceled_loses_its_connection() {
        let mut guard = Guard::default();
        let policy = Policy::default();
        let low = machine(GIB);
        guard.decide(&policy, &machine(8 * GIB), &[database(GIB)], 100);
        assert_eq!(
            stops(&guard.decide(&policy, &low, &[database(6 * GIB)], 110)),
            [None]
        );
        let query = parse_stopped("41 5242880 postgres: app orders 10.0.0.3(5000) SELECT\r\n");
        guard.query_stopped(&database(6 * GIB), &query.unwrap(), &low, 111);
        let event = guard.state.events.last().unwrap();
        assert_eq!((event.kind, event.used), (EventKind::QueryStopped, 5 * GIB));
        assert_eq!(event.detail.as_deref(), Some("app orders"));
        // Given a moment first, and not held meanwhile.
        let soon = guard.decide(&policy, &low, &[database(6 * GIB)], 112);
        assert!(soon.is_empty());
        assert_eq!(
            stops(&guard.decide(&policy, &low, &[database(6 * GIB)], 115)),
            [Some(41)]
        );
    }

    #[test]
    fn a_database_that_is_only_large_is_left_alone() {
        let mut guard = Guard::default();
        for at in [100, 110, 120] {
            let actions =
                guard.decide(&Policy::default(), &machine(GIB), &[database(10 * GIB)], at);
            assert!(stops(&actions).is_empty());
        }
    }

    #[test]
    fn polaris_own_database_has_its_query_stopped_but_is_never_held() {
        let mut guard = Guard::default();
        let own = |memory| Reading {
            core: true,
            ..database(memory)
        };
        guard.decide(&Policy::default(), &machine(8 * GIB), &[own(GIB)], 100);
        let actions = guard.decide(&Policy::default(), &machine(GIB), &[own(6 * GIB)], 110);
        assert_eq!(stops(&actions), [None]);
        assert!(guard.state.memory_holds.is_empty());
    }

    #[test]
    fn what_a_container_says_about_a_query_is_read_strictly() {
        let whose = |said: &str| parse_stopped(said).and_then(|one| one.whose);
        assert_eq!(
            whose("7 900 postgres: main: app shop [local] SELECT").as_deref(),
            Some("app shop")
        );
        assert_eq!(whose("7 900 postgres: something else"), None);
        assert_eq!(parse_stopped("sh: kill: not permitted"), None);
        assert_eq!(parse_stopped(""), None);
    }

    #[test]
    fn a_machine_that_ran_out_of_memory_says_so_once_it_is_back() {
        let mut guard = Guard::default();
        guard.woke("one", TOTAL);
        guard.decide(
            &Policy::default(),
            &machine(GIB),
            &[database(12 * GIB)],
            100,
        );
        // The guard restarting on its own is not the machine going down.
        guard.woke("one", TOTAL);
        assert!(!kinds(&guard).contains(&EventKind::WentDown));
        guard.woke("two", TOTAL);
        let event = guard.state.events.last().unwrap();
        assert_eq!((event.kind, event.at), (EventKind::WentDown, 100));
        assert_eq!(event.container.as_deref(), Some("db-web-1"));
        assert_eq!(event.used, 12 * GIB);
    }

    #[test]
    fn a_restart_of_a_machine_with_memory_to_spare_is_not_news() {
        let mut guard = Guard::default();
        guard.woke("one", TOTAL);
        guard.decide(&Policy::default(), &machine(8 * GIB), &[database(GIB)], 100);
        guard.woke("two", TOTAL);
        assert!(guard.state.events.is_empty());
    }

    #[test]
    fn the_readings_kept_are_bounded() {
        let mut guard = Guard::default();
        for at in 0..500 {
            guard.decide(&Policy::default(), &machine(8 * GIB), &[], at);
        }
        assert_eq!(guard.state.trail.len(), MAX_TRAIL);
        assert_eq!(guard.state.trail.last().unwrap().at, 499);
    }

    /// The script itself, against a made-up process list, with the signal noted
    /// instead of sent.
    #[cfg(unix)]
    #[test]
    fn the_connection_holding_the_most_memory_is_the_one_stopped() {
        let root =
            std::env::temp_dir().join(format!("polaris-guard-processes-{}", std::process::id()));
        let process = |pid: u32, title: &str, kb: u64| {
            let dir = root.join(pid.to_string());
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("cmdline"), format!("{title}\0")).unwrap();
            fs::write(dir.join("status"), format!("RssAnon:\t{kb:>8} kB\n")).unwrap();
        };
        process(1, "postgres -c shared_buffers=1GB", 900_000);
        process(20, "postgres: checkpointer ", 900_000);
        process(41, "postgres: app orders 10.0.0.3(5000) SELECT", 700_000);
        process(42, "postgres: parallel worker for PID 41 ", 800_000);
        process(43, "postgres: app orders 10.0.0.3(5001) idle", 9_000);
        let run = |least: &str, canceled: &str| {
            let noted = format!("kill() {{ echo \"signal $1 $2\"; }}\n{STOP_QUERY}");
            let args = ["-c", &noted, "x", least, canceled, root.to_str().unwrap()];
            let output = std::process::Command::new("sh")
                .args(args)
                .output()
                .unwrap();
            String::from_utf8(output.stdout).unwrap()
        };
        let first = run("65536", "");
        assert!(first.starts_with("signal -INT 41\n"), "{first}");
        let query = parse_stopped(&first).unwrap();
        assert_eq!(
            (query.process, query.whose.as_deref()),
            (41, Some("app orders"))
        );
        assert!(run("65536", "41").starts_with("signal -TERM 41\n"));
        assert_eq!(run("1000000", ""), "");
        fs::remove_dir_all(&root).unwrap();
    }

    fn kinds(guard: &Guard) -> Vec<EventKind> {
        guard.state.events.iter().map(|event| event.kind).collect()
    }

    #[test]
    fn the_reserve_fits_small_and_large_machines() {
        assert_eq!(reserve(512 * MIB), 128 * MIB);
        assert_eq!(reserve(2 * GIB), 256 * MIB);
        assert_eq!(reserve(512 * GIB), 4 * GIB);
        for total in [512 * MIB, GIB, 4 * GIB, 64 * GIB] {
            assert!(critical_floor(total) < reserve(total));
        }
    }

    #[test]
    fn every_container_without_a_limit_gets_the_ceiling() {
        let mut one = reading("a", GIB);
        one.limits = Limits::default();
        let actions = Guard::default().decide(&Policy::default(), &machine(8 * GIB), &[one], 100);
        assert_eq!(
            actions,
            vec![Action::Update {
                id: "a".into(),
                change: Change {
                    memory: Some(to_i64(TOTAL - reserve(TOTAL))),
                    memory_swap: Some(-1),
                    pids: Some(PIDS_CEILING),
                    ..Change::default()
                }
            }]
        );
    }

    #[test]
    fn a_limit_somebody_chose_is_left_alone() {
        let mut one = reading("a", GIB);
        one.limits.memory = to_i64(2 * GIB);
        one.limits.pids = 100;
        let mut guard = Guard::default();
        assert!(guard
            .decide(&Policy::default(), &machine(8 * GIB), &[one], 100)
            .is_empty());
    }

    #[test]
    fn a_container_near_the_ceiling_is_not_given_one_under_its_feet() {
        let mut one = reading("a", TOTAL - reserve(TOTAL));
        one.limits.memory = 0;
        let mut guard = Guard::default();
        assert!(guard
            .decide(&Policy::default(), &machine(8 * GIB), &[one], 100)
            .is_empty());
    }

    #[test]
    fn polaris_itself_gets_more_processor_weight_and_is_never_held() {
        let mut one = reading("polaris", 2 * GIB);
        one.core = true;
        let mut guard = Guard::default();
        let first = guard.decide(&Policy::default(), &machine(8 * GIB), &[one.clone()], 100);
        assert_eq!(
            first,
            vec![Action::Update {
                id: "polaris".into(),
                change: Change {
                    cpu_shares: Some(CORE_SHARES),
                    ..Change::default()
                }
            }]
        );
        one.limits.cpu_shares = CORE_SHARES;
        one.memory = 14 * GIB;
        for now in [102, 104, 106, 108] {
            let actions =
                guard.decide(&Policy::default(), &machine(100 * MIB), &[one.clone()], now);
            assert!(actions.is_empty());
        }
        assert_eq!(kinds(&guard), vec![EventKind::Helpless]);
    }

    #[test]
    fn short_of_memory_the_one_growing_is_held_and_not_the_biggest() {
        let mut guard = Guard::default();
        let policy = Policy::default();
        let big = reading("database", 9 * GIB);
        guard.decide(
            &policy,
            &machine(4 * GIB),
            &[big.clone(), reading("leak", GIB)],
            100,
        );
        let leak = 4 * GIB;
        let actions = guard.decide(&policy, &machine(GIB), &[big, reading("leak", leak)], 120);
        let limit = to_i64(leak + GIB / 2);
        assert_eq!(
            actions,
            vec![Action::Update {
                id: "leak".into(),
                change: Change {
                    memory: Some(limit),
                    memory_swap: Some(limit),
                    ..Change::default()
                }
            }]
        );
        assert_eq!(kinds(&guard), vec![EventKind::MemoryHeld]);
    }

    #[test]
    fn a_machine_that_is_full_but_steady_is_left_alone() {
        let mut guard = Guard::default();
        for now in [100, 102, 104, 106, 108] {
            let actions = guard.decide(
                &Policy::default(),
                &machine(GIB),
                &[reading("database", 14 * GIB)],
                now,
            );
            assert!(actions.is_empty());
        }
    }

    #[test]
    fn what_was_held_is_let_go_after_a_calm_stretch_with_its_own_limits() {
        let mut guard = Guard::default();
        let policy = Policy::default();
        let mut leak = reading("leak", GIB);
        leak.limits.memory = to_i64(12 * GIB);
        leak.limits.memory_swap = to_i64(13 * GIB);
        guard.decide(&policy, &machine(4 * GIB), &[leak.clone()], 100);
        leak.memory = 4 * GIB;
        guard.decide(&policy, &machine(GIB), &[leak.clone()], 120);
        assert_eq!(guard.state.memory_holds.len(), 1);
        // The state survives a restart of the guard.
        let kept = serde_json::to_string(&guard.state).unwrap();
        let mut guard = Guard::new(serde_json::from_str(&kept).unwrap());

        leak.memory = GIB;
        assert!(guard
            .decide(&policy, &machine(8 * GIB), &[leak.clone()], 200)
            .is_empty());
        assert!(guard
            .decide(&policy, &machine(8 * GIB), &[leak.clone()], 400)
            .is_empty());
        let actions = guard.decide(&policy, &machine(8 * GIB), &[leak], 500);
        assert_eq!(
            actions,
            vec![Action::Update {
                id: "leak".into(),
                change: Change {
                    memory: Some(to_i64(12 * GIB)),
                    memory_swap: Some(to_i64(13 * GIB)),
                    ..Change::default()
                }
            }]
        );
        assert!(guard.state.memory_holds.is_empty());
    }

    #[test]
    fn about_to_stop_answering_the_biggest_unprotected_one_is_restarted() {
        let mut guard = Guard::default();
        let policy = Policy {
            protect: vec!["database".into()],
            ..Policy::default()
        };
        let all = [
            reading("database", 9 * GIB),
            reading("web", 5 * GIB),
            reading("small", 100 * MIB),
        ];
        assert!(guard
            .decide(&policy, &machine(100 * MIB), &all, 100)
            .is_empty());
        assert!(guard
            .decide(&policy, &machine(100 * MIB), &all, 102)
            .is_empty());
        assert_eq!(
            guard.decide(&policy, &machine(100 * MIB), &all, 104),
            vec![Action::Restart { id: "web".into() }]
        );
        // Given a minute to help before anything else is touched.
        for now in [106, 108, 110, 112] {
            assert!(guard
                .decide(&policy, &machine(100 * MIB), &all, now)
                .is_empty());
        }
    }

    #[test]
    fn an_expendable_one_goes_first_and_no_restart_means_none() {
        let all = [reading("web", 9 * GIB), reading("batch", 2 * GIB)];
        let mut policy = Policy {
            expendable: vec!["batch".into()],
            ..Policy::default()
        };
        let mut guard = Guard::default();
        let mut last = Vec::new();
        for now in [100, 102, 104] {
            last = guard.decide(&policy, &machine(100 * MIB), &all, now);
        }
        assert_eq!(last, vec![Action::Restart { id: "batch".into() }]);

        policy.restart = false;
        let mut guard = Guard::default();
        for now in [100, 102, 104, 106] {
            assert!(guard
                .decide(&policy, &machine(100 * MIB), &all, now)
                .is_empty());
        }
        assert_eq!(kinds(&guard), vec![EventKind::Helpless]);
    }

    #[test]
    fn one_container_is_restarted_three_times_an_hour_at_most() {
        let mut guard = Guard::default();
        let all = [reading("web", 9 * GIB)];
        let mut restarts = 0;
        for step in 0..600 {
            let actions = guard.decide(
                &Policy::default(),
                &machine(100 * MIB),
                &all,
                100 + step * 2,
            );
            restarts += actions
                .iter()
                .filter(|action| matches!(action, Action::Restart { .. }))
                .count();
        }
        assert_eq!(restarts, RESTARTS_PER_HOUR);
    }

    /// What is restarted while each look finds the service as `looks` says, 20 s apart.
    fn revived(policy: &Policy, one: &Reading, looks: &[Option<bool>]) -> Vec<usize> {
        let mut guard = Guard::default();
        let mut restarted = Vec::new();
        for (step, healthy) in looks.iter().enumerate() {
            let seen = Reading {
                healthy: *healthy,
                ..one.clone()
            };
            let at = 100 + step as u64 * 20;
            let actions = guard.decide(policy, &machine(12 * GIB), &[seen], at);
            if actions.iter().any(|a| matches!(a, Action::Restart { .. })) {
                restarted.push(step);
                assert_eq!(
                    guard.state.events.last().unwrap().detail.as_deref(),
                    Some(NOT_ANSWERING)
                );
            }
        }
        restarted
    }

    const OK: Option<bool> = Some(true);
    const BAD: Option<bool> = Some(false);

    #[test]
    fn a_service_that_stopped_answering_is_restarted_after_a_minute() {
        let web = reading("polaris-0a1b2c3d", GIB);
        let on = Policy::default();
        assert_eq!(revived(&on, &web, &[OK, BAD, BAD, BAD, BAD, BAD]), [4]);
        // Back in time, or with a check that never passed: nothing to do.
        assert!(revived(&on, &web, &[OK, BAD, BAD, OK, BAD, BAD, BAD]).is_empty());
        assert!(revived(&on, &web, &[None, BAD, BAD, BAD, BAD, BAD, BAD]).is_empty());
        // Once, until it has answered again.
        let again = [OK, BAD, BAD, BAD, BAD, None, BAD, BAD, BAD, BAD, BAD];
        assert_eq!(revived(&on, &web, &again), [4]);
    }

    #[test]
    fn only_services_of_polaris_are_revived_and_never_a_database() {
        let looks = [OK, BAD, BAD, BAD, BAD];
        let web = reading("polaris-0a1b2c3d", GIB);
        let others = [
            reading("somebody-else", GIB),
            Reading {
                core: true,
                ..web.clone()
            },
            Reading {
                postgres: true,
                ..web.clone()
            },
        ];
        for one in &others {
            assert!(revived(&Policy::default(), one, &looks).is_empty());
        }
        let protected = Policy {
            protect: vec!["polaris-0a1b2c3d".into()],
            ..Policy::default()
        };
        assert!(revived(&protected, &web, &looks).is_empty());
        let never = Policy {
            restart: false,
            ..Policy::default()
        };
        assert!(revived(&never, &web, &looks).is_empty());
    }

    #[test]
    fn reads_what_the_engine_says_of_a_health_check() {
        let said = |status: &str| health(&serde_json::json!({ "Status": status }));
        assert_eq!(said("Up 5 minutes (healthy)"), OK);
        assert_eq!(said("Up 5 minutes (unhealthy)"), BAD);
        assert_eq!(said("Up 5 seconds (health: starting)"), None);
        assert_eq!(said("Up 5 minutes"), None);
        let member = serde_json::json!({ "Image": "mongo:8", "Status": "Up 1 hour (unhealthy)" });
        assert_eq!(health(&member), None);
    }

    #[test]
    fn one_container_saturating_the_processor_is_held_to_most_of_it() {
        let mut guard = Guard::default();
        let mut busy = machine(8 * GIB);
        busy.cpu_stall = Some(90.0);
        let mut one = reading("query", GIB);
        let mut held = None;
        for step in 0..6_u64 {
            // Four cores, all of them.
            one.cpu_total = step * 20 * 4 * 1_000_000_000;
            let actions = guard.decide(&Policy::default(), &busy, &[one.clone()], 100 + step * 20);
            if let Some(action) = actions.first() {
                held = Some((step, action.clone()));
                break;
            }
        }
        assert_eq!(
            held,
            Some((
                4,
                Action::Update {
                    id: "query".into(),
                    change: Change {
                        cpu_period: Some(100_000),
                        cpu_quota: Some(280_000),
                        ..Change::default()
                    }
                }
            ))
        );
    }

    #[test]
    fn turned_off_it_lets_go_at_once_and_changes_nothing_else() {
        let mut guard = Guard::default();
        let mut leak = reading("leak", GIB);
        guard.decide(&Policy::default(), &machine(4 * GIB), &[leak.clone()], 100);
        leak.memory = 4 * GIB;
        guard.decide(&Policy::default(), &machine(GIB), &[leak.clone()], 120);
        let off = Policy {
            enabled: false,
            ..Policy::default()
        };
        assert_eq!(
            guard
                .decide(&off, &machine(100 * MIB), &[leak.clone()], 122)
                .len(),
            1
        );
        assert!(guard
            .decide(&off, &machine(100 * MIB), &[leak], 124)
            .is_empty());
    }

    #[test]
    fn a_policy_is_checked_before_it_is_kept() {
        assert!(parse_policy(br#"{"enabled":true,"restart":false}"#).is_ok());
        assert!(parse_policy(br#"{"enabled":true}"#).is_err());
        assert!(parse_policy(br#"{"enabled":true,"restart":true,"other":1}"#).is_err());
        assert!(parse_policy(br#"{"enabled":true,"restart":true,"protect":["a b"]}"#).is_err());
    }

    #[test]
    fn reads_the_kernel_and_the_engine() {
        let read = parse_machine(
            "MemTotal:       16000000 kB\nMemFree: 1 kB\nMemAvailable:    4000000 kB\n",
            "some avg10=1.00 avg60=2.00 avg300=3.00 total=4\nfull avg10=12.50 avg60=0.00 avg300=0.00 total=1\n",
            "some avg10=1.00 avg60=81.20 avg300=3.00 total=4\n",
            8,
        )
        .unwrap();
        assert_eq!(read.memory_available, 4_000_000 * 1024);
        assert_eq!(read.memory_stall, Some(12.5));
        assert_eq!(read.cpu_stall, Some(81.2));
        assert!(parse_machine("", "", "", 1).is_none());

        let stats = serde_json::json!({
            "memory_stats": { "usage": 1000, "stats": { "inactive_file": 400 } },
            "cpu_stats": { "cpu_usage": { "total_usage": 7 } }
        });
        assert_eq!(parse_stats(&stats), Some((600, 7)));
        assert_eq!(
            parse_stats(&serde_json::json!({ "memory_stats": {} })),
            None
        );
        // The engine sends null for a container without a process limit.
        let inspect = serde_json::json!({ "HostConfig": { "Memory": 5, "PidsLimit": null } });
        assert_eq!(parse_limits(&inspect).memory, 5);
        assert_eq!(parse_limits(&inspect).pids, 0);
    }

    #[test]
    fn knows_which_containers_are_polaris_itself() {
        let row = |id: &str, image: &str, project: Option<&str>| {
            serde_json::json!({
                "Id": id, "Names": [format!("/{id}")], "Image": image,
                "Labels": project.map_or_else(
                    || serde_json::json!({}),
                    |project| serde_json::json!({ PROJECT_LABEL: project })
                )
            })
        };
        let list = serde_json::json!([
            row("db", "postgres:17", Some("polaris")),
            row(
                "daemon",
                "ghcr.io/fjrg2007/polaris-hostd:latest",
                Some("polaris")
            ),
            row("app", "nginx", Some("polaris-0a1b2c3d")),
            row("loose", "nginx", None),
            row("polaris-traefik", "traefik", None),
        ]);
        let core: Vec<bool> = parse_list(&list).iter().map(|one| one.core).collect();
        assert_eq!(core, vec![true, true, false, false, true]);
    }

    #[test]
    fn a_damaged_policy_file_leaves_the_machine_protected() {
        let dir = std::env::temp_dir().join(format!("polaris-guard-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(read_policy(&dir), Policy::default());
        let off = Policy {
            enabled: false,
            ..Policy::default()
        };
        write_policy(&dir, &off).unwrap();
        assert_eq!(read_policy(&dir), off);
        fs::write(policy_file(&dir), b"{").unwrap();
        assert_eq!(read_policy(&dir), Policy::default());
        let _ = fs::remove_dir_all(&dir);
    }
}
