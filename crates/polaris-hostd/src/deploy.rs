//! Deploy endpoints: build, ship, and observe Polaris-managed containers on the
//! local host without ever handing the web container the Docker socket or a
//! shell.
//!
//! The security boundary is a *structured* deploy spec, not free-form compose
//! YAML. The web container sends a JSON `DeploySpec` (serde, `deny_unknown_fields`)
//! that can only express safe shapes - there is no `privileged`, `cap_add`,
//! `network_mode: host` (only `service:<sibling>`, with ONE exception below), or
//! arbitrary bind field to smuggle - and this daemon validates every value and renders the compose file
//! itself. Bind mounts are
//! confined under the volume root; images, names, env, and labels are charset-
//! checked. Even a fully compromised web container can therefore deploy only
//! Polaris-shaped containers, never escalate to host root.
//!
//! The one exception is the Matter bridge: Matter discovery is mDNS multicast,
//! which an isolated container network never sees, so Polaris's own bridge image
//! (and only it) may run with `network_mode: host`. The grant is anchored twice.
//! `validate_spec` is pure and accepts `host` only for the exact registry
//! reference `ghcr.io/fjrg2007/polaris-matter-bridge:<tag>` with nothing else that
//! reaches the network or the host (see `validate_host_network`). A name alone can
//! be forged - a release is kept as `polaris-release/<anything>:<hash>` and an
//! archive loaded with that tag - so `verify_host_network_image` then pulls the
//! reference itself and requires the image to carry a `RepoDigests` entry for
//! that repository, which only a pull from the registry (never a build, a load
//! or a retag) can create. Swarm stacks never get it.

use std::collections::BTreeMap;
use std::io::{self, Read};
// Only the unix exec helpers take a `&Path`; the rest use owned PathBufs.
#[cfg(unix)]
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;

use serde::Deserialize;

use crate::build_room;
use crate::config::Config;
use crate::networks;
use crate::security::{self, PathError};
use crate::service_files::{self, FileSpec};

/// A deploy request: one compose project made of one or more services.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DeploySpec {
    pub project: String,
    pub services: Vec<ServiceSpec>,
    /// Named volumes to declare at the top level.
    #[serde(default)]
    pub volumes: Vec<String>,
    /// External networks the services join (the shared proxy network).
    #[serde(default)]
    pub networks: Vec<String>,
    /// Volumes that already exist, named exactly, which this project mounts but
    /// never owns: a maintenance container reaching another service's data while
    /// that service is stopped. Declared `external`, so nothing here creates,
    /// renames or removes them.
    #[serde(default)]
    pub external_volumes: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ServiceSpec {
    pub name: String,
    pub image: String,
    /// What compose may do about the image: "always" for anything that comes from
    /// a registry (a mutable tag that moved is otherwise never noticed), "never"
    /// for an image built on this host (no registry has it to fetch). Absent
    /// leaves compose on its own default.
    pub pull_policy: Option<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub ports: Vec<PortSpec>,
    #[serde(default)]
    pub volumes: Vec<VolumeSpec>,
    #[serde(default)]
    pub labels: BTreeMap<String, String>,
    #[serde(default)]
    pub command: Vec<String>,
    /// Replaces the image's own entrypoint. Only a maintenance container sets it,
    /// to run a script beside the program the image is built around.
    #[serde(default)]
    pub entrypoint: Vec<String>,
    #[serde(default)]
    pub networks: Vec<String>,
    /// Other names the container answers to on every network it joins: the service's
    /// own, carried by a release running beside the one it replaces, so whatever
    /// reaches the service by that name keeps reaching it across the change.
    #[serde(default)]
    pub aliases: Vec<String>,
    /// Further names the container answers to on ONE network only: the name an
    /// operator's own services already call it by, on a network of theirs it was
    /// asked to join. Kept off every other network - on the shared proxy network a
    /// short name like `api` would answer for another project's service too.
    #[serde(default)]
    pub network_aliases: BTreeMap<String, Vec<String>>,
    /// Joins the network namespace of another service of the same spec
    /// (`service:<name>`) instead of networks of its own: the forwarder that lets
    /// a service be reached on port 80 by name, whatever port it listens on.
    /// Nothing else is accepted - never the host's, never another project's.
    #[serde(default)]
    pub network_mode: Option<String>,
    /// Names this container can reach that DNS cannot answer, as `name:address`.
    /// Always carries `host.docker.internal:host-gateway`: a container Polaris
    /// starts routinely talks to something the host publishes - the camera relay,
    /// for one - and without the entry that name resolves to nothing, which is a
    /// failure inside the container that nothing outside it can see.
    #[serde(default)]
    pub extra_hosts: Vec<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    pub restart: Option<String>,
    pub healthcheck: Option<HealthSpec>,
    /// Replica count for swarm deploys (rendered as `deploy.replicas`). Ignored by
    /// plain compose.
    pub replicas: Option<u32>,
    /// Swarm only: replace start-first and roll back by itself if the new task
    /// fails within the monitor window. The dashboard never sets it for a service
    /// with a volume, where two tasks at once would share its files.
    #[serde(default)]
    pub rolling_update: bool,
    /// The most CPU, in cores, the container may use. Absent is no limit.
    #[serde(default)]
    pub cpus: Option<f64>,
    /// The most memory, in MB, the container may use. Absent is no limit.
    #[serde(default)]
    pub memory_mb: Option<u32>,
    /// Relative processor weight, 2-1024. Below the default of 1024 the container
    /// yields to everything else. Absent is the default.
    #[serde(default)]
    pub cpu_shares: Option<u32>,
    /// Relative disk weight, 10-500, where the kernel supports it.
    #[serde(default)]
    pub blkio_weight: Option<u16>,
    /// How much sooner than its neighbors the kernel ends this container when
    /// memory runs out. Only ever raised, never lowered.
    #[serde(default)]
    pub oom_score_adj: Option<u16>,
    /// NVIDIA cards handed to the container: `"all"` or a count. Rendered as a
    /// device reservation, which the engine turns into a device request for the
    /// `nvidia` driver. Absent is no card.
    #[serde(default)]
    pub gpus: Option<GpuCount>,
    /// AMD and Intel cards handed to the container, as the host's device nodes:
    /// `/dev/dri` (or one of its render nodes) for Vulkan, plus `/dev/kfd` for
    /// ROCm. Nothing else - see `valid_device` - so a spec can never reach a
    /// disk, the host's memory, or any other node under `/dev`.
    #[serde(default)]
    pub devices: Vec<String>,
    /// Supplementary groups the container's process joins, by number: the
    /// host's `render`/`video` group that owns the nodes above, which a non-root
    /// process inside needs to open them. A name would be looked up in the
    /// image's own `/etc/group`, where `render` usually does not exist. Only
    /// beside `devices`, never group 0.
    #[serde(default)]
    pub group_add: Vec<u32>,
    /// A throwaway CI job runner, cut off from the private network: no route to
    /// this machine, its other containers or the LAN, only to the internet. The
    /// routes are removed by a second container this daemon writes itself (the
    /// only one ever given `NET_ADMIN`, running a fixed command), and the job's
    /// own container never holds the capability to put them back. The service's
    /// command must wait for the fence before it starts anything.
    #[serde(default)]
    pub fenced: bool,
    /// The one exception a fence makes: private addresses the job must still
    /// reach, which is Polaris itself on an install whose address is on the LAN.
    /// Typed as addresses, so nothing but an address can reach the fence script.
    #[serde(default)]
    pub fence_allow: Vec<std::net::Ipv4Addr>,
    /// Files written on the host and mounted read-only (see `service_files`).
    #[serde(default)]
    pub files: Vec<FileSpec>,
    /// Whether the container's own filesystem is read-only: it writes to its
    /// volumes and to `tmpfs`, and nowhere else.
    #[serde(default)]
    pub read_only: bool,
    /// Folders kept in memory and emptied on every start, which a container with
    /// a read-only filesystem may still write to.
    #[serde(default)]
    pub tmpfs: Vec<String>,
}

/// The most folders kept in memory one container may be given.
const MAX_TMPFS: usize = 16;

/// Whether `path` is a folder a container may keep in memory: absolute, of plain
/// characters, no `..`, and never the root or one of the kernel's own trees.
fn valid_tmpfs(path: &str) -> bool {
    path.len() > 1
        && path.len() <= 200
        && path.starts_with('/')
        && !path.ends_with('/')
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'_' | b'-'))
        && path[1..]
            .split('/')
            .all(|part| !matches!(part, "" | "." | ".."))
        && !matches!(path[1..].split('/').next(), Some("proc" | "sys" | "dev"))
}

/// The most addresses one fence may let through.
const MAX_FENCE_ALLOW: usize = 4;

/// The image the fence runs from, pinned by digest.
const FENCE_IMAGE: &str =
    "busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028";

/// What the fence does inside the runner's network namespace: drop the routes to
/// the attached networks, then black-hole every private range. 10/8 goes last, so
/// its presence means all of it ran. The same script as `RUNNER_FENCE_SCRIPT` in
/// `packages/core/src/runner-fence.ts`, which a test there reads this file to hold.
const FENCE_SCRIPT: &str = "set -e; for net in $(ip -4 route show scope link | cut -d' ' -f1); do ip route del \"$net\"; done; for net in 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 10.0.0.0/8; do ip route add blackhole \"$net\"; done";

/// The most processes a fenced runner may have at once.
const FENCED_PIDS: u32 = 4096;

