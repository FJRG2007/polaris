//! Keeps the right number of copies of each service on a server that is not
//! Polaris's own.
//!
//! Polaris sends which services it may add copies to and within what range; from
//! then on this decides, so a service grows under load whether or not Polaris can
//! reach the server. Every few seconds it reads how much of the processor the
//! copies use, adds some quickly when they are over the target and takes them away
//! one at a time once they have been under half of it for a while.
//!
//! A copy is made from the service's first container, the one Polaris started: the
//! same image, variables, limits, labels and networks, under the name Polaris would
//! have given it, and without its ports on the host.
//!
//! The edge reaches the copies through a file of this program's own in the directory
//! it watches. A copy is written there once it answers, and is taken out before it is
//! stopped, so changing the number refuses nobody. Polaris's own routes only name
//! the entry, so neither overwrites what the other knows.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Readings in a row over the target before copies are added.
const UP_AFTER: u32 = 3;
/// Readings in a row under half of it before one is taken away: ten minutes.
const DOWN_AFTER: u32 = 40;
/// How long the number is left alone after it changed, so the new copies show in
/// the reading before the next decision.
const UP_GAP_S: u64 = 60;
const DOWN_GAP_S: u64 = 5 * 60;
/// How long after a copy did not come up, or did not fit, before trying again.
const SETBACK_S: u64 = 10 * 60;
const MAX_SERVICES: usize = 5_000;
/// The same as `REPLICAS_MAX` in the dashboard.
const MAX_COPIES: u32 = 100;
const MAX_EVENTS: usize = 500;
/// Longest container name that is still a name on the network.
const MAX_NAME: usize = 63;
/// On every copy made here: the container it was made from.
const COPY_OF: &str = "polaris.copy-of";
const SERVICE_LABEL: &str = "com.docker.compose.service";
/// The file the edge reads, in the directory it watches.
const EDGE_FILE: &str = "polaris-copies.yml";

/// One service, as Polaris sends it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Service {
    pub id: String,
    /// Its first container, which is never stopped here.
    pub container: String,
    /// The ports its addresses lead to.
    pub ports: Vec<u16>,
    /// The cookie that keeps a visitor on one copy, when it asks for that.
    pub sticky: Option<String>,
    /// Asked of every copy by the edge, which leaves out one that fails it, and of a
    /// new one before visitors are sent to it.
    pub health_path: Option<String>,
    /// The address a new copy is asked as.
    pub host: Option<String>,
    /// How long it may take to begin answering a request; no limit without one.
    pub answer_seconds: Option<u32>,
    /// How long a new copy may take to answer.
    pub ready_seconds: u64,
    /// How long one that is going keeps what it had started.
    pub drain_seconds: u64,
    /// How many run as this is sent; only read the first time.
    pub copies: u32,
    pub min: u32,
    pub max: u32,
    /// Share of the machine's processor each copy should use, on average.
    pub cpu_percent: u32,
    /// Whether the edge reads the copies from here yet. Until it does, and once it
    /// stops, their number is not changed.
    pub live: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Table {
    pub stamp: String,
    pub services: Vec<Service>,
}

fn is_name(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 128
        && text.starts_with(|c: char| c.is_ascii_alphanumeric())
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

/// Read what the dashboard sends, refusing anything that is not it.
pub fn parse(raw: &[u8]) -> Result<Table, &'static str> {
    let table: Table = serde_json::from_slice(raw).map_err(|_| "invalid list of services")?;
    if table.services.len() > MAX_SERVICES {
        return Err("too many services");
    }
    if !is_name(&table.stamp) {
        return Err("invalid stamp");
    }
    let is_path = |path: &Option<String>| {
        path.as_deref().is_none_or(|path| {
            path.starts_with('/')
                && path.len() <= 2048
                && path.chars().all(|c| c.is_ascii_graphic())
        })
    };
    for one in &table.services {
        let sound = is_name(&one.id)
            && is_name(&one.container)
            && one.container.len() <= MAX_NAME
            && one.ports.len() <= 32
            && !one.ports.contains(&0)
            && one.sticky.as_deref().is_none_or(is_name)
            && is_path(&one.health_path)
            && one.host.as_deref().is_none_or(is_name)
            && one
                .answer_seconds
                .is_none_or(|seconds| (1..=86_400).contains(&seconds))
            && (1..=3600).contains(&one.ready_seconds)
            && one.drain_seconds <= 3600
            && 1 <= one.min
            && one.min <= one.max
            && one.max <= MAX_COPIES
            && (1..=MAX_COPIES).contains(&one.copies)
            && (1..=100).contains(&one.cpu_percent);
        if !sound {
            return Err("invalid service");
        }
    }
    Ok(table)
}

/// What a service's copies are called: its own name, then `-r2`, `-r3`... cut to fit.
/// The dashboard's `replicaNames`.
fn names(container: &str, count: u32) -> Vec<String> {
    (1..=count)
        .map(|number| {
            if number == 1 {
                return container.to_string();
            }
            let suffix = format!("-r{number}");
            let room = container.len().min(MAX_NAME - suffix.len());
            format!("{}{suffix}", &container[..room])
        })
        .collect()
}

// --- Deciding --------------------------------------------------------------

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Why {
    /// The range was changed and the number was outside it.
    Range,
    Cpu,
    /// A copy was started and never answered.
    Failed,
    /// There was no memory left for another one.
    Full,
}

/// A change, or one that could not be made, for the dashboard to keep.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub seq: u64,
    pub id: String,
    pub at: u64,
    pub why: Why,
    pub from: u32,
    pub to: u32,
    /// The reading behind it, in hundredths of the machine's processor.
    pub cpu: Option<u32>,
}

/// What is remembered of a service, by its first container's name: a new release is
/// another container and starts afresh.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Kept {
    service: Service,
    copies: u32,
    /// Whether the number was ever this program's to change. Before that Polaris may
    /// still change it, so the one it sends counts.
    #[serde(default)]
    owned: bool,
    #[serde(default)]
    above: u32,
    #[serde(default)]
    below: u32,
    #[serde(default)]
    changed: u64,
    #[serde(default)]
    setback: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    next_seq: u64,
    pub events: Vec<Event>,
    pub services: BTreeMap<String, Kept>,
}

impl State {
    /// Take in what the dashboard sent. A service it no longer sends is still
    /// written for the edge while its container is there, since a route may go on
    /// naming it until Polaris can change that route.
    pub fn take(&mut self, table: &Table, exists: impl Fn(&str) -> bool) {
        for kept in self.services.values_mut() {
            kept.service.live = false;
        }
        for service in &table.services {
            match self.services.get_mut(&service.container) {
                Some(kept) => {
                    if !kept.owned {
                        kept.copies = service.copies;
                    }
                    // Somebody asked for another range: no waiting after a failure.
                    if (kept.service.min, kept.service.max) != (service.min, service.max) {
                        kept.setback = 0;
                    }
                    kept.owned |= service.live;
                    kept.service = service.clone();
                }
                None => {
                    let kept = Kept {
                        service: service.clone(),
                        copies: service.copies,
                        owned: service.live,
                        above: 0,
                        below: 0,
                        changed: 0,
                        setback: 0,
                    };
                    self.services.insert(service.container.clone(), kept);
                }
            }
        }
        let sent = |name: &str| table.services.iter().any(|one| one.container == name);
        self.services.retain(|name, _| sent(name) || exists(name));
    }

    fn tell(&mut self, kept: &Kept, why: Why, to: u32, cpu: Option<f64>, now: u64) {
        self.next_seq += 1;
        self.events.push(Event {
            seq: self.next_seq,
            id: kept.service.id.clone(),
            at: now,
            why,
            from: kept.copies,
            to,
            cpu: cpu.map(|share| (share * 100.0).round() as u32),
        });
        let extra = self.events.len().saturating_sub(MAX_EVENTS);
        self.events.drain(..extra);
    }

    /// How many copies there should be after this reading. `room` is whether another
    /// one fits in the machine.
    pub fn decide(&mut self, container: &str, cpu: Option<f64>, room: bool, now: u64) -> u32 {
        let held_up = self.holding_off(container, now);
        let Some(kept) = self.services.get_mut(container) else {
            return 1;
        };
        let (min, max) = (kept.service.min, kept.service.max);
        let target = f64::from(kept.service.cpu_percent);
        let since = now.saturating_sub(kept.changed);
        let (wanted, why) = if kept.copies < min || kept.copies > max {
            (kept.copies.clamp(min, max), Why::Range)
        } else {
            let Some(cpu) = cpu else {
                (kept.above, kept.below) = (0, 0);
                return kept.copies;
            };
            kept.above = if cpu > target { kept.above + 1 } else { 0 };
            kept.below = if cpu < target / 2.0 {
                kept.below.saturating_add(1)
            } else {
                0
            };
            let wanted = if kept.above >= UP_AFTER && since >= UP_GAP_S {
                let needed = (f64::from(kept.copies) * cpu / target).ceil() as u32;
                needed.max(kept.copies + 1).min(max)
            } else if kept.below >= DOWN_AFTER && since >= DOWN_GAP_S {
                (kept.copies - 1).max(min)
            } else {
                kept.copies
            };
            (wanted, Why::Cpu)
        };
        if wanted == kept.copies || (wanted > kept.copies && held_up) {
            return kept.copies;
        }
        let kept = kept.clone();
        if wanted > kept.copies && !room {
            self.tell(&kept, Why::Full, kept.copies, cpu, now);
            self.set_back(container, now);
            return kept.copies;
        }
        // One that is added is told of once it is there.
        if wanted < kept.copies {
            self.tell(&kept, why, wanted, cpu, now);
            self.settle(container, wanted, now);
        }
        wanted
    }

    /// Copies were added: `reached` of the `wanted` answer.
    pub fn grown(
        &mut self,
        container: &str,
        wanted: u32,
        reached: u32,
        cpu: Option<f64>,
        now: u64,
    ) {
        // Taken back meanwhile: what was added goes again.
        let Some(kept) = self
            .services
            .get(container)
            .filter(|one| one.service.live)
            .cloned()
        else {
            return;
        };
        if reached > kept.copies {
            let why = if kept.copies < kept.service.min {
                Why::Range
            } else {
                Why::Cpu
            };
            self.tell(&kept, why, reached, cpu, now);
            self.settle(container, reached, now);
        }
        if reached < wanted {
            let kept = Kept {
                copies: reached.max(kept.copies),
                ..kept
            };
            self.tell(&kept, Why::Failed, kept.copies, cpu, now);
            self.set_back(container, now);
        }
    }

    /// Whether the last try was too recent for another one.
    fn holding_off(&self, container: &str, now: u64) -> bool {
        self.services
            .get(container)
            .is_some_and(|kept| now.saturating_sub(kept.setback) < SETBACK_S)
    }

    fn settle(&mut self, container: &str, copies: u32, now: u64) {
        if let Some(kept) = self.services.get_mut(container) {
            kept.copies = copies;
            kept.changed = now;
            (kept.above, kept.below) = (0, 0);
        }
    }

    fn set_back(&mut self, container: &str, now: u64) {
        if let Some(kept) = self.services.get_mut(container) {
            kept.setback = now;
            kept.above = 0;
        }
    }
}

// --- The edge --------------------------------------------------------------