/// How many NVIDIA cards a container asks for.
#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(untagged)]
pub enum GpuCount {
    All(GpuAll),
    Count(u32),
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GpuAll {
    All,
}

/// The most cards one container may ask for by count.
const MAX_GPU_COUNT: u32 = 64;

/// The most device nodes, and supplementary groups, one container may be given.
const MAX_DEVICES: usize = 16;
const MAX_GROUPS: usize = 8;

/// Whether `path` is a device node a container may be handed: the DRM directory
/// as a whole, one of its render nodes (`renderD128`-`renderD255`, which carry
/// compute and nothing that drives a display), or the ROCm compute node. An
/// exact match on fixed shapes, so no `..`, no symlinked name and no other node
/// under `/dev` gets through.
pub fn valid_device(path: &str) -> bool {
    if path == "/dev/dri" || path == "/dev/kfd" {
        return true;
    }
    let Some(number) = path.strip_prefix("/dev/dri/renderD") else {
        return false;
    };
    number.len() == 3
        && number.bytes().all(|b| b.is_ascii_digit())
        && matches!(number.parse::<u16>(), Ok(128..=255))
}

/// The range a CPU limit may take, in cores.
const CPU_LIMIT_RANGE: std::ops::RangeInclusive<f64> = 0.05..=256.0;
/// The range a memory limit may take, in MB.
const MEMORY_LIMIT_RANGE: std::ops::RangeInclusive<u32> = 16..=4_194_304;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PortSpec {
    pub host: u16,
    pub container: u16,
    /// Transport to publish on. Absent means TCP, which is what every service
    /// before game servers wanted; a Bedrock Minecraft server is UDP, and
    /// published as TCP it answers nothing at all.
    #[serde(default)]
    pub protocol: Option<String>,
    /// The host address to bind, when not every interface. Absent means all of
    /// them, as before. A DNS server binds the LAN address only, so it does not
    /// collide with the machine's own resolver on a loopback address of :53.
    #[serde(default, rename = "hostIp")]
    pub host_ip: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VolumeSpec {
    /// For "volume": a named volume. For "bind": a path confined under the
    /// volume root. For "nas": a path confined under the mount root, where
    /// storage connections are mounted (`<mount_root>/<connectionId>/...`).
    /// Never an arbitrary host path.
    pub source: String,
    pub target: String,
    /// volume | bind | nas
    pub kind: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HealthSpec {
    pub test: Vec<String>,
    pub interval: Option<u32>,
    pub retries: Option<u32>,
    pub start_period: Option<u32>,
}

const ALLOWED_RESTART: &[&str] = &["no", "always", "unless-stopped", "on-failure"];

/// Whether `restart` is a policy compose takes: a plain name, or `on-failure:N`
/// with a retry count of 1 to 100. The count is digits only, so nothing but a
/// number reaches the rendered file.
pub fn valid_restart(restart: &str) -> bool {
    if ALLOWED_RESTART.contains(&restart) {
        return true;
    }
    let Some(count) = restart.strip_prefix("on-failure:") else {
        return false;
    };
    if count.is_empty() || count.len() > 3 || !count.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    matches!(count.parse::<u32>(), Ok(1..=100))
}
const ALLOWED_PULL_POLICY: &[&str] = &["always", "never", "missing", "build"];

/// Validate a deploy spec against the host's roots. Returns a client-safe error
/// message describing the first offending field, or `Ok`.
pub fn validate_spec(spec: &DeploySpec, config: &Config) -> Result<(), String> {
    if !valid_project(&spec.project) {
        return Err("project name must be 1-64 chars of [a-z0-9-]".into());
    }
    if spec.services.is_empty() {
        return Err("at least one service is required".into());
    }
    let mut seen = std::collections::HashSet::new();
    for service in &spec.services {
        if !valid_name(&service.name) {
            return Err(format!("invalid service name: {}", service.name));
        }
        if !seen.insert(service.name.as_str()) {
            return Err(format!("duplicate service name: {}", service.name));
        }
        if !valid_image(&service.image) {
            return Err(format!("invalid image reference for {}", service.name));
        }
        for (key, value) in &service.env {
            if !valid_env_key(key) {
                return Err(format!("invalid env key: {key}"));
            }
            if has_control(value) {
                return Err(format!("env value for {key} contains a control character"));
            }
        }
        for (key, value) in &service.labels {
            if !valid_label_key(key) {
                return Err(format!("invalid label key: {key}"));
            }
            if has_control(value) {
                return Err(format!(
                    "label value for {key} contains a control character"
                ));
            }
        }
        for arg in service.command.iter().chain(service.entrypoint.iter()) {
            if has_control(arg) {
                return Err("command arguments must not contain control characters".into());
            }
        }
        if let Some(restart) = &service.restart {
            if !valid_restart(restart) {
                return Err(format!("invalid restart policy: {restart}"));
            }
        }
        if let Some(policy) = &service.pull_policy {
            if !ALLOWED_PULL_POLICY.contains(&policy.as_str()) {
                return Err(format!("invalid pull policy: {policy}"));
            }
        }
        for port in &service.ports {
            if let Some(ip) = &port.host_ip {
                if ip.parse::<std::net::IpAddr>().is_err() {
                    return Err(format!("invalid host address for {}: {ip}", service.name));
                }
            }
        }
        for net in &service.networks {
            if !valid_name(net) {
                return Err(format!("invalid network name: {net}"));
            }
        }
        if !service.aliases.is_empty() && service.networks.is_empty() {
            return Err(format!(
                "aliases for {} need a network to answer on",
                service.name
            ));
        }
        for alias in &service.aliases {
            if !valid_name(alias) {
                return Err(format!("invalid network alias: {alias}"));
            }
        }
        if service.tmpfs.len() > MAX_TMPFS {
            return Err(format!("too many temporary folders for {}", service.name));
        }
        for (index, path) in service.tmpfs.iter().enumerate() {
            if !valid_tmpfs(path)
                || service.tmpfs[..index].contains(path)
                || service.volumes.iter().any(|volume| &volume.target == path)
            {
                return Err(format!("invalid temporary folder for {}", service.name));
            }
        }
        for (net, aliases) in &service.network_aliases {
            if !service.networks.contains(net) {
                return Err(format!(
                    "aliases for {} on {net} need it to join {net}",
                    service.name
                ));
            }
            // Never on a network of Polaris's own - the proxy network, the stack's,
            // an environment's - where Polaris's containers resolve names: a name
            // somebody chose must not answer a lookup the dashboard or the edge
            // makes. A names network carries nothing else, so it may.
            if net.to_ascii_lowercase().starts_with("polaris") && !networks::is_names_network(net) {
                return Err(format!(
                    "aliases for {} cannot go on {net}, a network Polaris's own containers use",
                    service.name
                ));
            }
            if aliases.len() > MAX_NETWORK_ALIASES {
                return Err(format!("too many aliases for {} on {net}", service.name));
            }
            for alias in aliases {
                let valid = if networks::is_names_network(net) {
                    valid_dns_name(alias)
                } else {
                    valid_name(alias)
                };
                if !valid {
                    return Err(format!("invalid network alias: {alias}"));
                }
            }
        }
        if service.fenced {
            validate_fenced(spec, service)?;
        } else if !service.fence_allow.is_empty() {
            return Err(format!(
                "{} has no fence to make an exception in",
                service.name
            ));
        }
        if service.network_mode.as_deref() == Some(HOST_NETWORK) {
            validate_host_network(service)?;
        } else if let Some(mode) = &service.network_mode {
            let sibling = mode.strip_prefix("service:").unwrap_or("");
            let known = spec
                .services
                .iter()
                .any(|other| other.name == sibling && other.name != service.name);
            if !known {
                return Err(format!(
                    "{} can only share the network of another service of this deploy",
                    service.name
                ));
            }
            if !service.networks.is_empty()
                || !service.ports.is_empty()
                || !service.aliases.is_empty()
                || !service.network_aliases.is_empty()
                || !service.extra_hosts.is_empty()
            {
                return Err(format!(
                    "{} shares another service's network and cannot have networks, ports or names of its own",
                    service.name
                ));
            }
        }
        for dep in &service.depends_on {
            if !valid_name(dep) {
                return Err(format!("invalid depends_on: {dep}"));
            }
        }
        for volume in &service.volumes {
            validate_volume(volume, config)?;
        }
        service_files::validate(&service.files)?;
        for file in &service.files {
            if service.volumes.iter().any(|v| v.target == file.path) {
                return Err(format!(
                    "{} is already a volume of {}",
                    file.path, service.name
                ));
            }
        }
        if let Some(health) = &service.healthcheck {
            if health.test.is_empty() {
                return Err("healthcheck test must not be empty".into());
            }
            for part in &health.test {
                if has_control(part) {
                    return Err("healthcheck test contains a control character".into());
                }
            }
        }
        if let Some(cpus) = service.cpus {
            if !cpus.is_finite() || !CPU_LIMIT_RANGE.contains(&cpus) {
                return Err(format!(
                    "cpu limit for {} must be between 0.05 and 256",
                    service.name
                ));
            }
        }
        // Weights may only ever lower a container's standing, never raise it.
        if service
            .cpu_shares
            .is_some_and(|shares| !(2..=1024).contains(&shares))
            || service
                .blkio_weight
                .is_some_and(|weight| !(10..=500).contains(&weight))
            || service.oom_score_adj.is_some_and(|score| score > 1000)
        {
            return Err(format!(
                "resource weights for {} are out of range",
                service.name
            ));
        }
        if let Some(GpuCount::Count(count)) = service.gpus {
            if count == 0 || count > MAX_GPU_COUNT {
                return Err(format!(
                    "gpu count for {} must be between 1 and {MAX_GPU_COUNT}",
                    service.name
                ));
            }
        }
        validate_devices(service)?;
        if let Some(memory) = service.memory_mb {
            if !MEMORY_LIMIT_RANGE.contains(&memory) {
                return Err(format!(
                    "memory limit for {} must be between 16 and 4194304 MB",
                    service.name
                ));
            }
        }
    }
    for net in &spec.networks {
        if !valid_name(net) {
            return Err(format!("invalid network name: {net}"));
        }
    }
    for vol in spec.volumes.iter().chain(spec.external_volumes.iter()) {
        if !valid_name(vol) {
            return Err(format!("invalid volume name: {vol}"));
        }
    }
    if spec
        .external_volumes
        .iter()
        .any(|vol| spec.volumes.contains(vol))
    {
        return Err("a volume cannot be both owned and external".into());
    }
    Ok(())
}

/// The device nodes and groups of one service: only the allow-listed nodes, each
/// once, and groups only beside them.
/// The network mode that shares the host's network stack.
pub const HOST_NETWORK: &str = "host";

/// The repository Polaris's Matter bridge is published under. The only image
/// that may run on the host's network.
pub const MATTER_BRIDGE_REPOSITORY: &str = "ghcr.io/fjrg2007/polaris-matter-bridge";

/// Whether `image` is `ghcr.io/fjrg2007/polaris-matter-bridge:<tag>` exactly: a
/// plain tag, no digest, no other registry, no path tricks.
pub fn is_matter_bridge_image(image: &str) -> bool {
    match image
        .strip_prefix(MATTER_BRIDGE_REPOSITORY)
        .and_then(|rest| rest.strip_prefix(':'))
    {
        Some(tag) => {
            !tag.is_empty()
                && tag.len() <= 64
                && tag
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        }
        None => false,
    }
}

/// The one service that may share the host's network, and only in this shape:
/// the Matter bridge, with nothing published, no network, name or host entry of
/// its own, no command or entrypoint override, no device, and only named volumes.
fn validate_host_network(service: &ServiceSpec) -> Result<(), String> {
    if !is_matter_bridge_image(&service.image) {
        return Err(format!(
            "{} cannot share the host's network: only Polaris's Matter bridge may",
            service.name
        ));
    }
    let bare = service.networks.is_empty()
        && service.ports.is_empty()
        && service.aliases.is_empty()
        && service.network_aliases.is_empty()
        && service.extra_hosts.is_empty()
        && service.command.is_empty()
        && service.entrypoint.is_empty()
        && service.devices.is_empty()
        && service.group_add.is_empty()
        && service.gpus.is_none()
        && service.depends_on.is_empty();
    if !bare {
        return Err(format!(
            "{} shares the host's network and cannot have networks, ports, names, devices or overrides of its own",
            service.name
        ));
    }
    if service.volumes.iter().any(|volume| volume.kind != "volume") {
        return Err(format!(
            "{} shares the host's network and can only mount named volumes",
            service.name
        ));
    }
    Ok(())
}

/// Whether any service of the spec shares the host's network.
pub fn uses_host_network(spec: &DeploySpec) -> bool {
    spec.services
        .iter()
        .any(|service| service.network_mode.as_deref() == Some(HOST_NETWORK))
}

/// Whether `docker image inspect`'s `RepoDigests` (a JSON array) holds a digest of
/// the Matter bridge's repository. Pure so it can be tested.
pub fn has_bridge_repo_digest(raw: &[u8]) -> bool {
    let Ok(serde_json::Value::Array(items)) = serde_json::from_slice::<serde_json::Value>(raw)
    else {
        return false;
    };
    let prefix = format!("{MATTER_BRIDGE_REPOSITORY}@sha256:");
    items
        .iter()
        .filter_map(|item| item.as_str())
        .any(|digest| digest.starts_with(&prefix))
}

/// Pull each host-network service's image and refuse it unless the registry
/// itself vouches for it (a `RepoDigests` entry). Blocking; the pull's output is
/// discarded. Called before compose runs, so an image that only claims the name
/// never starts on the host's network.
pub fn verify_host_network_image(spec: &DeploySpec) -> Result<(), String> {
    for service in spec
        .services
        .iter()
        .filter(|service| service.network_mode.as_deref() == Some(HOST_NETWORK))
    {
        let pulled = Command::new("docker")
            .arg("pull")
            .arg("--quiet")
            .arg(&service.image)
            .stdin(Stdio::null())
            .output()
            .map_err(|_| "could not pull the Matter bridge image".to_string())?;
        if !pulled.status.success() {
            return Err("could not pull the Matter bridge image".into());
        }
        let inspected = Command::new("docker")
            .arg("image")
            .arg("inspect")
            .arg(&service.image)
            .arg("--format")
            .arg("{{json .RepoDigests}}")
            .stdin(Stdio::null())
            .output()
            .map_err(|_| "could not inspect the Matter bridge image".to_string())?;
        if !inspected.status.success() || !has_bridge_repo_digest(&inspected.stdout) {
            return Err(format!(
                "{} is not the registry's Matter bridge image, so it cannot share the host's network",
                service.name
            ));
        }
    }
    Ok(())
}
/// A fenced service is a job runner and nothing else: capped, publishing nothing,
/// mounting nothing and on no network but its own project's.
fn validate_fenced(spec: &DeploySpec, service: &ServiceSpec) -> Result<(), String> {
    let bare = service.network_mode.is_none()
        && service.networks.is_empty()
        && service.ports.is_empty()
        && service.volumes.is_empty()
        // A name the fenced job's public resolvers cannot answer, and only for
        // an address the fence lets through.
        && service.extra_hosts.iter().all(|entry| {
            entry.split_once(':').is_some_and(|(_, address)| {
                service
                    .fence_allow
                    .iter()
                    .any(|allowed| allowed.to_string() == address)
            })
        })
        && service.devices.is_empty()
        && service.gpus.is_none();
    let fence = format!("{}-fence", service.name);
    if !bare || spec.services.iter().any(|other| other.name == fence) {
        return Err(format!(
            "{} is fenced: it cannot have networks, ports, volumes, devices or a sibling named {fence}",
            service.name
        ));
    }
    // Private addresses only, and never link-local, where cloud metadata lives.
    let allowable = |a: &std::net::Ipv4Addr| {
        let [first, second, ..] = a.octets();
        a.is_private() || (first == 100 && (64..128).contains(&second))
    };
    if service.fence_allow.len() > MAX_FENCE_ALLOW || !service.fence_allow.iter().all(allowable) {
        return Err(format!(
            "{} may only let private addresses through, at most {MAX_FENCE_ALLOW}",
            service.name
        ));
    }
    if service.cpus.is_none() || service.memory_mb.is_none() {
        return Err(format!(
            "{} is fenced and needs cpu and memory limits",
            service.name
        ));
    }
    Ok(())
}

/// The fence container, sharing the runner's network namespace and exiting once
/// its routes are in place.
fn fence_service(runner: &str, allow: &[std::net::Ipv4Addr]) -> String {
    // The exceptions go in before the attached network's route is dropped, while
    // the gateway they go through is still a valid next hop.
    let mut full = String::new();
    if !allow.is_empty() {
        full.push_str("gw=$(ip -4 route show default | cut -d' ' -f3); ");
        for address in allow {
            full.push_str(&format!("ip route add {address}/32 via \"$gw\"; "));
        }
    }
    full.push_str(FENCE_SCRIPT);
    // `$$` is compose's spelling of a literal `$`.
    let script = yaml_quote(&full.replace('$', "$$"));
    format!(
        "  {runner}-fence:\n    image: \"{FENCE_IMAGE}\"\n    network_mode: \"service:{runner}\"\n    restart: \"no\"\n    cap_drop: [\"ALL\"]\n    cap_add: [\"NET_ADMIN\"]\n    command: [\"sh\", \"-c\", {script}]\n    depends_on:\n      - {runner}\n{LOGGING}"
    )
}

fn validate_devices(service: &ServiceSpec) -> Result<(), String> {
    if service.devices.len() > MAX_DEVICES {
        return Err(format!("too many devices for {}", service.name));
    }
    let mut seen = std::collections::HashSet::new();
    for device in &service.devices {
        if !valid_device(device) {
            return Err(format!(
                "device for {} must be /dev/dri, a render node under it, or /dev/kfd",
                service.name
            ));
        }
        if !seen.insert(device.as_str()) {
            return Err(format!("duplicate device for {}: {device}", service.name));
        }
    }
    if !service.group_add.is_empty() && service.devices.is_empty() {
        return Err(format!(
            "groups for {} are only given beside a device",
            service.name
        ));
    }
    if service.group_add.len() > MAX_GROUPS {
        return Err(format!("too many groups for {}", service.name));
    }
    for group in &service.group_add {
        if *group == 0 || *group > 65_535 {
            return Err(format!(
                "group for {} must be between 1 and 65535",
                service.name
            ));
        }
    }
    Ok(())
}

fn validate_volume(volume: &VolumeSpec, config: &Config) -> Result<(), String> {
    if has_control(&volume.target) || !volume.target.starts_with('/') {
        return Err("volume target must be an absolute path with no control chars".into());
    }
    match volume.kind.as_str() {
        "volume" => {
            if !valid_name(&volume.source) {
                return Err(format!("invalid named volume: {}", volume.source));
            }
            Ok(())
        }
        "bind" => {
            // A bind source is a path confined under the volume root - never an
            // arbitrary host path. resolve_within rejects `..`, absolute, and
            // symlink escapes.
            match security::resolve_within(&config.volume_root, &volume.source) {
                Ok(_) => Ok(()),
                Err(PathError::Nul) => Err("bind source contains a NUL byte".into()),
                Err(PathError::Escape) => Err("bind source escapes the volume root".into()),
            }
        }
        "nas" => {
            // Like "bind", but confined under the mount root, where storage
            // connections are mounted (`<mount_root>/<connectionId>/...`). Same
            // confinement guarantee: never an arbitrary host path. The files of
            // every service live there too, and belong to no share.
            if service_files::is_reserved(&volume.source) {
                return Err("nas source belongs to Polaris".into());
            }
            match security::resolve_within(&config.mount_root, &volume.source) {
                Ok(_) => Ok(()),
                Err(PathError::Nul) => Err("nas source contains a NUL byte".into()),
                Err(PathError::Escape) => Err("nas source escapes the mount root".into()),
            }
        }
        other => Err(format!("invalid volume kind: {other}")),
    }
}

/// The `deploy:` block of a service: swarm's replica count and start-first update,
/// and the resource limits - which plain compose reads from the same place, so one
/// block serves both engines. Empty when none of them applies, which is what plain
/// compose deploys have always rendered. The same shape as the dashboard's own
/// renderer for remote servers.
fn deploy_block(service: &ServiceSpec) -> String {
    let replicas = service.replicas;
    let rolling_update = service.rolling_update;
    let replicated = replicas.is_some_and(|count| count > 1);
    let limited = service.cpus.is_some() || service.memory_mb.is_some();
    if !replicated && !rolling_update && !limited && service.gpus.is_none() {
        return String::new();
    }
    let mut out = String::from("    deploy:\n");
    if replicated || rolling_update {
        out.push_str(&format!(
            "      mode: replicated\n      replicas: {}\n",
            if replicated { replicas.unwrap_or(1) } else { 1 }
        ));
    }
    if limited {
        out.push_str("      resources:\n        limits:\n");
        if let Some(cpus) = service.cpus {
            // Validated finite and in range; written as a quoted decimal.
            out.push_str(&format!(
                "          cpus: \"{}\"\n",
                (cpus * 100.0).round() / 100.0
            ));
        }
        if let Some(memory) = service.memory_mb {
            out.push_str(&format!("          memory: {memory}M\n"));
        }
        if service.fenced {
            out.push_str(&format!("          pids: {FENCED_PIDS}\n"));
        }
    }
    if let Some(gpus) = service.gpus {
        if !limited {
            out.push_str("      resources:\n");
        }
        out.push_str(&gpu_reservation(gpus));
    }
    if rolling_update {
        out.push_str(
            "      update_config:\n        order: start-first\n        failure_action: rollback\n        monitor: 30s\n      rollback_config:\n        order: start-first\n",
        );
    }
    out
}

/// The device reservation for NVIDIA cards, under `deploy:`. Compose reads it
/// from here on plain compose (a swarm stack has no device requests) and hands the engine a device
/// request for the `nvidia` driver. Joins a `resources:` key already written for
/// the limits, so the block stays one mapping.
fn gpu_reservation(gpus: GpuCount) -> String {
    let count = match gpus {
        GpuCount::All(_) => "all".to_string(),
        GpuCount::Count(count) => count.to_string(),
    };
    format!(
        "        reservations:\n          devices:\n            - driver: nvidia\n              count: {count}\n              capabilities: [\"gpu\"]\n"
    )
}

/// How much of its output a container may keep on disk: 100 MB, the oldest going
/// first. The dashboard renders the same lines (`LOGGING_LINES` in
/// `packages/deploy/src/compose-spec.ts`).
const LOGGING: &str = "    logging:
      driver: \"json-file\"
      options:
        max-size: \"20m\"
        max-file: \"5\"
";

/// Render a validated spec into a compose file. Every string is emitted as a
/// double-quoted YAML scalar, so a value can never break out of its field. Only
/// call after `validate_spec` has succeeded.
pub fn render_compose(spec: &DeploySpec, config: &Config) -> String {
    render_compose_on(spec, config, None)
}

/// Whether compose will make the project a default network: a service that names
/// no network joins it, and so does one that asks for it.
pub fn uses_default_network(spec: &DeploySpec) -> bool {
    spec.services.iter().any(|service| {
        service.network_mode.is_none()
            && (service.networks.is_empty()
                || service.networks.iter().any(|name| name == "default"))
    })
}

/// The same file, with the range its default network takes when the engine has
/// none left to give (see `networks::default_subnet`).
pub fn render_compose_on(
    spec: &DeploySpec,
    config: &Config,
    default_subnet: Option<&str>,
) -> String {
    let mut out = String::from("services:\n");
    for service in &spec.services {
        out.push_str(&format!("  {}:\n", service.name));
        out.push_str(&format!("    image: {}\n", yaml_quote(&service.image)));
        out.push_str(&format!(
            "    container_name: {}\n",
            yaml_quote(&service.name)
        ));
        if let Some(mode) = &service.network_mode {
            out.push_str(&format!("    network_mode: {}\n", yaml_quote(mode)));
        }
        if let Some(policy) = &service.pull_policy {
            out.push_str(&format!("    pull_policy: {}\n", yaml_quote(policy)));
        }
        if let Some(restart) = &service.restart {
            out.push_str(&format!("    restart: {}\n", yaml_quote(restart)));
        }
        if service.read_only {
            out.push_str("    read_only: true\n");
        }
        out.push_str(LOGGING);
        if !service.env.is_empty() {
            out.push_str("    environment:\n");
            for (key, value) in &service.env {
                out.push_str(&format!(
                    "      - {}\n",
                    yaml_quote(&format!("{key}={value}"))
                ));
            }
        }
        if !service.ports.is_empty() {
            out.push_str("    ports:\n");
            for port in &service.ports {
                // Absent means TCP, which compose also assumes; a Bedrock game
                // server is the case that is UDP, and published as TCP it answers
                // nothing at all.
                let suffix = match port.protocol.as_deref() {
                    Some("udp") => "/udp",
                    _ => "",
                };
                // An IPv6 address is bracketed, or compose reads its colons as the
                // separators between the host and container ports.
                let bind = match port.host_ip.as_deref().map(str::parse::<std::net::IpAddr>) {
                    Some(Ok(std::net::IpAddr::V4(ip))) => format!("{ip}:"),
                    Some(Ok(std::net::IpAddr::V6(ip))) => format!("[{ip}]:"),
                    _ => String::new(),
                };
                out.push_str(&format!(
                    "      - {}\n",
                    yaml_quote(&format!("{bind}{}:{}{}", port.host, port.container, suffix))
                ));
            }
        }
        if !service.volumes.is_empty() || !service.files.is_empty() || !service.tmpfs.is_empty() {
            out.push_str("    volumes:\n");
            // The long form, which swarm takes too: it ignores a `tmpfs:` key.
            for path in &service.tmpfs {
                out.push_str(&format!(
                    "      - type: tmpfs\n        target: {}\n",
                    yaml_quote(path)
                ));
            }
            for volume in &service.volumes {
                let source = match volume.kind.as_str() {
                    "bind" => config
                        .volume_root
                        .join(&volume.source)
                        .to_string_lossy()
                        .into_owned(),
                    "nas" => config
                        .mount_root
                        .join(&volume.source)
                        .to_string_lossy()
                        .into_owned(),
                    _ => volume.source.clone(),
                };
                out.push_str(&format!(
                    "      - {}\n",
                    yaml_quote(&format!("{}:{}", source, volume.target))
                ));
            }
            for file in &service.files {
                let source = service_files::dir(&config.mount_root, &spec.project).join(&file.id);
                out.push_str(&format!(
                    "      - {}\n",
                    yaml_quote(&format!("{}:{}:ro", source.to_string_lossy(), file.path))
                ));
            }
        }
        if !service.labels.is_empty() {
            out.push_str("    labels:\n");
            for (key, value) in &service.labels {
                out.push_str(&format!(
                    "      - {}\n",
                    yaml_quote(&format!("{key}={value}"))
                ));
            }
        }
        if !service.networks.is_empty() {
            out.push_str("    networks:\n");
            if service.aliases.is_empty() && service.network_aliases.is_empty() {
                for net in &service.networks {
                    out.push_str(&format!("      - {net}\n"));
                }
            } else {
                // The mapping form, which is the only one that can carry aliases.
                // The shared ones go on every network, since whoever reaches the
                // service by name may be on any of them; a network's own only on it.
                for net in &service.networks {
                    let own = service.network_aliases.get(net);
                    let names: Vec<&String> = service
                        .aliases
                        .iter()
                        .chain(own.into_iter().flatten())
                        .collect();
                    if names.is_empty() {
                        out.push_str(&format!("      {net}: {{}}\n"));
                        continue;
                    }
                    out.push_str(&format!("      {net}:\n        aliases:\n"));
                    for alias in names {
                        out.push_str(&format!("          - {}\n", yaml_quote(alias)));
                    }
                }
            }
        }
        if !service.extra_hosts.is_empty() {
            out.push_str("    extra_hosts:\n");
            for entry in &service.extra_hosts {
                out.push_str(&format!("      - {}\n", yaml_quote(entry)));
            }
        }
        // The node keeps its own path inside the container, where the Vulkan
        // and ROCm loaders look for it. The same lines as the dashboard's
        // renderer for remote servers (`packages/deploy/src/compose-spec.ts`).
        if !service.devices.is_empty() {
            out.push_str("    devices:\n");
            for device in &service.devices {
                out.push_str(&format!(
                    "      - {}\n",
                    yaml_quote(&format!("{device}:{device}"))
                ));
            }
        }
        if !service.group_add.is_empty() {
            out.push_str("    group_add:\n");
            for group in &service.group_add {
                out.push_str(&format!("      - \"{group}\"\n"));
            }
        }
        if !service.depends_on.is_empty() {
            out.push_str("    depends_on:\n");
            for dep in &service.depends_on {
                out.push_str(&format!("      - {dep}\n"));
            }
        }
        if !service.entrypoint.is_empty() {
            let parts: Vec<String> = service.entrypoint.iter().map(|c| yaml_quote(c)).collect();
            out.push_str(&format!("    entrypoint: [{}]\n", parts.join(", ")));
        }
        if !service.command.is_empty() {
            let parts: Vec<String> = service.command.iter().map(|c| yaml_quote(c)).collect();
            out.push_str(&format!("    command: [{}]\n", parts.join(", ")));
        }
        if let Some(health) = &service.healthcheck {
            out.push_str("    healthcheck:\n");
            let test: Vec<String> = health.test.iter().map(|t| yaml_quote(t)).collect();
            out.push_str(&format!("      test: [{}]\n", test.join(", ")));
            if let Some(interval) = health.interval {
                out.push_str(&format!("      interval: {interval}s\n"));
            }
            if let Some(retries) = health.retries {
                out.push_str(&format!("      retries: {retries}\n"));
            }
            if let Some(start) = health.start_period {
                out.push_str(&format!("      start_period: {start}s\n"));
            }
        }
        if service.fenced {
            // No raw sockets to step around the routes with, and public
            // resolvers: the machine's own is usually an address on the LAN.
            out.push_str("    cap_drop: [\"NET_RAW\"]\n");
            out.push_str("    dns: [\"1.1.1.1\", \"9.9.9.9\"]\n");
            out.push_str("    sysctls:\n      - net.ipv6.conf.all.disable_ipv6=1\n");
            // The fence removes the route back to the gateway, so with source
            // checks on the kernel drops the gateway's ARP requests and every
            // quiet connection dies within seconds (BUG-0564).
            for scope in ["all", "default"] {
                out.push_str(&format!("      - net.ipv4.conf.{scope}.rp_filter=0\n"));
            }
            // The engine's own bridge: a network per job would take one of the
            // few address ranges the apps here need, and the fence cuts it off
            // from everything on this one anyway.
            out.push_str("    network_mode: \"bridge\"\n");
        }
        out.push_str(&deploy_block(service));
        if let Some(shares) = service.cpu_shares {
            out.push_str(&format!("    cpu_shares: {shares}\n"));
        }
        if let Some(weight) = service.blkio_weight {
            out.push_str(&format!("    blkio_config:\n      weight: {weight}\n"));
        }
        if let Some(score) = service.oom_score_adj {
            out.push_str(&format!("    oom_score_adj: {score}\n"));
        }
        if service.fenced {
            out.push_str(&fence_service(&service.name, &service.fence_allow));
        }
    }
    if !spec.networks.is_empty() || default_subnet.is_some() {
        out.push_str("networks:\n");
        if let Some(subnet) = default_subnet {
            out.push_str(&networks::default_network_lines(subnet));
        }
        for net in &spec.networks {
            out.push_str(&format!("  {net}:\n    external: true\n"));
        }
    }
    if !spec.volumes.is_empty() || !spec.external_volumes.is_empty() {
        out.push_str("volumes:\n");
        for vol in &spec.volumes {
            out.push_str(&format!("  {vol}:\n"));
        }
        for vol in &spec.external_volumes {
            out.push_str(&format!("  {vol}:\n    external: true\n"));
        }
    }
    out
}

/// Double-quote a string as a YAML scalar, escaping backslash and quote. Callers
/// have already rejected control characters, so no further escaping is needed.
fn yaml_quote(value: &str) -> String {
    let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

// --- charset validators -----------------------------------------------------

pub fn valid_project(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && name.bytes().next().is_some_and(|b| b != b'-')
}

/// The most aliases one service may answer to on one network.
const MAX_NETWORK_ALIASES: usize = 32;

/// A DNS name as a private name must be: dot-separated labels of lowercase
/// letters, digits and inner hyphens, each 1-63 long, 253 in all.
pub fn valid_dns_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 253
        && name.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

/// Docker object name: starts alphanumeric, then `[a-z0-9_.-]`, max 64.
pub fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    name.len() <= 64 && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
}

pub fn valid_image(image: &str) -> bool {
    !image.is_empty()
        && image.len() <= 256
        && image.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'/' | b':' | b'@' | b'-')
        })
}

fn valid_env_key(key: &str) -> bool {
    let mut chars = key.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    !key.is_empty() && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn valid_label_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 256
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn has_control(value: &str) -> bool {
    value.bytes().any(|b| b < 0x20 || b == 0x7f)
}

// --- process streaming ------------------------------------------------------

/// Reaps the child when the streaming reader is dropped, so a client that
/// disconnects early does not leave a zombie.
struct ChildGuard(Child);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A `Read` that yields the merged stdout+stderr of a child process, chunk by
/// chunk, and ends (EOF) once the process closes both streams.
struct ChildReader {
    rx: mpsc::Receiver<Vec<u8>>,
    leftover: Vec<u8>,
    pos: usize,
    child: ChildGuard,
    finished: bool,
    // Emit a non-zero-exit trailer for diagnostic streams (build/compose/pull), but
    // never for binary-safe reads (fs read/cat) where it would corrupt the bytes.
    emit_exit: bool,
}

impl Read for ChildReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            if self.pos < self.leftover.len() {
                let n = (self.leftover.len() - self.pos).min(buf.len());
                buf[..n].copy_from_slice(&self.leftover[self.pos..self.pos + n]);
                self.pos += n;
                return Ok(n);
            }
            match self.rx.recv() {
                Ok(chunk) => {
                    self.leftover = chunk;
                    self.pos = 0;
                }
                // All senders dropped: the process has exited and its pipes closed.
                Err(_) => {
                    if self.finished {
                        return Ok(0);
                    }
                    self.finished = true;
                    if !self.emit_exit {
                        return Ok(0);
                    }
                    // Surface a non-zero exit as a trailer line the client parses, so a
                    // failed build/compose is never a silent success on a streamed 200.
                    let code = self
                        .child
                        .0
                        .wait()
                        .ok()
                        .and_then(|s| s.code())
                        .unwrap_or(-1);
                    if code != 0 {
                        self.leftover = format!("\n[polaris:exit:{code}]\n").into_bytes();
                        self.pos = 0;
                    } else {
                        return Ok(0);
                    }
                }
            }
        }
    }
}