/// The file the edge reads, or nothing when there is nothing to say: an empty one is
/// refused, and refusing one file freezes all the others. Written as JSON, which is
/// YAML as well and quotes everything by itself.
fn edge_file(state: &State, serves: impl Fn(&str) -> bool) -> Option<Vec<u8>> {
    let mut services = serde_json::Map::new();
    let mut transports = serde_json::Map::new();
    for kept in state.services.values() {
        let mut dialed: Vec<String> = names(&kept.service.container, kept.copies)
            .into_iter()
            .filter(|name| serves(name))
            .collect();
        if dialed.is_empty() {
            dialed.push(kept.service.container.clone());
        }
        for port in &kept.service.ports {
            let servers: Vec<_> = dialed
                .iter()
                .map(|name| serde_json::json!({ "url": format!("http://{name}:{port}") }))
                .collect();
            let mut balancer = serde_json::json!({ "servers": servers });
            if let Some(cookie) = &kept.service.sticky {
                balancer["sticky"] = serde_json::json!({
                    "cookie": { "name": cookie, "httpOnly": true, "sameSite": "lax" }
                });
            }
            if let Some(seconds) = kept.service.answer_seconds {
                let name = format!("copies-answer-{seconds}s");
                balancer["serversTransport"] = name.clone().into();
                transports.entry(name).or_insert_with(|| {
                    serde_json::json!({ "forwardingTimeouts": {
                        "dialTimeout": "30s",
                        "responseHeaderTimeout": format!("{seconds}s"),
                        "idleConnTimeout": "90s",
                    } })
                });
            }
            if let (Some(path), true) = (&kept.service.health_path, dialed.len() > 1) {
                balancer["healthCheck"] =
                    serde_json::json!({ "path": path, "interval": "10s", "timeout": "3s" });
            }
            services.insert(
                format!("copies-{}-{port}", kept.service.container),
                serde_json::json!({ "loadBalancer": balancer }),
            );
        }
    }
    if services.is_empty() {
        return None;
    }
    let mut http = serde_json::json!({ "services": services });
    if !transports.is_empty() {
        http["serversTransports"] = transports.into();
    }
    serde_json::to_vec(&serde_json::json!({ "http": http })).ok()
}

// --- Copies ----------------------------------------------------------------

/// What the engine is asked to make a copy.
#[derive(Debug, Clone, PartialEq)]
struct Made {
    body: serde_json::Value,
    /// The networks it joins before it starts, past the one it is made on.
    joins: Vec<(String, serde_json::Value)>,
}

/// A copy of a container, from what the engine says of it. None for one whose
/// network is not one of its own, which cannot run twice.
fn copy_of(inspect: &serde_json::Value, image: &str, name: &str) -> Option<Made> {
    let id = inspect["Id"].as_str()?;
    let original = inspect["Name"].as_str()?.trim_start_matches('/');
    let networks = inspect["NetworkSettings"]["Networks"].as_object()?;
    let endpoint = |network: &serde_json::Value| {
        let mut aliases: Vec<String> = network["Aliases"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|alias| alias.as_str())
            // Older engines list the container's own id among them.
            .filter(|alias| !(alias.len() == 12 && id.starts_with(alias)))
            .map(ToString::to_string)
            .collect();
        for own in [original, name] {
            if !aliases.iter().any(|alias| alias == own) {
                aliases.push(own.to_string());
            }
        }
        serde_json::json!({ "Aliases": aliases, "DriverOpts": network["DriverOpts"] })
    };
    let mut host = inspect["HostConfig"].clone();
    let first = host["NetworkMode"].as_str()?.to_string();
    let on = networks.get(&first)?;
    host["PortBindings"] = serde_json::json!({});
    host["PublishAllPorts"] = false.into();

    let mut body = inspect["Config"].clone();
    let config = body.as_object_mut()?;
    if config["Hostname"]
        .as_str()
        .is_some_and(|host| id.starts_with(host))
    {
        config.remove("Hostname");
    }
    config.remove("MacAddress");
    config.insert("Image".into(), image.into());
    let mut labels = config
        .get("Labels")
        .and_then(|labels| labels.as_object().cloned())
        .unwrap_or_default();
    labels.insert(SERVICE_LABEL.into(), name.into());
    labels.insert(COPY_OF.into(), original.into());
    config.insert("Labels".into(), labels.into());
    config.insert("HostConfig".into(), host);
    config.insert(
        "NetworkingConfig".into(),
        serde_json::json!({ "EndpointsConfig": { first.clone(): endpoint(on) } }),
    );
    let joins = networks
        .iter()
        .filter(|(network, _)| **network != first)
        .map(|(network, joined)| (network.clone(), endpoint(joined)))
        .collect();
    Some(Made { body, joins })
}

// --- Files -----------------------------------------------------------------

fn table_file(dir: &Path) -> PathBuf {
    dir.join("copies.json")
}

fn state_file(dir: &Path) -> PathBuf {
    dir.join("copies-state.json")
}

/// The dashboard has kept every event up to this one.
fn told_file(dir: &Path) -> PathBuf {
    dir.join("copies-told.json")
}

pub fn write(dir: &Path, table: &Table) -> io::Result<()> {
    crate::guard::write_whole(&table_file(dir), &serde_json::to_vec(table)?)
}

fn read(dir: &Path) -> Table {
    fs::read(table_file(dir))
        .ok()
        .and_then(|raw| parse(&raw).ok())
        .unwrap_or_default()
}

fn read_state(dir: &Path) -> State {
    fs::read(state_file(dir))
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or_default()
}

fn told(dir: &Path) -> u64 {
    fs::read(told_file(dir))
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or(0)
}

/// What Polaris collects: the version of the list held, how many copies of each
/// service there are, and what happened since it last asked. `edge` is the directory
/// the edge watches.
pub fn collect(dir: &Path, edge: &Path) -> serde_json::Value {
    let state = read_state(dir);
    let told = told(dir);
    let written = fs::read(edge.join(EDGE_FILE)).unwrap_or_default();
    let written = String::from_utf8_lossy(&written);
    let services: Vec<_> = state
        .services
        .values()
        .map(|kept| {
            let container = &kept.service.container;
            serde_json::json!({
                "id": kept.service.id,
                "container": container,
                "copies": kept.copies,
                "live": kept.service.live,
                // The ones the edge can already be led to.
                "ports": kept.service.ports.iter().filter(|port| {
                    written.contains(&format!("\"copies-{container}-{port}\""))
                }).collect::<Vec<_>>(),
            })
        })
        .collect();
    let events: Vec<_> = state.events.iter().filter(|one| one.seq > told).collect();
    serde_json::json!({
        "stamp": read(dir).stamp,
        "edge": edge.is_dir(),
        "services": services,
        "events": events,
    })
}