/// Spawn `cmd`, streaming its merged stdout+stderr. stdin is whatever the caller
/// configured (default null); stdout/stderr are captured here.
fn stream_command(cmd: Command) -> io::Result<Box<dyn Read + Send>> {
    stream_command_ext(cmd, true)
}

/// Spawn `cmd` streaming stdout, optionally merging stderr. Reads (e.g. `cat` of a
/// binary file) drop stderr so diagnostics never corrupt the byte stream; other
/// commands merge it so the caller sees errors inline.
fn stream_command_ext(mut cmd: Command, merge_stderr: bool) -> io::Result<Box<dyn Read + Send>> {
    cmd.stdout(Stdio::piped());
    cmd.stderr(if merge_stderr {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    let mut child = cmd.spawn()?;
    let stdout = child.stdout.take().expect("stdout piped");
    let (tx, rx) = mpsc::channel();
    if merge_stderr {
        if let Some(stderr) = child.stderr.take() {
            let tx_err = tx.clone();
            thread::spawn(move || pump(stderr, tx_err));
        }
    }
    thread::spawn(move || pump(stdout, tx));
    Ok(Box::new(ChildReader {
        rx,
        leftover: Vec::new(),
        pos: 0,
        child: ChildGuard(child),
        finished: false,
        emit_exit: merge_stderr,
    }))
}

/// Run `docker exec` inside a container and stream the result. For a read (binary
/// safe) pass `merge_stderr = false`; for a command whose diagnostics matter pass
/// true. `stdin` supplies the exec's stdin (e.g. file content to write).
pub fn exec_run(
    container: &str,
    argv: &[String],
    stdin: Option<std::fs::File>,
    merge_stderr: bool,
) -> io::Result<Box<dyn Read + Send>> {
    let mut cmd = Command::new("docker");
    cmd.arg("exec");
    if stdin.is_some() {
        cmd.arg("-i");
    }
    cmd.arg(container);
    for arg in argv {
        cmd.arg(arg);
    }
    match stdin {
        Some(file) => {
            cmd.stdin(Stdio::from(file));
        }
        None => {
            cmd.stdin(Stdio::null());
        }
    }
    stream_command_ext(cmd, merge_stderr)
}

/// Whether a container is running right now.
///
/// Read from the daemon rather than remembered: what a container is doing is not
/// something a control plane can know from what it last asked for, and the whole
/// point of the caller below is that the two disagree.
pub fn container_running(container: &str) -> bool {
    let output = Command::new("docker")
        .arg("inspect")
        .arg("-f")
        .arg("{{.State.Running}}")
        .arg(container)
        .stdin(Stdio::null())
        .output();
    match output {
        Ok(result) if result.status.success() => {
            String::from_utf8_lossy(&result.stdout).trim() == "true"
        }
        _ => false,
    }
}

/// The image a container was made from, which is the one image guaranteed to
/// exist on this machine that can read that container's files.
fn container_image(container: &str) -> io::Result<String> {
    let output = Command::new("docker")
        .arg("inspect")
        .arg("-f")
        .arg("{{.Config.Image}}")
        .arg(container)
        .stdin(Stdio::null())
        .output()?;
    if !output.status.success() {
        return Err(io::Error::other("container inspect failed"));
    }
    let image = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if image.is_empty() {
        return Err(io::Error::other("container reports no image"));
    }
    Ok(image)
}

/// Run a read-only command against the files of a container that is NOT running.
///
/// `docker exec` needs a process to enter, so a stopped container has nothing to
/// read - which is exactly when somebody wants to look: a world that will not
/// load, a config that killed the process on boot, a server switched off on
/// purpose while its files are edited. The files are still there, in the volumes
/// the container mounts, so this borrows them: a throwaway container from the
/// stopped one's own image, with its volumes attached and the command run inside.
///
/// Its own image rather than a fixed helper one, because that image is on this
/// machine by definition - a helper would have to be pulled, and a machine with
/// no network would be a machine where a stopped server's files became
/// unreachable. Networking is off and the container removes itself; it exists for
/// as long as `ls` takes.
pub fn exec_stopped(
    container: &str,
    argv: &[String],
    stdin: Option<std::fs::File>,
    merge_stderr: bool,
) -> io::Result<Box<dyn Read + Send>> {
    let image = container_image(container)?;
    let (program, rest) = argv
        .split_first()
        .ok_or_else(|| io::Error::other("empty argv"))?;

    let mut cmd = Command::new("docker");
    cmd.arg("run").arg("--rm");
    if stdin.is_some() {
        cmd.arg("-i");
    }
    cmd.arg("--network")
        .arg("none")
        .arg("--volumes-from")
        .arg(container)
        .arg("--entrypoint")
        .arg(program)
        .arg(&image);
    for arg in rest {
        cmd.arg(arg);
    }
    match stdin {
        Some(file) => {
            cmd.stdin(Stdio::from(file));
        }
        None => {
            cmd.stdin(Stdio::null());
        }
    }
    stream_command_ext(cmd, merge_stderr)
}

/// Run one command against a container's files and wait for what it did.
///
/// The same two worlds `exec_stopped` explains - a running container is entered,
/// a stopped one has its volumes borrowed by a throwaway container from its own
/// image - but waited for and answered with an exit status rather than streamed.
/// That is the difference between reading a file and changing one: a listing that
/// comes back empty is an answer in itself, while a folder that was not created
/// has to say why, in words the person who pressed the button can act on.
///
/// The argv is built by the caller in this crate and never by whoever asked over
/// the wire - see `deploy_fs_mutate`, which is the only caller.
pub fn run_against_files(container: &str, argv: &[String]) -> io::Result<(i32, String)> {
    let (program, rest) = argv
        .split_first()
        .ok_or_else(|| io::Error::other("empty argv"))?;

    let mut cmd = Command::new("docker");
    if container_running(container) {
        cmd.arg("exec").arg(container).arg(program);
    } else {
        let image = container_image(container)?;
        cmd.arg("run")
            .arg("--rm")
            .arg("--network")
            .arg("none")
            .arg("--volumes-from")
            .arg(container)
            .arg("--entrypoint")
            .arg(program)
            .arg(&image);
    }
    for arg in rest {
        cmd.arg(arg);
    }
    cmd.stdin(Stdio::null());
    let output = cmd.output()?;
    // Both streams: the reason a rename was refused is on stderr, and it is the
    // whole of what the answer is for.
    let mut said = String::from_utf8_lossy(&output.stdout).into_owned();
    said.push_str(&String::from_utf8_lossy(&output.stderr));
    Ok((output.status.code().unwrap_or(-1), said))
}

fn pump<R: Read>(mut reader: R, tx: mpsc::Sender<Vec<u8>>) {
    let mut buf = [0u8; 8192];
    loop {
        match reader.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        }
    }
}

/// The share mount points the "nas" volumes of a spec live on: the first
/// component of each source under the mount root, which is where a storage
/// connection is mounted (`<mount_root>/<connectionId>`), once each.
pub fn nas_mount_points(spec: &DeploySpec, config: &Config) -> Vec<std::path::PathBuf> {
    let mut points: Vec<std::path::PathBuf> = Vec::new();
    for service in &spec.services {
        for volume in service.volumes.iter().filter(|v| v.kind == "nas") {
            let first = std::path::Path::new(&volume.source)
                .components()
                .find_map(|c| match c {
                    std::path::Component::Normal(part) => Some(part.to_owned()),
                    _ => None,
                });
            let Some(first) = first else { continue };
            let point = security::resolve_within(&config.mount_root, &first.to_string_lossy())
                .unwrap_or_else(|_| config.mount_root.join(&first));
            if !points.contains(&point) {
                points.push(point);
            }
        }
    }
    points
}

/// The mount points among `points` that a `/proc/self/mountinfo` table does not
/// list. A "nas" volume bound onto one of these would land on an empty directory
/// of the host's own disk: the engine binds whatever path it is given, and a
/// container that restarts by itself after a reboot does so before anything
/// mounts the share.
pub fn unmounted_points<'a>(
    table: &str,
    points: &'a [std::path::PathBuf],
) -> Vec<&'a std::path::PathBuf> {
    points
        .iter()
        .filter(|point| !crate::handlers::mountinfo_lists(table, &point.to_string_lossy()))
        .collect()
}

/// Write the rendered compose file for `project` under the deploy root and
/// `docker compose up -d`, streaming build/up output. The project directory is
/// confined under the deploy root.
pub fn compose_up(
    config: &Config,
    project: &str,
    compose_yaml: &str,
) -> io::Result<Box<dyn Read + Send>> {
    let dir = project_dir(config, project)?;
    std::fs::create_dir_all(&dir)?;
    let file = dir.join("compose.yml");
    write_private(&file, compose_yaml)?;
    let mut cmd = Command::new("docker");
    cmd.arg("compose")
        .arg("-p")
        .arg(project)
        .arg("-f")
        .arg(&file)
        .arg("up")
        .arg("-d")
        .arg("--remove-orphans")
        .stdin(Stdio::null());
    stream_command(cmd)
}

/// `docker compose down` for a project, streaming output.
pub fn compose_down(config: &Config, project: &str) -> io::Result<Box<dyn Read + Send>> {
    let dir = project_dir(config, project)?;
    let file = dir.join("compose.yml");
    let mut cmd = Command::new("docker");
    cmd.arg("compose")
        .arg("-p")
        .arg(project)
        .arg("-f")
        .arg(&file)
        .arg("down")
        .stdin(Stdio::null());
    Ok(Box::new(service_files::ForgetAfter::new(
        stream_command(cmd)?,
        &config.mount_root,
        project,
    )))
}

/// Write the files a spec's services mount, before anything starts on them.
/// What neither this spec nor the compose file it replaces names is removed: the
/// container still running until compose replaces it keeps its own.
pub fn write_service_files(config: &Config, spec: &DeploySpec) -> io::Result<()> {
    let files: Vec<&FileSpec> = spec.services.iter().flat_map(|s| &s.files).collect();
    let before = project_dir(config, &spec.project)
        .and_then(|dir| std::fs::read_to_string(dir.join("compose.yml")))
        .unwrap_or_default();
    service_files::write(&config.mount_root, &spec.project, &files, &before)
}

/// `docker stack deploy` a rendered compose file onto a swarm, streaming output.
pub fn stack_up(
    config: &Config,
    project: &str,
    compose_yaml: &str,
) -> io::Result<Box<dyn Read + Send>> {
    let dir = project_dir(config, project)?;
    std::fs::create_dir_all(&dir)?;
    let file = dir.join("compose.yml");
    write_private(&file, compose_yaml)?;
    let mut cmd = Command::new("docker");
    cmd.arg("stack")
        .arg("deploy")
        .arg("-c")
        .arg(&file)
        .arg("--detach=true")
        .arg("--with-registry-auth")
        .arg("--prune")
        .arg(project)
        .stdin(Stdio::null());
    stream_command(cmd)
}

/// `docker stack rm` for a swarm stack, streaming output.
pub fn stack_down(project: &str) -> io::Result<Box<dyn Read + Send>> {
    let mut cmd = Command::new("docker");
    cmd.arg("stack").arg("rm").arg(project).stdin(Stdio::null());
    stream_command(cmd)
}

/// What a Dockerfile build is given beyond its context: the stage to stop at and
/// the `ARG` values. Both arrive validated (see `parse_build_options`).
#[derive(Debug, Default, PartialEq)]
pub struct BuildOptions {
    pub target: Option<String>,
    pub args: Vec<(String, String)>,
    /// Build every step again and fetch the base images anew.
    pub no_cache: bool,
    /// The most the build may take from this machine.
    pub limits: Option<build_room::BuildLimits>,
}

/// The most build arguments one build takes, and the longest value.
const MAX_BUILD_ARGS: usize = 64;
const MAX_BUILD_ARG_VALUE: usize = 4096;

/// Whether `stage` can name a Dockerfile stage (`FROM ... AS <stage>`).
pub fn valid_build_target(stage: &str) -> bool {
    !stage.is_empty()
        && stage.len() <= 64
        && stage
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphanumeric())
        && stage
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
}

/// The build options from their two headers: the target stage as it is, and the
/// arguments as a JSON object of strings. Empty or absent headers are no option.
/// Every argument is a separate argv entry, so nothing here reaches a shell; the
/// checks keep a value from carrying a control character into the build log.
pub fn parse_build_options(target: &str, args: &str) -> Result<BuildOptions, String> {
    let target = target.trim();
    if !target.is_empty() && !valid_build_target(target) {
        return Err("invalid X-Polaris-Target".into());
    }
    let mut parsed = Vec::new();
    if !args.trim().is_empty() {
        let map: std::collections::BTreeMap<String, String> =
            serde_json::from_str(args).map_err(|_| "invalid X-Polaris-Build-Args".to_string())?;
        if map.len() > MAX_BUILD_ARGS {
            return Err("too many build arguments".into());
        }
        for (key, value) in map {
            if !valid_env_key(&key) || key.len() > 128 {
                return Err(format!("invalid build argument name: {key}"));
            }
            if value.len() > MAX_BUILD_ARG_VALUE || has_control(&value) {
                return Err(format!("invalid value for build argument {key}"));
            }
            parsed.push((key, value));
        }
    }
    Ok(BuildOptions {
        target: (!target.is_empty()).then(|| target.to_string()),
        args: parsed,
        no_cache: false,
        limits: None,
    })
}

/// The argv after `docker` for a Dockerfile build read from stdin. `room` is what
/// keeps it within its share of the machine (see `build_room`).
pub fn build_args(
    tag: &str,
    dockerfile: &str,
    options: &BuildOptions,
    room: &[String],
) -> Vec<String> {
    let mut argv = vec![
        "build".to_string(),
        "-t".into(),
        tag.into(),
        "-f".into(),
        dockerfile.into(),
    ];
    if let Some(target) = &options.target {
        argv.push("--target".into());
        argv.push(target.clone());
    }
    if options.no_cache {
        argv.push("--no-cache".into());
        argv.push("--pull".into());
    }
    argv.extend(room.iter().cloned());
    for (key, value) in &options.args {
        argv.push("--build-arg".into());
        argv.push(format!("{key}={value}"));
    }
    argv.push("-".into());
    argv
}

/// `docker build` from a tar context on stdin, streaming build output.
pub fn build(
    tag: &str,
    dockerfile: &str,
    options: &BuildOptions,
    context_tar: std::fs::File,
) -> io::Result<Box<dyn Read + Send>> {
    let room = build_room::prepare(options.limits.as_ref());
    let mut cmd = Command::new("docker");
    cmd.args(build_args(tag, dockerfile, options, &room.args))
        .stdin(Stdio::from(context_tar));
    Ok(saying_what_is_missing(&room, stream_command(cmd)?))
}

/// The build's output, after a line that says so when its limits are not on.
fn saying_what_is_missing(
    room: &build_room::Room,
    output: Box<dyn Read + Send>,
) -> Box<dyn Read + Send> {
    if room.missing {
        Box::new(build_room::NO_ROOM.as_bytes().chain(output))
    } else {
        output
    }
}

/// Whether a reference names a kept release image, `polaris-release/<name>:<12 hex>`:
/// the only images this daemon hands out or takes in whole.
pub fn valid_release_image(reference: &str) -> bool {
    reference
        .strip_prefix("polaris-release/")
        .is_some_and(crate::docker::valid_release_reference)
}

/// A child's stdout read directly, so the reader's pace is the child's pace.
///
/// The channel-backed reader the other streams use queues whatever the child
/// writes; for an image of several gigabytes read by a slower consumer that queue
/// is the whole image in this daemon's memory. Reading the pipe itself blocks the
/// child instead. Dropping it kills and reaps the child.
struct PipeReader {
    stdout: std::process::ChildStdout,
    _child: ChildGuard,
}

impl Read for PipeReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.stdout.read(buf)
    }
}

/// A kept release image as a gzipped `docker save` archive, streamed raw: no
/// exit trailer and no stderr, either of which would corrupt the archive. A
/// save that fails yields an archive with no image in it, which the loading end
/// refuses. The image is a positional argument, never part of the script.
pub fn export_image(image: &str) -> io::Result<Box<dyn Read + Send>> {
    let mut child = Command::new("sh")
        .arg("-c")
        .arg("docker save \"$1\" | gzip -1")
        .arg("sh")
        .arg(image)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let stdout = child.stdout.take().expect("stdout piped");
    Ok(Box::new(PipeReader {
        stdout,
        _child: ChildGuard(child),
    }))
}

/// The image names a `docker save` archive would load, from its `manifest.json`.
/// None when it is not such an archive or names nothing.
pub fn parse_manifest_tags(raw: &[u8]) -> Option<Vec<String>> {
    #[derive(Deserialize)]
    struct Entry {
        #[serde(rename = "RepoTags", default)]
        repo_tags: Option<Vec<String>>,
    }
    let entries: Vec<Entry> = serde_json::from_slice(raw).ok()?;
    let tags: Vec<String> = entries
        .into_iter()
        .flat_map(|entry| entry.repo_tags.unwrap_or_default())
        .collect();
    if tags.is_empty() {
        None
    } else {
        Some(tags)
    }
}

/// Whether a staged gzipped archive holds kept release images and nothing else.
///
/// Asked before anything is loaded, because a load cannot be taken back: an
/// archive naming `traefik:v3` would quietly replace the edge's own image on the
/// next restart. The manifest is read with the system's gzip and tar, bounded.
pub fn archive_is_release(path: &std::path::Path) -> bool {
    let output = Command::new("sh")
        .arg("-c")
        .arg("gzip -dc \"$1\" | tar -xOf - manifest.json")
        .arg("sh")
        .arg(path)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output();
    let Ok(output) = output else { return false };
    if output.stdout.len() > 1024 * 1024 {
        return false;
    }
    parse_manifest_tags(&output.stdout)
        .is_some_and(|tags| tags.iter().all(|tag| valid_release_image(tag)))
}

/// `docker load` from a staged archive, streaming what it printed.
pub fn load_image(archive: std::fs::File) -> io::Result<Box<dyn Read + Send>> {
    let mut cmd = Command::new("docker");
    cmd.arg("load").stdin(Stdio::from(archive));
    stream_command(cmd)
}

/// `docker pull`, streaming progress.
pub fn pull(image: &str) -> io::Result<Box<dyn Read + Send>> {
    let mut cmd = Command::new("docker");
    cmd.arg("pull").arg(image).stdin(Stdio::null());
    stream_command(cmd)
}

/// What a deploy asks of a locally present image: its declared exposed TCP ports
/// (`Config.ExposedPorts`), used to default an app's container port to what the
/// image actually listens on instead of a blind 80/3000 guess, and the user it
/// runs as (`Config.User`, empty for root). The image must already be pulled (the
/// deploy pulls it first). The tcp ports are ascending; udp entries are ignored.
/// Not streamed - the output is one small JSON object.
pub fn inspect_image(image: &str) -> io::Result<(Vec<u16>, String)> {
    let output = Command::new("docker")
        .arg("image")
        .arg("inspect")
        .arg(image)
        .arg("--format")
        .arg("{{json .Config}}")
        .stdin(Stdio::null())
        .output()?;
    if !output.status.success() {
        return Err(io::Error::other("image inspect failed"));
    }
    let config: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|_| io::Error::other("image inspect answered something else"))?;
    Ok((exposed_ports(&config["ExposedPorts"]), image_user(&config)))
}

/// The user an image runs as, empty when it names none, which is root.
fn image_user(config: &serde_json::Value) -> String {
    config["User"].as_str().unwrap_or("").to_string()
}

/// Docker's `ExposedPorts` map (`{"5601/tcp":{},"53/udp":{}}`) as the sorted,
/// de-duplicated set of TCP port numbers. A `null` value (no exposed ports) or any
/// other shape yields an empty list.
fn exposed_ports(value: &serde_json::Value) -> Vec<u16> {
    let Some(map) = value.as_object() else {
        return Vec::new();
    };
    let mut ports: Vec<u16> = map
        .keys()
        .filter_map(|key| key.strip_suffix("/tcp"))
        .filter_map(|port| port.parse::<u16>().ok())
        .collect();
    ports.sort_unstable();
    ports.dedup();
    ports
}

/// Build an image from a source directory with Nixpacks, which auto-detects the
/// framework (no Dockerfile required). Path/tag are positional args so nothing is
/// shell-interpolated.
///
/// `root` is the subdirectory of the context Nixpacks should look at, empty for the
/// context itself. It exists for monorepos: the app to build is one directory of a
/// checkout that has to arrive whole, because the shared packages and the lockfile it
/// builds against are outside it. So what is built and what is cleaned up afterwards
/// are deliberately two different paths.
///
/// Nixpacks calls `docker build` itself and has no word for the group its steps run
/// under, so a `docker` that adds it is put before the real one for that command.
pub fn build_nixpacks(
    tag: &str,
    context_dir: &std::path::Path,
    root: &str,
    options: &BuildOptions,
) -> io::Result<Box<dyn Read + Send>> {
    let source = if root.is_empty() {
        context_dir.to_path_buf()
    } else {
        context_dir.join(root)
    };
    let room = build_room::prepare(options.limits.as_ref());
    let mut cmd = Command::new("sh");
    cmd.arg("-c")
        .arg(NIXPACKS_SCRIPT)
        .arg("sh")
        .arg(&source)
        .arg(tag)
        .arg(context_dir)
        // Unquoted in the script on purpose: empty is no argument at all.
        .arg(if options.no_cache { "--no-cache" } else { "" })
        .arg(room.group.as_deref().unwrap_or(""))
        .stdin(Stdio::null());
    Ok(saying_what_is_missing(&room, stream_command(cmd)?))
}

const NIXPACKS_SCRIPT: &str = r#"if [ -n "$5" ] && mkdir -p "$3.bin"; then
POLARIS_DOCKER=$(command -v docker); POLARIS_BUILD_ROOM=$5; export POLARIS_DOCKER POLARIS_BUILD_ROOM
cat > "$3.bin/docker" <<'END'
#!/bin/sh
if [ "$1" = build ]; then shift; exec "$POLARIS_DOCKER" build --cgroup-parent "$POLARIS_BUILD_ROOM" "$@"; fi
exec "$POLARIS_DOCKER" "$@"
END
chmod +x "$3.bin/docker"; PATH="$3.bin:$PATH"; export PATH
fi
nixpacks build "$1" --name "$2" $4 2>&1; code=$?; rm -rf "$3" "$3.bin"; exit $code"#;

/// `docker login` to a registry, reading the password from stdin so it never
/// appears in the process arguments or logs. An empty registry logs in to Docker
/// Hub. Returns whether the login succeeded.
pub fn login(registry: &str, username: &str, password: &str) -> io::Result<bool> {
    use std::io::Write;
    let mut cmd = Command::new("docker");
    cmd.arg("login");
    if !registry.is_empty() {
        cmd.arg(registry);
    }
    cmd.arg("-u")
        .arg(username)
        .arg("--password-stdin")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = cmd.spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(password.as_bytes())?;
    }
    Ok(child.wait()?.success())
}

/// Whether a registry host is well-formed (empty = Docker Hub).
pub fn valid_registry(registry: &str) -> bool {
    registry.len() <= 253
        && registry
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'/'))
}

/// Whether a registry username is well-formed (printable, non-empty).
pub fn valid_registry_username(username: &str) -> bool {
    !username.is_empty() && username.len() <= 256 && username.bytes().all(|b| b.is_ascii_graphic())
}

/// `docker logs` for a container, streaming (optionally following) output.
pub fn logs(container: &str, follow: bool, tail: Option<u32>) -> io::Result<Box<dyn Read + Send>> {
    let mut cmd = Command::new("docker");
    cmd.arg("logs").arg("--timestamps");
    if follow {
        cmd.arg("--follow");
    }
    if let Some(n) = tail {
        cmd.arg("--tail").arg(n.to_string());
    }
    cmd.arg(container).stdin(Stdio::null());
    stream_command(cmd)
}

/// Write a rendered compose file readable only by this daemon (mode 0600 on
/// unix). The file carries whatever the service was given - a database password,
/// an API key, a runner's registration - and the default mask would leave it
/// world-readable to every local account on the host. `docker compose` runs as
/// this same user, so nothing else needs to read it.
#[cfg(unix)]
fn write_private(path: &std::path::Path, contents: &str) -> io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(contents.as_bytes())
}

#[cfg(not(unix))]
fn write_private(path: &std::path::Path, contents: &str) -> io::Result<()> {
    std::fs::write(path, contents)
}

/// Resolve and confine a project's directory under the deploy root.
fn project_dir(config: &Config, project: &str) -> io::Result<std::path::PathBuf> {
    security::resolve_within(&config.deploy_root, project)
        .map_err(|_| io::Error::new(io::ErrorKind::PermissionDenied, "invalid project path"))
}

/// Validate a container id/name for the log/exec endpoints (same rule the docker
/// proxy uses for `{id}` segments).
pub fn valid_container_ref(id: &str) -> bool {
    let mut chars = id.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    id.len() <= 128 && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
}

// --- interactive exec -------------------------------------------------------
//
// A terminal is a container-side PTY: exec-create with `Tty:true` asks Docker to
// allocate the pty inside the container, and exec-start hijacks the socket into a
// raw bidirectional stream that this daemon shuttles byte-for-byte to the web
// client. No pseudo-terminal is allocated on the host.

/// Create an exec instance in a container and return its id. `cmd` is the shell
/// argv to run. Unix-only (talks to the Docker socket).
#[cfg(unix)]
pub fn exec_create(
    socket: &Path,
    container: &str,
    cmd: &[String],
    tty: bool,
) -> io::Result<String> {
    let body = serde_json::json!({
        "AttachStdin": true,
        "AttachStdout": true,
        "AttachStderr": true,
        "Tty": tty,
        "Cmd": cmd,
    })
    .to_string();
    let path = format!("/containers/{container}/exec");
    let (status, raw) = crate::docker::socket_request(socket, "POST", &path, Some(&body))?;
    if !(200..300).contains(&status) {
        return Err(io::Error::other("exec create failed"));
    }
    let parsed: serde_json::Value =
        serde_json::from_slice(&raw).map_err(|_| io::Error::other("bad exec response"))?;
    parsed
        .get("Id")
        .and_then(|v| v.as_str())
        .map(String::from)
        .ok_or_else(|| io::Error::other("no exec id"))
}

/// Resize an exec instance's TTY. Dimensions are clamped by the caller.
#[cfg(unix)]
pub fn exec_resize(socket: &Path, exec_id: &str, width: u32, height: u32) -> io::Result<()> {
    let path = format!("/exec/{exec_id}/resize?h={height}&w={width}");
    let (status, _) = crate::docker::socket_request(socket, "POST", &path, None)?;
    if !(200..300).contains(&status) {
        return Err(io::Error::other("exec resize failed"));
    }
    Ok(())
}