/// Let go of the events Polaris has kept.
pub fn collected(dir: &Path, raw: &[u8]) -> Result<(), &'static str> {
    let seq: u64 = serde_json::from_slice(raw).map_err(|_| "invalid event number")?;
    let bytes = serde_json::to_vec(&seq.max(told(dir))).unwrap_or_default();
    crate::guard::write_whole(&told_file(dir), &bytes).map_err(|_| "could not be kept")
}

// --- The loop --------------------------------------------------------------

#[cfg(unix)]
pub use run::run;

#[cfg(unix)]
mod run {
    use super::*;
    use crate::docker::socket_request;
    use std::collections::HashSet;
    use std::io::Write;
    use std::sync::mpsc::{channel, Sender};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    const TICK: Duration = Duration::from_secs(15);
    /// A copy on its way out keeps what it had started at least this long, which is
    /// also more than the edge takes to read its file again.
    const LEAST_DRAIN_S: u64 = 10;
    /// Where a new copy is asked from: on the edge's network, so it is reached the way
    /// the edge will reach it.
    const ASKER: &str = "polaris-edge-guard";
    /// Exits 0 once the copy answers.
    const ASK: &str = r#"const [host, port, path, as] = process.argv.slice(1); const end = (ok) => process.exit(ok ? 0 : 1); setTimeout(end, 4000, false); if (path) require("http").get({ host, port, path, headers: { host: as || host } }, (said) => end(said.statusCode < 400)).on("error", () => end(false)); else require("net").connect(Number(port), host, () => end(true)).on("error", () => end(false));"#;

    fn now() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_secs())
    }

    fn get(socket: &Path, path: &str) -> Option<serde_json::Value> {
        let (status, body) = socket_request(socket, "GET", path, None).ok()?;
        (status == 200).then(|| serde_json::from_slice(&body).ok())?
    }

    fn post(socket: &Path, path: &str, body: Option<&serde_json::Value>) -> Option<Vec<u8>> {
        let body = body.map(ToString::to_string);
        let (status, said) = socket_request(socket, "POST", path, body.as_deref()).ok()?;
        if (200..300).contains(&status) || status == 304 {
            return Some(said);
        }
        eprintln!(
            "polaris-hostd: the engine refused a copy ({status}): {}",
            String::from_utf8_lossy(&said)
                .chars()
                .take(200)
                .collect::<String>()
        );
        None
    }

    /// A container the engine has, running or not.
    struct Seen {
        id: String,
        running: bool,
        failing: bool,
        copy_of: Option<String>,
    }

    fn look(socket: &Path) -> Option<HashMap<String, Seen>> {
        let list = get(socket, "/containers/json?all=1")?;
        let rows = list.as_array()?.iter().filter_map(|row| {
            let name = row["Names"][0].as_str()?.trim_start_matches('/');
            let seen = Seen {
                id: row["Id"].as_str()?.to_string(),
                running: row["State"].as_str() == Some("running"),
                failing: row["Status"]
                    .as_str()
                    .is_some_and(|status| status.ends_with("(unhealthy)")),
                copy_of: row["Labels"][COPY_OF].as_str().map(ToString::to_string),
            };
            Some((name.to_string(), seen))
        });
        Some(rows.collect())
    }

    /// Make a copy and start it, or start the one already there by that name.
    fn start(socket: &Path, original: &str, name: &str) -> Option<String> {
        if let Some(there) = get(socket, &format!("/containers/{name}/json")) {
            let id = there["Id"].as_str()?.to_string();
            post(socket, &format!("/containers/{id}/start"), None)?;
            return Some(id);
        }
        let inspect = get(socket, &format!("/containers/{original}/json"))?;
        // By its name where that still means the same image, so a list of containers
        // reads the same for every copy.
        let tag = inspect["Config"]["Image"].as_str()?;
        let id = inspect["Image"].as_str()?;
        let same = get(socket, &format!("/images/{tag}/json"))
            .is_some_and(|image| image["Id"].as_str() == Some(id));
        let made = copy_of(&inspect, if same { tag } else { id }, name)?;
        let path = format!("/containers/create?name={name}");
        let said = post(socket, &path, Some(&made.body))?;
        let said: serde_json::Value = serde_json::from_slice(&said).ok()?;
        let id = said["Id"].as_str()?.to_string();
        let joined = made.joins.iter().all(|(network, endpoint)| {
            let body = serde_json::json!({ "Container": id, "EndpointConfig": endpoint });
            post(socket, &format!("/networks/{network}/connect"), Some(&body)).is_some()
        });
        if joined && post(socket, &format!("/containers/{id}/start"), None).is_some() {
            return Some(id);
        }
        remove(socket, &id);
        None
    }

    /// Whether a copy answers, or None when there is nowhere to ask from.
    fn asks(socket: &Path, service: &Service, name: &str, port: u16) -> Option<bool> {
        let create = serde_json::json!({
            "AttachStdout": true,
            "AttachStderr": true,
            "Cmd": [
                "node", "-e", ASK, name, port.to_string(),
                service.health_path.as_deref().unwrap_or_default(),
                service.host.as_deref().unwrap_or_default(),
            ],
        })
        .to_string();
        let path = format!("/containers/{ASKER}/exec");
        let (status, made) = socket_request(socket, "POST", &path, Some(&create)).ok()?;
        if status != 201 {
            return None;
        }
        let made: serde_json::Value = serde_json::from_slice(&made).ok()?;
        let exec = made["Id"].as_str()?;
        let begin = r#"{"Detach":false,"Tty":false}"#;
        socket_request(socket, "POST", &format!("/exec/{exec}/start"), Some(begin)).ok()?;
        match get(socket, &format!("/exec/{exec}/json"))?["ExitCode"].as_i64()? {
            0 => Some(true),
            1 => Some(false),
            _ => None,
        }
    }

    /// Wait for a copy to serve: healthy where it has a check of its own, and then
    /// answering on every port its addresses lead to.
    fn serves(socket: &Path, service: &Service, name: &str, id: &str) -> bool {
        let until = Instant::now() + Duration::from_secs(service.ready_seconds);
        let began = Instant::now();
        while Instant::now() < until {
            std::thread::sleep(Duration::from_secs(1));
            let Some(inspect) = get(socket, &format!("/containers/{id}/json")) else {
                continue;
            };
            let state = &inspect["State"];
            // One that restarts is not coming up; the engine would go on trying.
            if inspect["RestartCount"].as_i64().unwrap_or(0) > 2
                || state["Status"].as_str() == Some("exited")
            {
                return false;
            }
            let healthy = state["Health"]["Status"]
                .as_str()
                .is_none_or(|health| health == "healthy");
            if state["Running"].as_bool() != Some(true) || !healthy {
                continue;
            }
            let answers = service.ports.iter().all(|port| {
                asks(socket, service, name, *port).unwrap_or(began.elapsed().as_secs() >= 20)
            });
            if answers && (!service.ports.is_empty() || began.elapsed().as_secs() >= 5) {
                return true;
            }
        }
        false
    }

    fn remove(socket: &Path, id: &str) {
        let _ = socket_request(
            socket,
            "DELETE",
            &format!("/containers/{id}?force=true&v=true"),
            None,
        );
    }

    /// Stop a copy the way its service asks, and remove it. The engine answers once it
    /// has stopped, which may be later than anybody waits for an answer.
    fn retire(socket: &Path, id: &str, drain: u64) {
        std::thread::sleep(Duration::from_secs(drain.max(LEAST_DRAIN_S)));
        let _ = socket_request(socket, "POST", &format!("/containers/{id}/stop"), None);
        for _ in 0..360 {
            let still = get(socket, &format!("/containers/{id}/json"))
                .is_some_and(|inspect| inspect["State"]["Running"].as_bool() == Some(true));
            if !still {
                break;
            }
            std::thread::sleep(Duration::from_secs(5));
        }
        remove(socket, id);
    }

    enum Done {
        Grown {
            container: String,
            wanted: u32,
            reached: u32,
            cpu: Option<f64>,
        },
        Gone {
            name: String,
        },
    }

    /// Start the copies past `have`, all at once, and count the ones that serve from
    /// the first on. One that does not is removed, and so is any after it: their names
    /// say how many there are.
    fn grow(socket: &Path, service: &Service, have: u32, wanted: u32) -> u32 {
        let all = names(&service.container, wanted);
        let started: Vec<_> = all[have as usize..]
            .iter()
            .map(|name| (name, start(socket, &service.container, name)))
            .collect();
        let mut reached = have;
        for (name, id) in &started {
            let Some(id) = id else { break };
            if !serves(socket, service, name, id) {
                break;
            }
            reached += 1;
        }
        for (_, id) in &started[(reached - have) as usize..] {
            if let Some(id) = id {
                remove(socket, id);
            }
        }
        reached
    }

    /// Put the file in place, only when it changed.
    fn publish(edge: &Path, bytes: Option<Vec<u8>>) -> io::Result<()> {
        let file = edge.join(EDGE_FILE);
        let Some(bytes) = bytes else {
            return match fs::remove_file(&file) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
                _ => Ok(()),
            };
        };
        if fs::read(&file).is_ok_and(|now| now == bytes) {
            return Ok(());
        }
        // Renamed over, so the edge never reads half of it; a dot in front, so it does
        // not read it before.
        let part = edge.join(format!(".{EDGE_FILE}"));
        let mut out = fs::File::create(&part)?;
        out.write_all(&bytes)?;
        out.sync_all()?;
        fs::rename(&part, &file)
    }

    struct Sample {
        at: Instant,
        used: u64,
    }

    /// The share of the machine's processor a container used since the last look.
    fn share(
        samples: &mut HashMap<String, Sample>,
        id: &str,
        used: u64,
        cores: f64,
    ) -> Option<f64> {
        let at = Instant::now();
        let last = samples.insert(id.to_string(), Sample { at, used })?;
        let passed = at.duration_since(last.at).as_nanos() as f64;
        let spent = used.checked_sub(last.used)? as f64;
        (passed > 0.0).then(|| (100.0 * spent / (passed * cores)).min(100.0))
    }

    /// Whether another container using `memory` fits, and nothing is being held back:
    /// more copies of a service are not what a machine short of memory needs.
    fn room(dir: &Path, service: &Service, memory: u64) -> bool {
        let Some(status) = crate::guard::read_status(dir)
            .and_then(|raw| serde_json::from_value::<crate::guard::Status>(raw).ok())
        else {
            return true;
        };
        let held = |holds: &HashMap<String, crate::guard::Hold>| {
            holds
                .values()
                .any(|hold| hold.container == service.container)
        };
        !crate::guard::is_short(&status.machine)
            && !held(&status.state.memory_holds)
            && status.machine.memory_available > status.reserve.saturating_add(memory)
    }

    fn spawn(tx: &Sender<Done>, work: impl FnOnce() -> Done + Send + 'static) {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let _ = tx.send(work());
        });
    }

    /// Keep the copies on this server until the process ends. `edge` is the directory
    /// its edge watches; without one there is nothing to do.
    pub fn run(dir: &Path, socket: &Path, edge: &Path) {
        if !edge.is_dir() {
            return;
        }
        let cores = std::thread::available_parallelism().map_or(1, |cores| cores.get()) as f64;
        let mut state = read_state(dir);
        let mut samples: HashMap<String, Sample> = HashMap::new();
        // Services being added to, and containers on their way out.
        let mut growing: HashSet<String> = HashSet::new();
        let mut leaving: HashSet<String> = HashSet::new();
        let (tx, rx) = channel::<Done>();
        loop {
            let before = state.clone();
            let table = read(dir);
            for done in rx.try_iter() {
                match done {
                    Done::Grown {
                        container,
                        wanted,
                        reached,
                        cpu,
                    } => {
                        growing.remove(&container);
                        state.grown(&container, wanted, reached, cpu, now());
                    }
                    Done::Gone { name } => {
                        leaving.remove(&name);
                    }
                }
            }
            if let Some(seen) = look(socket) {
                state.take(&table, |name| seen.contains_key(name));
                samples.retain(|id, _| seen.values().any(|one| one.id == *id));
                let live: Vec<Kept> = state
                    .services
                    .values()
                    .filter(|kept| kept.service.live)
                    .cloned()
                    .collect();
                for kept in live {
                    let container = &kept.service.container;
                    let running = seen.get(container).is_some_and(|one| one.running);
                    // Nor while one is on its way out, whose name the next would take.
                    let going = names(container, MAX_COPIES)
                        .iter()
                        .any(|name| leaving.contains(name));
                    if growing.contains(container) || going || !running {
                        continue;
                    }
                    let mut memory = 0;
                    let mut shares = Vec::new();
                    for name in names(container, kept.copies) {
                        let Some(one) = seen.get(&name).filter(|one| one.running) else {
                            continue;
                        };
                        let path =
                            format!("/containers/{}/stats?stream=false&one-shot=true", one.id);
                        let said = get(socket, &path);
                        let Some((held, used)) =
                            said.and_then(|said| crate::guard::parse_stats(&said))
                        else {
                            continue;
                        };
                        memory = memory.max(held);
                        shares.extend(share(&mut samples, &one.id, used, cores));
                    }
                    let cpu = (!shares.is_empty())
                        .then(|| shares.iter().sum::<f64>() / shares.len() as f64);
                    let fits = room(dir, &kept.service, memory);
                    let wanted = state.decide(container, cpu, fits, now());
                    // A copy somebody removed by hand is made again.
                    let have = names(container, kept.copies)
                        .iter()
                        .take_while(|name| seen.contains_key(*name))
                        .count() as u32;
                    let again = state.holding_off(container, now());
                    if wanted > have && wanted >= kept.copies && !again {
                        growing.insert(container.clone());
                        let (socket, service) = (socket.to_path_buf(), kept.service.clone());
                        spawn(&tx, move || Done::Grown {
                            reached: grow(&socket, &service, have, wanted),
                            container: service.container,
                            wanted,
                            cpu,
                        });
                    }
                }
                let serves = |name: &str| {
                    seen.get(name)
                        .is_some_and(|one| one.running && !one.failing)
                };
                if let Err(error) = publish(edge, edge_file(&state, serves)) {
                    eprintln!("polaris-hostd: the edge could not be told of the copies: {error}");
                } else {
                    // Only once the edge no longer names them.
                    for (name, one) in &seen {
                        let extra = surplus(&state, &growing, name, one.copy_of.as_deref())
                            || one
                                .copy_of
                                .as_ref()
                                .is_some_and(|original| !seen.contains_key(original));
                        if !extra || !leaving.insert(name.clone()) {
                            continue;
                        }
                        let drain = state
                            .services
                            .values()
                            .find(|kept| name.starts_with(&kept.service.container))
                            .map_or(0, |kept| kept.service.drain_seconds);
                        let (socket, id, name) =
                            (socket.to_path_buf(), one.id.clone(), name.clone());
                        spawn(&tx, move || {
                            retire(&socket, &id, drain);
                            Done::Gone { name }
                        });
                    }
                }
            }
            if state != before {
                let bytes = serde_json::to_vec(&state).unwrap_or_default();
                if let Err(error) = crate::guard::write_whole(&state_file(dir), &bytes) {
                    eprintln!("polaris-hostd: the copies could not be kept: {error}");
                }
            }
            // Sooner when Polaris sends something else.
            let held = table.stamp;
            let woken = Instant::now() + TICK;
            while Instant::now() < woken && read(dir).stamp == held {
                std::thread::sleep(Duration::from_secs(1));
            }
        }
    }

    /// Whether a container is a copy past the number its service has now.
    fn surplus(
        state: &State,
        growing: &HashSet<String>,
        name: &str,
        copy_of: Option<&str>,
    ) -> bool {
        state.services.values().any(|kept| {
            let container = &kept.service.container;
            (kept.service.live || copy_of.is_some())
                && !growing.contains(container)
                && copy_of.is_none_or(|original| original == container)
                && names(container, MAX_COPIES)[kept.copies as usize..]
                    .iter()
                    .any(|extra| extra == name)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000;

    fn service() -> Service {
        Service {
            id: "app".into(),
            container: "shop-web-1a2b3c4d".into(),
            ports: vec![3000],
            sticky: None,
            health_path: None,
            host: None,
            answer_seconds: None,
            ready_seconds: 60,
            drain_seconds: 0,
            copies: 1,
            min: 1,
            max: 6,
            cpu_percent: 40,
            live: true,
        }
    }

    fn holding(service: Service) -> State {
        let mut state = State::default();
        let table = Table {
            stamp: "one".into(),
            services: vec![service],
        };
        state.take(&table, |_| true);
        state
    }

    /// Readings every 15 seconds, until the number asked for is another one.
    fn until_it_moves(state: &mut State, cpu: f64, from: u64, looks: u64) -> Option<(u64, u32)> {
        let name = service().container;
        let had = state.services[&name].copies;
        (0..looks).find_map(|look| {
            let at = from + look * 15;
            let wanted = state.decide(&name, Some(cpu), true, at);
            (wanted != had).then_some((at - from, wanted))
        })
    }

    /// The dashboard writes the same file in `server-copies.test.ts`.
    #[test]
    fn the_list_the_dashboard_sends_is_read() {
        let raw = include_bytes!("copies.example.json");
        let table = parse(raw).unwrap();
        assert_eq!(table.services.len(), 1);
        let back: serde_json::Value = serde_json::to_value(&table).unwrap();
        assert_eq!(
            back,
            serde_json::from_slice::<serde_json::Value>(raw).unwrap()
        );
    }

    #[test]
    fn a_list_that_is_not_one_is_refused() {
        let refuse = |change: &dyn Fn(&mut Service)| {
            let mut one = service();
            change(&mut one);
            let table = Table {
                stamp: "one".into(),
                services: vec![one],
            };
            assert!(parse(&serde_json::to_vec(&table).unwrap()).is_err());
        };
        refuse(&|one| one.container = "../etc".into());
        refuse(&|one| one.container = "a b".into());
        refuse(&|one| one.health_path = Some("/ok\n- x".into()));
        refuse(&|one| one.sticky = Some("a\"b".into()));
        refuse(&|one| one.min = 7);
        refuse(&|one| one.max = 101);
        refuse(&|one| one.min = 0);
        refuse(&|one| one.ports = vec![0]);
        assert!(parse(b"{}").is_err());
    }

    #[test]
    fn copies_are_named_the_way_the_dashboard_names_them() {
        assert_eq!(names("web", 3), ["web", "web-r2", "web-r3"]);
        let long = "a".repeat(63);
        let all = names(&long, 12);
        assert!(all.iter().all(|name| name.len() == 63));
        assert!(all[11].ends_with("-r12"));
    }

    #[test]
    fn load_adds_as_many_as_it_needs_within_a_minute() {
        let mut state = holding(service());
        assert_eq!(until_it_moves(&mut state, 95.0, NOW, 10), Some((30, 3)));
        state.grown(&service().container, 3, 3, Some(95.0), NOW + 50);
        assert_eq!(state.services[&service().container].copies, 3);
        let told = state.events.last().unwrap();
        assert_eq!((told.from, told.to, told.cpu), (1, 3, Some(9_500)));
        // Not again until the new ones show in the reading, and never past the most.
        let (after, wanted) = until_it_moves(&mut state, 95.0, NOW + 50, 20).unwrap();
        assert!(after >= 60);
        assert_eq!(wanted, 6);
    }

    #[test]
    fn a_moment_of_load_adds_nothing() {
        let mut state = holding(service());
        let name = service().container;
        for look in 0..40 {
            let cpu = if look % 3 == 2 { 30.0 } else { 95.0 };
            assert_eq!(state.decide(&name, Some(cpu), true, NOW + look * 15), 1);
        }
    }

    #[test]
    fn a_quiet_service_goes_back_one_at_a_time_and_never_under_the_fewest() {
        let mut state = holding(Service {
            copies: 4,
            min: 3,
            ..service()
        });
        assert_eq!(until_it_moves(&mut state, 5.0, NOW, 100), Some((585, 3)));
        assert_eq!(until_it_moves(&mut state, 5.0, NOW + 600, 200), None);
        // Between half the target and the target it stays as it is.
        let mut state = holding(Service {
            copies: 4,
            ..service()
        });
        assert_eq!(until_it_moves(&mut state, 25.0, NOW, 200), None);
    }

    #[test]
    fn a_new_range_applies_at_once_and_an_unread_service_is_left_alone() {
        let mut state = holding(Service {
            min: 2,
            ..service()
        });
        let name = service().container;
        assert_eq!(state.decide(&name, None, true, NOW), 2);
        state.grown(&name, 2, 2, None, NOW);
        assert_eq!(state.events.last().unwrap().why, Why::Range);
        for look in 0..200 {
            assert_eq!(state.decide(&name, None, true, NOW + look * 15), 2);
        }
    }

    #[test]
    fn one_that_does_not_come_up_or_fit_is_not_tried_again_at_once() {
        let mut state = holding(service());
        let name = service().container;
        assert_eq!(until_it_moves(&mut state, 95.0, NOW, 10), Some((30, 3)));
        // The second came up and the third did not.
        state.grown(&name, 3, 2, Some(95.0), NOW + 60);
        assert_eq!(state.services[&name].copies, 2);
        assert_eq!(state.events.last().unwrap().why, Why::Failed);
        let (after, _) = until_it_moves(&mut state, 95.0, NOW + 60, 100).unwrap();
        assert!(after >= SETBACK_S);
        // Unless somebody asks for more meanwhile.
        state.grown(&name, 3, 2, Some(95.0), NOW + 900);
        let table = Table {
            stamp: "two".into(),
            services: vec![Service {
                min: 4,
                ..service()
            }],
        };
        state.take(&table, |_| true);
        assert_eq!(state.decide(&name, None, true, NOW + 901), 4);

        let mut state = holding(service());
        for look in 0..20 {
            assert_eq!(state.decide(&name, Some(95.0), false, NOW + look * 15), 1);
        }
        let full = state.events.iter().filter(|one| one.why == Why::Full);
        assert_eq!(full.count(), 1);
    }

    #[test]
    fn a_new_release_starts_from_its_own_number_and_the_old_one_stays_written() {
        let mut state = holding(service());
        let old = service().container;
        state.grown(&old, 4, 4, None, NOW);
        let next = Service {
            container: "shop-web-1a2b3c4d-abc1234".into(),
            copies: 2,
            ..service()
        };
        let table = Table {
            stamp: "two".into(),
            services: vec![next.clone()],
        };
        state.take(&table, |name| name == old);
        assert_eq!(state.services[&next.container].copies, 2);
        assert!(!state.services[&old].service.live);
        let file = String::from_utf8(edge_file(&state, |_| true).unwrap()).unwrap();
        assert!(file.contains("copies-shop-web-1a2b3c4d-3000"));
        assert!(file.contains("http://shop-web-1a2b3c4d-r4:3000"));
        // Until its container is gone.
        state.take(&table, |_| false);
        assert_eq!(state.services.len(), 1);
    }

    #[test]
    fn the_number_is_polaris_s_until_it_is_handed_over_and_after_it_is_taken_back() {
        let name = service().container;
        let table = |copies: u32, live: bool| Table {
            stamp: "one".into(),
            services: vec![Service {
                copies,
                live,
                ..service()
            }],
        };
        let mut state = State::default();
        for copies in [1, 3] {
            state.take(&table(copies, false), |_| true);
            assert_eq!(state.services[&name].copies, copies);
        }
        state.take(&table(3, true), |_| true);
        state.grown(&name, 4, 4, None, NOW);
        // Taken back with a number that is out of date by now, while one is added.
        state.take(&table(3, false), |_| true);
        state.grown(&name, 5, 5, None, NOW);
        assert_eq!(state.services[&name].copies, 4);
    }

    #[test]
    fn the_edge_is_told_only_of_copies_that_serve_and_never_of_none() {
        let mut state = holding(Service {
            copies: 3,
            sticky: Some("polaris_copy".into()),
            health_path: Some("/health".into()),
            answer_seconds: Some(5),
            ..service()
        });
        let read = |bytes: Vec<u8>| serde_json::from_slice::<serde_json::Value>(&bytes).unwrap();
        let entry = |file: &serde_json::Value| {
            file["http"]["services"]["copies-shop-web-1a2b3c4d-3000"]["loadBalancer"].clone()
        };
        let some = entry(&read(
            edge_file(&state, |name| !name.ends_with("-r2")).unwrap(),
        ));
        assert_eq!(
            some["servers"],
            serde_json::json!([
                { "url": "http://shop-web-1a2b3c4d:3000" },
                { "url": "http://shop-web-1a2b3c4d-r3:3000" }
            ])
        );
        assert_eq!(some["sticky"]["cookie"]["name"], "polaris_copy");
        assert_eq!(some["healthCheck"]["path"], "/health");
        assert_eq!(some["serversTransport"], "copies-answer-5s");
        let none = entry(&read(edge_file(&state, |_| false).unwrap()));
        assert_eq!(none["servers"].as_array().unwrap().len(), 1);
        state.services.clear();
        assert!(edge_file(&state, |_| true).is_none());
    }

    #[test]
    fn a_copy_is_its_container_again_without_its_ports() {
        let id = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let inspect = serde_json::json!({
            "Id": id,
            "Name": "/shop-web-1a2b3c4d",
            "Image": "sha256:aaa",
            "Config": {
                "Hostname": "0123456789ab",
                "Env": ["A=1", "B=two words"],
                "Image": "shop:1",
                "StopTimeout": 30,
                "Labels": {
                    "traefik.enable": "true",
                    "com.docker.compose.project": "polaris-1a2b3c4d",
                    "com.docker.compose.service": "shop-web-1a2b3c4d"
                }
            },
            "HostConfig": {
                "NetworkMode": "polaris-proxy",
                "Memory": 536_870_912,
                "RestartPolicy": { "Name": "unless-stopped" },
                "PortBindings": { "3000/tcp": [{ "HostPort": "30001" }] }
            },
            "NetworkSettings": {
                "Networks": {
                    "polaris-proxy": { "Aliases": ["shop-web-1a2b3c4d", "web", "0123456789ab"] },
                    "shop-private": { "Aliases": ["web.internal"] }
                }
            }
        });
        let made = copy_of(&inspect, "shop:1", "shop-web-1a2b3c4d-r2").unwrap();
        let body = &made.body;
        assert_eq!(body["Env"], inspect["Config"]["Env"]);
        assert_eq!(body["StopTimeout"], 30);
        assert!(body.get("Hostname").is_none());
        assert_eq!(body["HostConfig"]["Memory"], 536_870_912);
        assert_eq!(body["HostConfig"]["PortBindings"], serde_json::json!({}));
        let labels = &body["Labels"];
        assert_eq!(labels["traefik.enable"], "true");
        assert_eq!(labels["com.docker.compose.project"], "polaris-1a2b3c4d");
        assert_eq!(labels["com.docker.compose.service"], "shop-web-1a2b3c4d-r2");
        assert_eq!(labels[COPY_OF], "shop-web-1a2b3c4d");
        assert_eq!(
            body["NetworkingConfig"]["EndpointsConfig"]["polaris-proxy"]["Aliases"],
            serde_json::json!(["shop-web-1a2b3c4d", "web", "shop-web-1a2b3c4d-r2"])
        );
        assert_eq!(made.joins.len(), 1);
        assert_eq!(made.joins[0].0, "shop-private");

        let mut shared = inspect.clone();
        shared["HostConfig"]["NetworkMode"] = "container:abc".into();
        assert!(copy_of(&shared, "shop:1", "x").is_none());
    }

    #[test]
    fn what_happened_is_told_until_polaris_has_it() {
        let dir = std::env::temp_dir().join(format!("polaris-copies-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let table = Table {
            stamp: "one".into(),
            services: vec![service()],
        };
        write(&dir, &table).unwrap();
        let mut state = holding(service());
        state.grown(&service().container, 2, 2, Some(80.0), NOW);
        let bytes = serde_json::to_vec(&state).unwrap();
        crate::guard::write_whole(&state_file(&dir), &bytes).unwrap();
        let said = collect(&dir, &dir);
        assert_eq!(said["stamp"], "one");
        assert_eq!(said["edge"], true);
        assert_eq!(said["services"][0]["copies"], 2);
        assert_eq!(said["services"][0]["ports"], serde_json::json!([]));
        assert_eq!(said["events"][0]["to"], 2);
        fs::write(dir.join(EDGE_FILE), edge_file(&state, |_| true).unwrap()).unwrap();
        assert_eq!(collect(&dir, &dir)["services"][0]["ports"][0], 3000);
        collected(&dir, b"1").unwrap();
        assert_eq!(collect(&dir, &dir)["events"].as_array().unwrap().len(), 0);
        assert!(collected(&dir, b"\"x\"").is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