/// Start an exec instance and return the raw hijacked socket stream, positioned
/// past the HTTP response head. The caller pumps bytes between this stream and
/// the web client. Unix-only.
#[cfg(unix)]
pub fn connect_exec_start(
    socket: &Path,
    exec_id: &str,
    tty: bool,
) -> io::Result<std::os::unix::net::UnixStream> {
    use std::io::{Read, Write};
    use std::os::unix::net::UnixStream;

    let body = serde_json::json!({ "Detach": false, "Tty": tty }).to_string();
    let path = format!("/exec/{exec_id}/start");
    let mut stream = UnixStream::connect(socket)?;
    let head = format!(
        "POST {path} HTTP/1.1\r\nHost: docker\r\nContent-Type: application/json\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()?;

    // Consume the response head (up to the blank line); everything after is the
    // raw exec stream (the container's pty output when Tty was requested).
    let mut last4 = [0u8; 4];
    let mut seen = 0usize;
    let mut byte = [0u8; 1];
    loop {
        let n = stream.read(&mut byte)?;
        if n == 0 {
            return Err(io::Error::other("exec start closed before headers"));
        }
        last4.rotate_left(1);
        last4[3] = byte[0];
        seen += 1;
        if seen >= 4 && last4 == *b"\r\n\r\n" {
            break;
        }
        if seen > 16 * 1024 {
            return Err(io::Error::other("exec start header too large"));
        }
    }
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_config() -> Config {
        let mut config = Config::from_env();
        config.volume_root = std::env::temp_dir().join("polaris-vol-test");
        std::fs::create_dir_all(&config.volume_root).unwrap();
        config.mount_root = std::env::temp_dir().join("polaris-mount-test");
        std::fs::create_dir_all(&config.mount_root).unwrap();
        config.deploy_root = std::env::temp_dir().join("polaris-deploy-test");
        std::fs::create_dir_all(&config.deploy_root).unwrap();
        config
    }

    fn spec(json: &str) -> DeploySpec {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn a_nas_volume_on_an_unmounted_share_is_found() {
        let config = test_config();
        let spec = spec(
            r#"{"project":"p","services":[{"name":"a","image":"nginx","volumes":[
                {"source":"nas-1/polaris/uploads","target":"/data","kind":"nas"},
                {"source":"nas-1/other","target":"/o","kind":"nas"},
                {"source":"nas-2/x","target":"/x","kind":"nas"},
                {"source":"vol","target":"/v","kind":"volume"}]}]}"#,
        );
        let points = nas_mount_points(&spec, &config);
        assert_eq!(points.len(), 2);
        let table = format!(
            "31 30 0:29 / {} rw - cifs //nas/share rw\n",
            points[0].to_string_lossy()
        );
        assert_eq!(unmounted_points(&table, &points), vec![&points[1]]);
        assert_eq!(unmounted_points("", &points).len(), 2);
    }

    #[test]
    fn build_options_are_validated_and_become_argv() {
        let options = parse_build_options(
            "runtime",
            r#"{"NODE_ENV":"production","VERSION":"1.2 beta"}"#,
        )
        .unwrap();
        assert_eq!(
            build_args("app:1", "Dockerfile", &options, &[]),
            vec![
                "build",
                "-t",
                "app:1",
                "-f",
                "Dockerfile",
                "--target",
                "runtime",
                "--build-arg",
                "NODE_ENV=production",
                "--build-arg",
                "VERSION=1.2 beta",
                "-"
            ]
        );
        assert_eq!(
            parse_build_options("", "").unwrap(),
            BuildOptions::default()
        );
        assert_eq!(
            build_args("app:1", "Dockerfile", &BuildOptions::default(), &[]),
            vec!["build", "-t", "app:1", "-f", "Dockerfile", "-"]
        );
        let fresh = BuildOptions {
            no_cache: true,
            ..BuildOptions::default()
        };
        assert_eq!(
            build_args("app:1", "Dockerfile", &fresh, &[]),
            vec![
                "build",
                "-t",
                "app:1",
                "-f",
                "Dockerfile",
                "--no-cache",
                "--pull",
                "-"
            ]
        );
        for bad in ["-x", "a b", "a;b", "--target"] {
            assert!(parse_build_options(bad, "").is_err(), "{bad}");
        }
        for bad in [
            r#"{"1A":"x"}"#,
            r#"{"A-B":"x"}"#,
            r#"{"A":"x\ny"}"#,
            r#"{"A":1}"#,
            "not json",
            r#"["A"]"#,
        ] {
            assert!(parse_build_options("", bad).is_err(), "{bad}");
        }
        let many: String = format!(
            "{{{}}}",
            (0..65)
                .map(|i| format!(r#""A{i}":"x""#))
                .collect::<Vec<_>>()
                .join(",")
        );
        assert!(parse_build_options("", &many).is_err());
    }

    #[test]
    fn restart_takes_a_counted_on_failure() {
        for ok in [
            "no",
            "always",
            "unless-stopped",
            "on-failure",
            "on-failure:1",
            "on-failure:10",
            "on-failure:100",
        ] {
            assert!(valid_restart(ok), "{ok}");
        }
        for bad in [
            "on-failure:0",
            "on-failure:101",
            "on-failure:",
            "on-failure:-1",
            "on-failure:+5",
            "on-failure:5 ",
            "on-failure:05x",
            "on-failure:1000",
            "sometimes",
            "on-failure:5\n",
        ] {
            assert!(!valid_restart(bad), "{bad}");
        }
    }

    #[test]
    fn rejects_unknown_fields() {
        // A `privileged` field simply does not exist on the struct, so it is
        // refused at parse time - it can never reach validation or rendering.
        let bad = r#"{"project":"p","services":[{"name":"a","image":"nginx","privileged":true}]}"#;
        assert!(serde_json::from_str::<DeploySpec>(bad).is_err());
        let bad2 =
            r#"{"project":"p","services":[{"name":"a","image":"nginx","network_mode":"host"}]}"#;
        assert!(serde_json::from_str::<DeploySpec>(bad2).is_err());
    }

    #[test]
    fn renders_the_pull_policy_and_refuses_an_invented_one() {
        // Without it compose reuses the copy of a moved tag the host already has,
        // so a registry-sourced deploy silently reruns the previous build.
        let config = test_config();
        let good = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx:latest","pullPolicy":"always"}]}"#,
        );
        assert!(validate_spec(&good, &config).is_ok());
        assert!(render_compose(&good, &config).contains("pull_policy: \"always\""));

        let bad = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","pullPolicy":"whenever"}]}"#,
        );
        assert!(validate_spec(&bad, &config).is_err());
    }

    #[test]
    fn a_container_keeps_a_bounded_log() {
        // One service repeating an error otherwise fills the disk for all of them.
        // The same lines the dashboard renders for a remote server.
        let rendered = render_compose(
            &spec(r#"{"project":"p","services":[{"name":"web","image":"nginx"}]}"#),
            &test_config(),
        );
        assert!(rendered.contains(concat!(
            "    logging:\n",
            "      driver: \"json-file\"\n",
            "      options:\n",
            "        max-size: \"20m\"\n",
            "        max-file: \"5\"\n"
        )));
    }

    #[test]
    fn publishes_a_udp_port_as_udp() {
        // A Bedrock Minecraft server speaks UDP. Two ways this breaks and both are
        // silent: the daemon refusing the field outright (the spec denies unknown
        // ones), or accepting it and rendering TCP anyway - a published port that
        // answers nothing. A TCP port keeps rendering bare, as compose assumes.
        let config = test_config();
        let s = spec(
            r#"{"project":"p","services":[{"name":"mc","image":"itzg/minecraft-bedrock-server","ports":[{"host":19132,"container":19132,"protocol":"udp"},{"host":25565,"container":25565}]}]}"#,
        );
        assert!(validate_spec(&s, &config).is_ok());
        let rendered = render_compose(&s, &config);
        assert!(rendered.contains("\"19132:19132/udp\""));
        assert!(rendered.contains("\"25565:25565\""));
    }

    #[test]
    fn binds_a_port_to_one_host_address_and_refuses_an_invented_one() {
        // A DNS server on 0.0.0.0:53 collides with the machine's own resolver on
        // 127.0.0.53:53; bound to the LAN address it does not. An older dashboard
        // sends no address, and that still parses and binds every interface.
        let config = test_config();
        let s = spec(
            r#"{"project":"p","services":[{"name":"dns","image":"spx01/blocky","ports":[{"host":53,"container":53,"protocol":"udp","hostIp":"192.168.1.20"},{"host":53,"container":53,"hostIp":"192.168.1.20"},{"host":8080,"container":80},{"host":5353,"container":53,"hostIp":"fd00::2"}]}]}"#,
        );
        assert!(validate_spec(&s, &config).is_ok());
        let rendered = render_compose(&s, &config);
        assert!(rendered.contains("\"192.168.1.20:53:53/udp\""));
        assert!(rendered.contains("\"192.168.1.20:53:53\""));
        assert!(rendered.contains("\"8080:80\""));
        assert!(rendered.contains("\"[fd00::2]:5353:53\""));

        let bad = spec(
            r#"{"project":"p","services":[{"name":"dns","image":"spx01/blocky","ports":[{"host":53,"container":53,"hostIp":"0.0.0.0:53:53"}]}]}"#,
        );
        assert!(validate_spec(&bad, &config).is_err());
    }

    #[test]
    fn a_rolling_update_starts_the_new_task_first_and_rolls_itself_back() {
        // Accepted under the name the dashboard sends, and rendered so swarm keeps
        // the old task serving until the new one is healthy. Absent, nothing is
        // rendered - which is what every plain compose deploy has always had.
        let config = test_config();
        let rolling = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","rollingUpdate":true}]}"#,
        );
        let rendered = render_compose(&rolling, &config);
        assert!(rendered.contains("order: start-first"));
        assert!(rendered.contains("failure_action: rollback"));
        assert!(rendered.contains("replicas: 1"));

        let plain = spec(r#"{"project":"p","services":[{"name":"web","image":"nginx"}]}"#);
        assert!(!render_compose(&plain, &config).contains("deploy:"));
    }

    #[test]
    fn only_kept_release_images_travel_between_machines() {
        assert!(valid_release_image("polaris-release/web:0123456789ab"));
        assert!(!valid_release_image("polaris-release/web:latest"));
        assert!(!valid_release_image("traefik:v3.6"));
        assert!(!valid_release_image("polaris-release/../web:0123456789ab"));
        assert!(!valid_release_image(
            "other/polaris-release/web:0123456789ab"
        ));
    }

    #[test]
    fn an_archive_is_read_for_what_it_would_load() {
        // What `docker save` writes as manifest.json: every tag the archive would
        // create is listed, and the import refuses the archive if any is not a
        // kept release image.
        let one =
            br#"[{"Config":"c.json","RepoTags":["polaris-release/web:0123456789ab"],"Layers":[]}]"#;
        assert_eq!(
            parse_manifest_tags(one),
            Some(vec!["polaris-release/web:0123456789ab".to_string()])
        );
        let mixed =
            br#"[{"RepoTags":["polaris-release/web:0123456789ab"]},{"RepoTags":["traefik:v3"]}]"#;
        let tags = parse_manifest_tags(mixed).unwrap();
        assert!(!tags.iter().all(|tag| valid_release_image(tag)));
        // An untagged image, or not a manifest at all, names nothing to accept.
        assert_eq!(parse_manifest_tags(br#"[{"RepoTags":null}]"#), None);
        assert_eq!(parse_manifest_tags(b"not json"), None);
    }

    #[test]
    fn a_maintenance_container_mounts_what_it_does_not_own() {
        // Another project's volumes by their exact names, declared external so
        // this project never creates or removes them, and a script in place of
        // the image's own entrypoint. Neither is rendered when absent.
        let config = test_config();
        let maintenance = spec(
            r#"{"project":"polaris-mailexport-1","services":[{"name":"polaris-mailexport-1","image":"stalwartlabs/stalwart:v0.16","entrypoint":["/bin/sh","-c"],"command":["echo ok"],"volumes":[{"source":"polaris-abc_stalwart-data","target":"/var/lib/stalwart","kind":"volume"}],"restart":"no"}],"externalVolumes":["polaris-abc_stalwart-data"]}"#,
        );
        assert!(validate_spec(&maintenance, &config).is_ok());
        let rendered = render_compose(&maintenance, &config);
        assert!(rendered.contains("    entrypoint: [\"/bin/sh\", \"-c\"]\n"));
        assert!(rendered.contains("  polaris-abc_stalwart-data:\n    external: true\n"));

        let both = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx"}],"volumes":["data"],"externalVolumes":["data"]}"#,
        );
        assert!(validate_spec(&both, &config).is_err());
        let control = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","entrypoint":["sh\n"]}]}"#,
        );
        assert!(validate_spec(&control, &config).is_err());

        let plain = spec(r#"{"project":"p","services":[{"name":"web","image":"nginx"}]}"#);
        let rendered = render_compose(&plain, &config);
        assert!(!rendered.contains("entrypoint"));
        assert!(!rendered.contains("volumes:"));
    }

    #[test]
    fn a_fenced_runner_is_capped_and_gets_its_routes_removed_by_a_sibling() {
        let config = test_config();
        let fenced = spec(
            r#"{"project":"p","services":[{"name":"run","image":"nginx","fenced":true,"cpus":2,"memoryMb":2048}]}"#,
        );
        assert!(validate_spec(&fenced, &config).is_ok());
        let rendered = render_compose(&fenced, &config);
        assert!(rendered.contains("    cap_drop: [\"NET_RAW\"]\n"));
        assert!(rendered.contains("          pids: 4096\n"));
        assert!(rendered.contains("  run-fence:\n"));
        assert!(rendered.contains("    network_mode: \"service:run\"\n"));
        assert!(rendered.contains("    network_mode: \"bridge\"\n"));
        assert!(rendered.contains("      - net.ipv4.conf.all.rp_filter=0\n"));
        assert!(rendered.contains("      - net.ipv4.conf.default.rp_filter=0\n"));
        assert_eq!(rendered.matches("NET_ADMIN").count(), 1);
        assert!(rendered.contains("$$(ip -4 route show scope link"));

        for bad in [
            r#"{"project":"p","services":[{"name":"run","image":"nginx","fenced":true}]}"#,
            r#"{"project":"p","services":[{"name":"run","image":"nginx","fenced":true,"cpus":2,"memoryMb":2048,"networks":["polaris-proxy"]}],"networks":["polaris-proxy"]}"#,
            r#"{"project":"p","services":[{"name":"run","image":"nginx","fenced":true,"cpus":2,"memoryMb":2048,"ports":[{"host":80,"container":80}]}]}"#,
        ] {
            assert!(validate_spec(&spec(bad), &config).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_fence_lets_through_only_the_private_addresses_it_is_given() {
        let config = test_config();
        let with = |allow: &str, hosts: &str| {
            spec(&format!(
                r#"{{"project":"p","services":[{{"name":"run","image":"nginx","fenced":true,"cpus":2,"memoryMb":2048,"fenceAllow":[{allow}],"extraHosts":[{hosts}]}}]}}"#
            ))
        };
        let lan = with("\"192.168.1.10\"", "\"polaris.local:192.168.1.10\"");
        assert!(validate_spec(&lan, &config).is_ok());
        assert!(render_compose(&lan, &config).contains("ip route add 192.168.1.10/32 via"));
        for (allow, hosts) in [
            ("\"8.8.8.8\"", ""),
            ("\"169.254.169.254\"", ""),
            ("\"192.168.1.10\"", "\"other:192.168.1.11\""),
        ] {
            assert!(
                validate_spec(&with(allow, hosts), &config).is_err(),
                "{allow}"
            );
        }
    }

    #[test]
    fn resource_limits_render_under_deploy_and_stay_in_range() {
        // Plain compose and swarm both read the limits from `deploy.resources`, so
        // they render there whatever the engine; a value outside the range is
        // refused rather than handed to the engine.
        let config = test_config();
        let limited = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","cpus":0.5,"memoryMb":512}]}"#,
        );
        assert!(validate_spec(&limited, &config).is_ok());
        let rendered = render_compose(&limited, &config);
        assert!(rendered.contains("    deploy:\n      resources:\n        limits:\n          cpus: \"0.5\"\n          memory: 512M\n"));
        assert!(!rendered.contains("mode: replicated"));

        let too_small =
            spec(r#"{"project":"p","services":[{"name":"web","image":"nginx","memoryMb":4}]}"#);
        assert!(validate_spec(&too_small, &config).is_err());
        let too_many =
            spec(r#"{"project":"p","services":[{"name":"web","image":"nginx","cpus":1000.0}]}"#);
        assert!(validate_spec(&too_many, &config).is_err());
    }

    #[test]
    fn a_gpu_request_renders_as_an_nvidia_device_reservation() {
        let config = test_config();
        let all =
            spec(r#"{"project":"p","services":[{"name":"web","image":"nginx","gpus":"all"}]}"#);
        assert!(validate_spec(&all, &config).is_ok());
        let rendered = render_compose(&all, &config);
        assert!(rendered.contains("    deploy:\n      resources:\n        reservations:\n          devices:\n            - driver: nvidia\n              count: all\n              capabilities: [\"gpu\"]\n"));

        // Beside limits, under the same `resources:` mapping.
        let both = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","memoryMb":512,"gpus":2}]}"#,
        );
        assert!(validate_spec(&both, &config).is_ok());
        let rendered = render_compose(&both, &config);
        assert!(rendered.contains("      resources:\n        limits:\n          memory: 512M\n        reservations:\n          devices:\n            - driver: nvidia\n              count: 2\n"));
        assert_eq!(rendered.matches("resources:").count(), 1);

        let none = spec(r#"{"project":"p","services":[{"name":"web","image":"nginx"}]}"#);
        assert!(!render_compose(&none, &config).contains("nvidia"));

        let zero = spec(r#"{"project":"p","services":[{"name":"web","image":"nginx","gpus":0}]}"#);
        assert!(validate_spec(&zero, &config).is_err());
        let bad: Result<DeploySpec, _> = serde_json::from_str(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","gpus":"some"}]}"#,
        );
        assert!(bad.is_err());
    }

    #[test]
    fn only_the_gpu_device_nodes_are_accepted() {
        for good in [
            "/dev/dri",
            "/dev/kfd",
            "/dev/dri/renderD128",
            "/dev/dri/renderD129",
            "/dev/dri/renderD255",
        ] {
            assert!(valid_device(good), "{good}");
        }
        for bad in [
            "",
            "/dev",
            "/dev/",
            "/dev/dri/",
            "/dev/dri/card0",
            "/dev/dri/by-path",
            "/dev/dri/renderD127",
            "/dev/dri/renderD256",
            "/dev/dri/renderD0128",
            "/dev/dri/renderD12",
            "/dev/dri/renderD+28",
            "/dev/dri/../sda",
            "/dev/dri/renderD128/..",
            "/dev/dri/../../etc/passwd",
            "/dev/kfd/",
            "/dev/kfd/../mem",
            "/dev/sda",
            "/dev/mem",
            "/dev/nvidiactl",
            "/dev/fuse",
            "/var/run/docker.sock",
            "dev/dri",
            "/dev/dri:/dev/sda",
            "/dev/dri\n",
            "/DEV/DRI",
            " /dev/dri",
        ] {
            assert!(!valid_device(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_device_request_is_validated_and_rendered_with_its_groups() {
        let config = test_config();
        let ok = spec(
            r#"{"project":"p","services":[{"name":"llama","image":"ghcr.io/ggml-org/llama.cpp:server-rocm-b12352","devices":["/dev/kfd","/dev/dri"],"groupAdd":[44,992]}]}"#,
        );
        assert!(validate_spec(&ok, &config).is_ok());
        let rendered = render_compose(&ok, &config);
        assert!(rendered.contains(
            "    devices:\n      - \"/dev/kfd:/dev/kfd\"\n      - \"/dev/dri:/dev/dri\"\n    group_add:\n      - \"44\"\n      - \"992\"\n"
        ));
        // Not a device request in any other sense: no reservation is written.
        assert!(!rendered.contains("deploy:"));

        let none = spec(r#"{"project":"p","services":[{"name":"web","image":"nginx"}]}"#);
        let rendered = render_compose(&none, &config);
        assert!(!rendered.contains("devices:"));
        assert!(!rendered.contains("group_add:"));

        for bad in [
            r#"{"project":"p","services":[{"name":"web","image":"nginx","devices":["/dev/sda"]}]}"#,
            r#"{"project":"p","services":[{"name":"web","image":"nginx","devices":["/dev/dri/../mem"]}]}"#,
            r#"{"project":"p","services":[{"name":"web","image":"nginx","devices":["/dev/dri","/dev/dri"]}]}"#,
            r#"{"project":"p","services":[{"name":"web","image":"nginx","groupAdd":[44]}]}"#,
            r#"{"project":"p","services":[{"name":"web","image":"nginx","devices":["/dev/dri"],"groupAdd":[0]}]}"#,
            r#"{"project":"p","services":[{"name":"web","image":"nginx","devices":["/dev/dri"],"groupAdd":[70000]}]}"#,
            r#"{"project":"p","services":[{"name":"web","image":"nginx","devices":["/dev/dri","/dev/kfd","/dev/dri/renderD128","/dev/dri/renderD129","/dev/dri/renderD130","/dev/dri/renderD131","/dev/dri/renderD132","/dev/dri/renderD133","/dev/dri/renderD134","/dev/dri/renderD135","/dev/dri/renderD136","/dev/dri/renderD137","/dev/dri/renderD138","/dev/dri/renderD139","/dev/dri/renderD140","/dev/dri/renderD141","/dev/dri/renderD142"]}]}"#,
            r#"{"project":"p","services":[{"name":"web","image":"nginx","devices":["/dev/dri"],"groupAdd":[1,2,3,4,5,6,7,8,9]}]}"#,
        ] {
            assert!(validate_spec(&spec(bad), &config).is_err(), "{bad}");
        }
        // A group is a number: a name would be looked up in the image, and a
        // negative or a string does not parse at all.
        for bad in [
            r#"{"project":"p","services":[{"name":"web","image":"nginx","devices":["/dev/dri"],"groupAdd":["render"]}]}"#,
            r#"{"project":"p","services":[{"name":"web","image":"nginx","devices":["/dev/dri"],"groupAdd":[-1]}]}"#,
            r#"{"project":"p","services":[{"name":"web","image":"nginx","devices":"/dev/dri"}]}"#,
            r#"{"project":"p","services":[{"name":"web","image":"nginx","device":["/dev/dri"]}]}"#,
        ] {
            assert!(serde_json::from_str::<DeploySpec>(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_default_network_is_given_a_range_only_when_asked() {
        let config = test_config();
        let alone = spec(r#"{"project":"p","services":[{"name":"scan","image":"nginx"}]}"#);
        assert!(uses_default_network(&alone));
        assert!(!render_compose(&alone, &config).contains("networks:"));
        let rendered = render_compose_on(&alone, &config, Some("10.214.9.0/24"));
        assert!(rendered.contains(
            "networks:\n  default:\n    labels:\n      - \"polaris.network=default\"\n    ipam:\n      config:\n        - subnet: \"10.214.9.0/24\"\n"
        ));

        let joined = spec(
            r#"{"project":"p","services":[{"name":"wg","image":"busybox","networks":["default","polaris-relay-edge"]}],"networks":["polaris-relay-edge"]}"#,
        );
        assert!(uses_default_network(&joined));
        let rendered = render_compose_on(&joined, &config, Some("10.214.9.0/24"));
        assert!(rendered.contains("        - subnet: \"10.214.9.0/24\"\n  polaris-relay-edge:\n"));

        let elsewhere = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","networks":["hub"]}],"networks":["hub"]}"#,
        );
        assert!(!uses_default_network(&elsewhere));
    }

    #[test]
    fn an_alias_rides_on_every_network() {
        // A release standing beside the one it replaces answers to the service's
        // own name too, on every network it joins - the edge reaches it on one, the
        // services beside it on another. Without aliases the list form is unchanged.
        let config = test_config();
        let aliased = spec(
            r#"{"project":"p","services":[{"name":"web-abc1234","image":"nginx","networks":["polaris-proxy","hub"],"aliases":["web"]}],"networks":["polaris-proxy","hub"]}"#,
        );
        assert!(validate_spec(&aliased, &config).is_ok());
        let rendered = render_compose(&aliased, &config);
        assert!(rendered.contains("      polaris-proxy:\n        aliases:\n          - \"web\"\n"));
        assert!(rendered.contains("      hub:\n        aliases:\n          - \"web\"\n"));

        // The project's own default network, beside an external one: declared by
        // compose itself, so it stays out of the external list.
        let both = spec(
            r#"{"project":"p","services":[{"name":"wg","image":"busybox","networks":["default","polaris-relay-edge"]}],"networks":["polaris-relay-edge"]}"#,
        );
        assert!(validate_spec(&both, &config).is_ok());
        let rendered = render_compose(&both, &config);
        assert!(rendered.contains("      - default\n      - polaris-relay-edge\n"));
        assert!(rendered.contains("  polaris-relay-edge:\n    external: true\n"));
        assert!(!rendered.contains("  default:\n"));

        let bad = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","networks":["polaris-proxy"],"aliases":["Not Valid"]}]}"#,
        );
        assert!(validate_spec(&bad, &config).is_err());
        let orphan = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","aliases":["web2"]}]}"#,
        );
        assert!(validate_spec(&orphan, &config).is_err());
    }

    #[test]
    fn a_network_alias_answers_on_that_network_only() {
        // An operator's own network the service was asked to join: the short name
        // their services call it by answers there, and never on the shared proxy
        // network, where it would answer for another project's service as well.
        let config = test_config();
        let joined = spec(
            r#"{"project":"p","services":[{"name":"acme-api-1a2b","image":"nginx","networks":["polaris-proxy","app_network"],"networkAliases":{"app_network":["api"]}}],"networks":["polaris-proxy","app_network"]}"#,
        );
        assert!(validate_spec(&joined, &config).is_ok());
        let rendered = render_compose(&joined, &config);
        assert!(rendered.contains("      polaris-proxy: {}\n"));
        assert!(rendered.contains("      app_network:\n        aliases:\n          - \"api\"\n"));
        assert!(rendered.contains("  app_network:\n    external: true\n"));

        // With the shared alias too, each network carries what applies to it.
        let both = spec(
            r#"{"project":"p","services":[{"name":"acme-api-1a2b-x","image":"nginx","networks":["polaris-proxy","app_network"],"aliases":["acme-api-1a2b"],"networkAliases":{"app_network":["api"]}}],"networks":["polaris-proxy","app_network"]}"#,
        );
        let rendered = render_compose(&both, &config);
        assert!(rendered.contains("      polaris-proxy:\n        aliases:\n          - \"acme-api-1a2b\"\n      app_network:"));
        assert!(rendered.contains(
            "      app_network:\n        aliases:\n          - \"acme-api-1a2b\"\n          - \"api\"\n"
        ));

        // Only on a network it joins, and only a valid name.
        let elsewhere = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","networks":["polaris-proxy"],"networkAliases":{"app_network":["api"]}}]}"#,
        );
        assert!(validate_spec(&elsewhere, &config).is_err());
        let bad = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","networks":["app_network"],"networkAliases":{"app_network":["not valid"]}}]}"#,
        );
        assert!(validate_spec(&bad, &config).is_err());
    }

    #[test]
    fn private_names_never_ride_on_a_network_polaris_uses() {
        let config = test_config();
        let named = spec(
            r#"{"project":"p","services":[{"name":"api-abcd","image":"nginx","networks":["polaris-proxy","polaris-net-n0123456789"],"networkAliases":{"polaris-net-n0123456789":["api","api.polaris.internal"]}}],"networks":["polaris-proxy","polaris-net-n0123456789"]}"#,
        );
        assert!(validate_spec(&named, &config).is_ok());
        let rendered = render_compose(&named, &config);
        assert!(rendered.contains("      polaris-proxy: {}\n"));
        assert!(rendered.contains(
            "      polaris-net-n0123456789:\n        aliases:\n          - \"api\"\n          - \"api.polaris.internal\"\n"
        ));

        // Never on the shared network, the stack's own, or an environment network
        // the dashboard and the edge are attached to.
        for net in [
            "polaris-proxy",
            "polaris_default",
            "polaris-hub",
            "polaris-net-e0123456789",
        ] {
            let leaked = spec(&format!(
                r#"{{"project":"p","services":[{{"name":"api","image":"nginx","networks":["{net}"],"networkAliases":{{"{net}":["api"]}}}}],"networks":["{net}"]}}"#
            ));
            assert!(validate_spec(&leaked, &config).is_err(), "{net}");
        }
        // On a names network, only a name DNS would answer.
        for bad in ["Api", "-api", "api-", "a_b", "a..b", ""] {
            let invalid = spec(&format!(
                r#"{{"project":"p","services":[{{"name":"api","image":"nginx","networks":["polaris-net-n0123456789"],"networkAliases":{{"polaris-net-n0123456789":["{bad}"]}}}}]}}"#
            ));
            assert!(validate_spec(&invalid, &config).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_forwarder_only_shares_a_sibling_network() {
        let config = test_config();
        let ok = spec(
            r#"{"project":"p","services":[{"name":"api","image":"nginx","networks":["polaris-proxy"]},{"name":"api-p80","image":"alpine/socat","networkMode":"service:api","dependsOn":["api"]}],"networks":["polaris-proxy"]}"#,
        );
        assert!(validate_spec(&ok, &config).is_ok());
        assert!(render_compose(&ok, &config).contains("    network_mode: \"service:api\"\n"));
        for mode in [
            "host",
            "service:api-p80",
            "service:other",
            "container:api",
            "none",
            "bridge",
        ] {
            let refused = spec(&format!(
                r#"{{"project":"p","services":[{{"name":"api","image":"nginx"}},{{"name":"api-p80","image":"alpine/socat","networkMode":"{mode}"}}]}}"#
            ));
            assert!(validate_spec(&refused, &config).is_err(), "{mode}");
        }
        let own_ports = spec(
            r#"{"project":"p","services":[{"name":"api","image":"nginx"},{"name":"api-p80","image":"alpine/socat","networkMode":"service:api","ports":[{"host":8080,"container":80}]}]}"#,
        );
        assert!(validate_spec(&own_ports, &config).is_err());
    }

    #[test]
    fn only_the_matter_bridge_shares_the_host_network() {
        let config = test_config();
        let bridge = "ghcr.io/fjrg2007/polaris-matter-bridge:latest";
        let build = |extra: &str, image: &str| {
            spec(&format!(
                r#"{{"project":"p","services":[{{"name":"bridge","image":"{image}","networkMode":"host"{extra}}}]}}"#
            ))
        };
        let ok = build(
            r#","volumes":[{"source":"data","target":"/data","kind":"volume"}]"#,
            bridge,
        );
        assert!(validate_spec(&ok, &config).is_ok());
        assert!(uses_host_network(&ok));
        assert!(render_compose(&ok, &config).contains("    network_mode: \"host\"\n"));
        // A name that only looks like it, or a release kept under any name.
        for image in [
            "nginx",
            "polaris-release/marketplace-matter-bridge-ab12:0123456789ab",
            "ghcr.io/fjrg2007/polaris-matter-bridge-evil:latest",
            "ghcr.io/fjrg2007/polaris-matter-bridge",
            "ghcr.io/fjrg2007/polaris-matter-bridge@sha256:0123",
            "evil.io/ghcr.io/fjrg2007/polaris-matter-bridge:latest",
            "ghcr.io/fjrg2007/polaris-matter-bridge:",
        ] {
            assert!(
                validate_spec(&build("", image), &config).is_err(),
                "{image}"
            );
        }
        // Anything that reaches the network or the host beyond that.
        for extra in [
            r#","ports":[{"host":8080,"container":80}]"#,
            r#","networks":["polaris-proxy"]"#,
            r#","aliases":["bridge"]"#,
            r#","extraHosts":["host.docker.internal:host-gateway"]"#,
            r#","command":["sh"]"#,
            r#","entrypoint":["sh"]"#,
            r#","devices":["/dev/dri"]"#,
            r#","volumes":[{"source":"data","target":"/data","kind":"bind"}]"#,
            r#","volumes":[{"source":"data","target":"/data","kind":"nas"}]"#,
        ] {
            assert!(
                validate_spec(&build(extra, bridge), &config).is_err(),
                "{extra}"
            );
        }
    }

    #[test]
    fn the_registry_must_vouch_for_the_bridge_image() {
        assert!(has_bridge_repo_digest(
            br#"["ghcr.io/fjrg2007/polaris-matter-bridge@sha256:0123abcd"]"#
        ));
        assert!(!has_bridge_repo_digest(b"[]"));
        assert!(!has_bridge_repo_digest(b"null"));
        assert!(!has_bridge_repo_digest(b"not json"));
        assert!(!has_bridge_repo_digest(
            br#"["ghcr.io/other/polaris-matter-bridge@sha256:0123","docker.io/x@sha256:1"]"#
        ));
    }

    #[test]
    fn accepts_the_camel_case_the_dashboard_sends() {
        // The dashboard renders one spec for both paths, in camelCase; a snake_case
        // struct silently refused every service that carried one of these.
        let s = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx","dependsOn":["db"],"healthcheck":{"test":["CMD","true"],"startPeriod":10}}]}"#,
        );
        let service = &s.services[0];
        assert_eq!(service.depends_on, vec!["db".to_string()]);
        assert_eq!(service.healthcheck.as_ref().unwrap().start_period, Some(10));
    }

    #[test]
    fn validates_a_good_spec() {
        let config = test_config();
        let s = spec(
            r#"{"project":"proj","services":[{"name":"web","image":"nginx:1.27","env":{"PORT":"3000"},"networks":["polaris-proxy"]}],"networks":["polaris-proxy"]}"#,
        );
        assert!(validate_spec(&s, &config).is_ok());
    }

    #[test]
    fn rejects_bad_names_and_images() {
        let config = test_config();
        let bad_name = spec(r#"{"project":"p","services":[{"name":"../x","image":"nginx"}]}"#);
        assert!(validate_spec(&bad_name, &config).is_err());
        let bad_image =
            spec(r#"{"project":"p","services":[{"name":"a","image":"nginx; rm -rf /"}]}"#);
        assert!(validate_spec(&bad_image, &config).is_err());
        let bad_project =
            spec(r#"{"project":"Bad Proj","services":[{"name":"a","image":"nginx"}]}"#);
        assert!(validate_spec(&bad_project, &config).is_err());
    }

    #[test]
    fn mounts_a_service_file_read_only_and_never_over_a_volume() {
        let config = test_config();
        let id = "a".repeat(32);
        let with = |path: &str| {
            spec(&format!(
                r#"{{"project":"p","services":[{{"name":"a","image":"nginx",
                "volumes":[{{"source":"data","target":"/data","kind":"volume"}}],
                "files":[{{"id":"{id}","path":"{path}","content":"x: $HOME\n"}}]}}]}}"#
            ))
        };
        let ok = with("/etc/app.yml");
        assert!(validate_spec(&ok, &config).is_ok());
        let source = service_files::dir(&config.mount_root, "p").join(&id);
        assert!(render_compose(&ok, &config).contains(&yaml_quote(&format!(
            "{}:/etc/app.yml:ro",
            source.to_string_lossy()
        ))));
        assert!(validate_spec(&with("/data"), &config).is_err());
        assert!(validate_spec(&with("/etc/../x"), &config).is_err());
        let stolen = spec(
            r#"{"project":"p","services":[{"name":"a","image":"nginx","volumes":[{"source":".service-files/other","target":"/d","kind":"nas"}]}]}"#,
        );
        assert!(validate_spec(&stolen, &config).is_err());
    }

    #[test]
    fn a_read_only_container_writes_to_its_temporary_folders_alone() {
        let config = test_config();
        let with = |tmpfs: &str| {
            spec(&format!(
                r#"{{"project":"p","services":[{{"name":"a","image":"nginx","readOnly":true,
                "volumes":[{{"source":"data","target":"/data","kind":"volume"}}],
                "tmpfs":[{tmpfs}]}}]}}"#
            ))
        };
        let ok = with(r#""/tmp","/var/cache/nginx""#);
        assert!(validate_spec(&ok, &config).is_ok());
        let rendered = render_compose(&ok, &config);
        assert!(rendered.contains("    read_only: true\n"));
        assert!(rendered.contains("      - type: tmpfs\n        target: \"/tmp\"\n"));
        for bad in [
            r#""/""#,
            r#""tmp""#,
            r#""/tmp/""#,
            r#""/a/../b""#,
            r#""/proc/x""#,
            r#""/a b""#,
            r#""/data""#,
            r#""/tmp","/tmp""#,
        ] {
            assert!(validate_spec(&with(bad), &config).is_err(), "{bad}");
        }
        let open = spec(r#"{"project":"p","services":[{"name":"a","image":"nginx"}]}"#);
        assert!(!render_compose(&open, &config).contains("read_only"));
    }

    #[test]
    fn reads_the_user_an_image_runs_as() {
        let user = |raw: &str| image_user(&serde_json::from_str(raw).unwrap());
        assert_eq!(user(r#"{"User":"node"}"#), "node");
        assert_eq!(user(r#"{"User":""}"#), "");
        assert_eq!(user("{}"), "");
    }

    #[test]
    fn rejects_bind_escaping_volume_root() {
        let config = test_config();
        let escape = spec(
            r#"{"project":"p","services":[{"name":"a","image":"nginx","volumes":[{"source":"../../etc","target":"/data","kind":"bind"}]}]}"#,
        );
        assert!(validate_spec(&escape, &config).is_err());
    }

    #[test]
    fn accepts_nas_under_mount_root() {
        // A NAS-backed bind confines its source under the mount root (where
        // storage connections live at `<mount_root>/<connectionId>/...`).
        let config = test_config();
        let ok = spec(
            r#"{"project":"p","services":[{"name":"a","image":"nginx","volumes":[{"source":"conn-1/secrets","target":"/app/secrets","kind":"nas"}]}]}"#,
        );
        assert!(validate_spec(&ok, &config).is_ok());
        // And it renders under the mount root, never as an arbitrary host path.
        // Build the expected YAML scalar through the same yaml_quote path so the
        // check is platform-agnostic (Windows backslashes get escaped identically).
        let yaml = render_compose(&ok, &config);
        let source = config
            .mount_root
            .join("conn-1/secrets")
            .to_string_lossy()
            .into_owned();
        let expected = yaml_quote(&format!("{source}:/app/secrets"));
        assert!(yaml.contains(&expected));
    }

    #[test]
    fn rejects_nas_escaping_mount_root() {
        let config = test_config();
        let escape = spec(
            r#"{"project":"p","services":[{"name":"a","image":"nginx","volumes":[{"source":"../../etc","target":"/data","kind":"nas"}]}]}"#,
        );
        assert!(validate_spec(&escape, &config).is_err());
    }

    #[test]
    fn rejects_control_chars_in_env() {
        let config = test_config();
        let s = spec(
            r#"{"project":"p","services":[{"name":"a","image":"nginx","env":{"K":"v\nINJECT"}}]}"#,
        );
        assert!(validate_spec(&s, &config).is_err());
    }

    #[test]
    fn renders_the_weights_and_limits_of_a_runner_that_yields() {
        let spec = spec(
            r#"{"project":"p","services":[{"name":"run","image":"nginx","fenced":true,"cpus":2,"memoryMb":2048,"cpuShares":2,"blkioWeight":10,"oomScoreAdj":500}]}"#,
        );
        assert!(validate_spec(&spec, &test_config()).is_ok());
        let rendered = render_compose(&spec, &test_config());
        for line in [
            "    cpu_shares: 2\n",
            "    blkio_config:\n      weight: 10\n",
            "    oom_score_adj: 500\n",
            "          memory: 2048M\n",
        ] {
            assert!(rendered.contains(line), "missing {line}");
        }
    }

    #[test]
    fn refuses_weights_that_would_raise_a_container() {
        for weights in [
            r#""cpuShares":4096"#,
            r#""blkioWeight":1000"#,
            r#""oomScoreAdj":2000"#,
        ] {
            let spec = spec(&format!(
                r#"{{"project":"p","services":[{{"name":"web","image":"nginx",{weights}}}]}}"#
            ));
            assert!(validate_spec(&spec, &test_config()).is_err(), "{weights}");
        }
    }

    #[test]
    fn renders_quoted_scalars() {
        let config = test_config();
        let s = spec(
            r#"{"project":"p","services":[{"name":"web","image":"nginx:1.27","env":{"A":"b"},"ports":[{"host":8080,"container":80}],"labels":{"traefik.enable":"true"},"networks":["polaris-proxy"]}],"networks":["polaris-proxy"]}"#,
        );
        let yaml = render_compose(&s, &config);
        assert!(yaml.contains("image: \"nginx:1.27\""));
        assert!(yaml.contains("- \"A=b\""));
        assert!(yaml.contains("- \"8080:80\""));
        assert!(yaml.contains("- \"traefik.enable=true\""));
        assert!(yaml.contains("external: true"));
    }

    #[test]
    fn yaml_quote_escapes() {
        assert_eq!(yaml_quote("a\"b\\c"), "\"a\\\"b\\\\c\"");
    }

    #[test]
    fn container_ref_charset() {
        assert!(valid_container_ref("abc123"));
        assert!(valid_container_ref("web.1"));
        assert!(!valid_container_ref("../x"));
        assert!(!valid_container_ref("a b"));
    }

    #[test]
    fn parses_exposed_tcp_ports() {
        // A single tcp port (the common, unambiguous case).
        assert_eq!(
            exposed_ports(&serde_json::json!({"5601/tcp":{}})),
            vec![5601]
        );
        // udp is ignored; tcp ports come back sorted.
        assert_eq!(
            exposed_ports(&serde_json::json!({"80/tcp":{},"53/udp":{},"443/tcp":{}})),
            vec![80, 443]
        );
        // No exposed ports (docker emits null) or garbage -> empty.
        assert!(exposed_ports(&serde_json::Value::Null).is_empty());
        assert!(exposed_ports(&serde_json::json!("text")).is_empty());
    }
}
