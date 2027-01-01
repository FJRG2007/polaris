//! API v1 route handlers and shared application state.
//!
//! Every handler returns an [`http::Response`]; none may panic on bad input.
//! Client-facing error text is deliberately generic so internal detail (paths,
//! errno strings) never leaks to the caller; that detail goes to the daemon's
//! stderr instead, where an operator reading its log can still see it.

use std::collections::HashMap;
use std::io::Read;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::Deserialize;

use crate::addresses;
use crate::config::Config;
use crate::deploy::{self, DeploySpec};
use crate::disk_health;
use crate::docker;
use crate::gpu;
use crate::guard;
use crate::host_security;
use crate::http::{Request, Response};
use crate::networks;
use crate::security::{self, PathError};
use crate::ups;

/// Body cap for control endpoints (JSON). `fs` PUT is streamed and not bound by
/// this. 16 MiB is far more than any control payload needs while still refusing
/// a memory-exhaustion attempt.
const MAX_CONTROL_BODY: u64 = 16 * 1024 * 1024;

/// Shared, thread-safe daemon state. One instance is created at startup and
/// shared (via `Arc`) across every accepted connection.
pub struct AppState {
    pub config: Config,
    /// The bearer token generated this run. Never logged.
    pub token: String,
    /// Active mounts this daemon created, id -> resolved target. Needed to
    /// unmount by id later. enigma: in-memory only, so a daemon restart forgets
    /// mounts it made (the kernel keeps them). Upgrade path: reconcile against
    /// /proc/mounts on start if restart-survival becomes a requirement.
    mounts: Mutex<HashMap<String, PathBuf>>,
}

impl AppState {
    pub fn new(config: Config, token: String) -> Self {
        Self {
            config,
            token,
            mounts: Mutex::new(HashMap::new()),
        }
    }
}

/// Probe the host for the capabilities the full edition exposes. Cheap, purely
/// presence-based checks; run per health request so a socket appearing later is
/// reflected without restarting the daemon.
fn capabilities(config: &Config) -> serde_json::Value {
    let path_exists = |p: &str| std::path::Path::new(p).exists();
    let kubernetes = std::env::var("KUBECONFIG").is_ok_and(|v| !v.is_empty())
        || path_exists("/var/run/secrets/kubernetes.io");
    serde_json::json!({
        // The raw host-file API is gone (nothing used it, and it could reach
        // the whole disk). The key stays because a dashboard requires it to
        // read this answer at all.
        "hostFilesystem": false,
        "nativeMounts": true,
        "docker": config.docker_socket.exists(),
        "deploy": config.docker_socket.exists(),
        // Creates the private networks a deploy spec names. Reported so a dashboard
        // newer than this daemon keeps its services on the shared network rather
        // than naming one this daemon would not create.
        "privateNetworks": config.docker_socket.exists(),
        // Gives each service its private names (`<name>.polaris.internal`) on a
        // network of their own, and runs the forwarder that answers port 80 for
        // it. A dashboard newer than this daemon leaves both out until it updates.
        "privateNames": config.docker_socket.exists(),
        "limitedNetworks": config.docker_socket.exists(),
        // Creates `polaris-net-i...` networks `--internal` and attaches only the
        // dashboard to them, so a Code session whose environment limits its
        // network can be sealed behind its egress proxy. A dashboard refuses to
        // start such a session beside a daemon that does not say this.
        "sealedNetworks": config.docker_socket.exists(),
        // Takes `on-failure:N` (1-100) as a restart policy, so a service stops
        // being retried after N failures. A dashboard newer than this daemon
        // sends plain `on-failure`, retried without a count, until it updates.
        "countedRestart": true,
        // Takes `devices` (`/dev/dri`, its render nodes, `/dev/kfd`) and
        // `groupAdd` on a service, so llama.cpp's Vulkan and ROCm builds reach
        // an AMD or Intel card. A dashboard newer than this daemon runs such a
        // model on the processor until it updates.
        "gpuDevices": true,
        // Passes a Dockerfile build its target stage and ARG values
        // (`X-Polaris-Target`, `X-Polaris-Build-Args`). An older daemon ignores
        // both headers, so a dashboard refuses such a build there instead.
        "buildOptions": true,
        // Builds without the cache when asked (`X-Polaris-No-Cache`). An older
        // daemon ignores the header, so a dashboard refuses such a build there.
        "buildNoCache": true,
        // Writes a service's `files` on the host and mounts them read-only. An
        // older daemon refuses a spec that carries any, so a dashboard says so
        // before asking.
        "serviceFiles": true,
        // Pauses, resizes and saves a Code session's machine, and removes a
        // saved one (`session_machine`). A dashboard offers none of these
        // beside a daemon that does not say this.
        "sessionMachines": true,
        // Takes `readOnly` and `tmpfs` on a service, and says which user an image
        // runs as. An older daemon refuses a spec that carries either, so a
        // dashboard says so before asking.
        "hardening": true,
        // Lets Polaris's own Matter bridge image, and nothing else, run on the
        // host's network (mDNS discovery needs it). A dashboard newer than this
        // daemon keeps the bridge on an isolated network until it updates.
        "hostNetwork": true,
        "kubernetes": kubernetes,
        "systemd": path_exists("/run/systemd/system"),
        "autoUpdate": config.auto_update,
        // `/v1/ups` can find and drive a UPS: NUT is installed on first use.
        "ups": ups::nut_available(),
        // `/v1/host/disk-health` reads each disk's NVMe health log, the kernel's
        // I/O errors and each filesystem's error count. A dashboard newer than
        // this daemon has no reading of this machine's disks until it updates.
        "diskHealth": true,
        // Watches this machine for a container about to take it down and holds
        // it back (`/v1/host/guard`). A dashboard newer than this daemon says an
        // update adds it.
        "guard": config.docker_socket.exists(),
    })
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum MountKind {
    Smb,
    Nfs,
}

/// A request to forward to the Docker socket. Only `method` and `path` are
/// accepted; no request body is ever relayed (the allowlisted endpoints take
/// none), which removes an entire class of forwarding surface.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct DockerProxyRequest {
    method: String,
    path: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct DownRequest {
    project: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct PullRequest {
    image: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ExportImageRequest {
    image: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct InspectImageRequest {
    image: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct LoginRequest {
    #[serde(default)]
    registry: String,
    username: String,
    password: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct LogsRequest {
    container: String,
    #[serde(default)]
    follow: bool,
    tail: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
// cmd/tty are forwarded to the socket only on unix; unused on the dev shim.
#[cfg_attr(not(unix), allow(dead_code))]
struct ExecCreateRequest {
    container: String,
    cmd: Vec<String>,
    #[serde(default)]
    tty: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct FsReadRequest {
    container: String,
    argv: Vec<String>,
}

/// One change to a container's files, named rather than commanded.
///
/// `op` is a word from a closed set and never a command: the daemon builds the
/// argv itself, so nothing that arrives over the wire chooses what runs. That is
/// the same shape the volume wipe has, and it is why this endpoint can exist at
/// all beside an `fs/read` whose whole design is an allowlist.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct FsMutateRequest {
    container: String,
    /// `mkdir`, `rename` or `remove`.
    op: String,
    path: String,
    /// Where a rename lands. Absent for the other two.
    #[serde(default)]
    to: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct WorldTrimRequest {
    container: String,
    /// The world folder, inside the container.
    world: String,
    /// Keep a chunk with more than this many ticks of inhabited time. Nought
    /// keeps everything anybody has ever stood in.
    #[serde(default)]
    keep_ticks: u64,
    /// Chunks to keep around spawn and around where each player was.
    #[serde(default)]
    keep_radius: u32,
    /// Measure without changing anything.
    #[serde(default)]
    dry_run: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ExecRunRequest {
    container: String,
    argv: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct VolumeWipeRequest {
    container: String,
    path: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ExecResizeRequest {
    #[serde(rename = "execId")]
    exec_id: String,
    width: u32,
    height: u32,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct MountRequest {
    id: String,
    // Selects the `-t` filesystem type in run_mount (unix only).
    #[cfg_attr(not(unix), allow(dead_code))]
    kind: MountKind,
    source: String,
    target: String,
    options: Option<String>,
    // CIFS credentials. When present they are written to a 0600 credentials file
    // and passed via `credentials=<file>`, never on the mount command line.
    #[cfg_attr(not(unix), allow(dead_code))]
    #[serde(default)]
    username: Option<String>,
    #[cfg_attr(not(unix), allow(dead_code))]
    #[serde(default)]
    password: Option<String>,
}

/// Route a request to its handler. `body` is a reader bounded to the request's
/// declared `Content-Length`; handlers that consume a body read from it.
pub fn dispatch<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let path = req.path.as_str();
    match (req.method.as_str(), path) {
        ("GET", "/v1/health") => health(state),
        ("POST", "/v1/mounts") => mount_create(state, req, body),
        ("POST", "/v1/update") => update(state),
        ("POST", "/v1/docker") => docker_proxy(state, req, body),
        ("POST", "/v1/deploy/up") => deploy_up(state, req, body),
        ("POST", "/v1/deploy/down") => deploy_down(state, req, body),
        ("POST", "/v1/deploy/stack/up") => deploy_stack_up(state, req, body),
        ("POST", "/v1/deploy/stack/down") => deploy_stack_down(state, req, body),
        ("POST", "/v1/deploy/pull") => deploy_pull(state, req, body),
        ("POST", "/v1/deploy/image/export") => deploy_image_export(req, body),
        ("POST", "/v1/deploy/image/import") => deploy_image_import(state, req, body),
        ("POST", "/v1/deploy/inspect") => deploy_inspect(req, body),
        ("POST", "/v1/deploy/login") => deploy_login(state, req, body),
        ("POST", "/v1/deploy/logs") => deploy_logs(state, req, body),
        ("POST", "/v1/deploy/build") => deploy_build(state, req, body),
        ("POST", "/v1/deploy/exec/create") => deploy_exec_create(state, req, body),
        ("POST", "/v1/deploy/exec/run") => deploy_exec_run(req, body),
        ("POST", "/v1/deploy/exec/resize") => deploy_exec_resize(state, req, body),
        ("POST", "/v1/deploy/fs/read") => deploy_fs_read(req, body),
        ("POST", "/v1/deploy/fs/write") => deploy_fs_write(state, req, body),
        ("POST", "/v1/deploy/fs/mutate") => deploy_fs_mutate(req, body),
        ("POST", "/v1/deploy/world/trim") => deploy_world_trim(req, body),
        ("POST", "/v1/deploy/volume/wipe") => deploy_volume_wipe(req, body),
        ("POST", "/v1/deploy/networks/reconcile") => deploy_networks_reconcile(state, req, body),
        ("POST", "/v1/deploy/networks/cut") => deploy_networks_cut(state, req, body),
        ("POST", "/v1/deploy/dirs") => deploy_dirs_list(state),
        ("POST", "/v1/deploy/dirs/remove") => deploy_dirs_remove(state, req, body),
        ("POST", "/v1/host/security") => host_security_run(req, body),
        ("GET", "/v1/host/gpu") => host_gpu(),
        ("GET", "/v1/host/disk-health") => host_disk_health(),
        ("GET", "/v1/host/guard") => host_guard_read(state),
        ("POST", "/v1/host/guard") => host_guard_set(state, req, body),
        ("GET", "/v1/host/addresses") => host_addresses(),
        ("GET", "/v1/host/legs") => host_legs_read(),
        ("POST", "/v1/host/legs") => host_legs_apply(state, req, body),
        ("POST", "/v1/host/legs/probe") => host_legs_probe(req, body),
        ("POST", "/v1/host/legs/neighbors") => host_legs_neighbors(req, body),
        ("GET", "/v1/ups") => ups_list(),
        ("POST", "/v1/ups/snmp") => ups_snmp(req, body),
        ("POST", "/v1/ups/snmp/set") => ups_snmp_set(req, body),
        ("POST", "/v1/ups/command") => ups_command(req, body),
        ("POST", "/v1/ups/set") => ups_set(req, body),
        ("POST", "/v1/ups/netserver") => ups_netserver(req, body),
        ("POST", "/v1/host/poweroff") => host_poweroff(req, body),
        ("POST", "/v1/host/dish") => host_dish(req, body),
        ("POST", "/v1/host/security/image") => host_security_image(req, body),
        ("DELETE", _) if path.starts_with("/v1/mounts/") => {
            mount_delete(state, &path["/v1/mounts/".len()..])
        }
        _ if path.starts_with("/v1/k8s/") => {
            Response::not_implemented("kubernetes control not yet implemented")
        }
        _ if path.starts_with("/v1/systemd/") => {
            Response::not_implemented("systemd control not yet implemented")
        }
        _ => Response::not_found(),
    }
}

fn health(state: &AppState) -> Response {
    let body = serde_json::json!({
        "version": env!("CARGO_PKG_VERSION"),
        "capabilities": capabilities(&state.config),
    });
    Response::json(200, "OK", &body)
}

/// Trigger a host-side update + redeploy. Runs the operator-configured update
/// command detached (in its own session) so it survives this daemon being
/// recreated by the redeploy it kicks off. Gated on the auto-update capability;
/// reports not-implemented when no command is configured.
fn update(state: &AppState) -> Response {
    if !state.config.auto_update {
        return Response::forbidden("auto-update is disabled on this host");
    }
    let cmd = match state.config.update_cmd.as_deref() {
        Some(cmd) => cmd,
        None => {
            return Response::not_implemented(
                "no update command configured (set POLARIS_HOSTD_UPDATE_CMD)",
            );
        }
    };
    match spawn_update(cmd) {
        Ok(()) => Response::json(202, "Accepted", &serde_json::json!({ "status": "started" })),
        Err(_) => Response::json(
            500,
            "Internal Server Error",
            &serde_json::json!({ "error": "failed to start the update" }),
        ),
    }
}

/// Spawn the update command detached from this process. `setsid` puts it in a new
/// session so a redeploy that recreates this daemon does not kill the update
/// mid-flight; stdio is discarded. The command is the operator's own configured
/// string - no network input ever reaches it.
#[cfg(unix)]
fn spawn_update(cmd: &str) -> std::io::Result<()> {
    use std::process::{Command, Stdio};
    Command::new("setsid")
        .arg("sh")
        .arg("-c")
        .arg(cmd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
}

#[cfg(not(unix))]
fn spawn_update(_cmd: &str) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "update is only supported on unix hosts",
    ))
}

/// Proxy an allowlisted Docker Engine API call. The body is a `{ method, path }`
/// envelope; the pair is validated against a fixed allowlist before anything is
/// forwarded, and the Docker reply is returned wrapped as
/// `{ status, body }` so the Docker status never masquerades as this daemon's
/// own HTTP status. The Docker response is untrusted: it is passed back verbatim
/// as a string, never parsed or acted on here.
fn docker_proxy<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: DockerProxyRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid docker proxy request body"),
    };

    if let Some(operation) = crate::session_machine::parse(&request.method, &request.path) {
        return engine_answer(crate::session_machine::run(
            &state.config.docker_socket,
            &operation,
        ));
    }

    let allowed = match docker::validate(&request.method, &request.path) {
        Ok(a) => a,
        Err(msg) => return Response::forbidden(msg),
    };

    engine_answer(docker::forward(&state.config.docker_socket, &allowed))
}

/// An engine reply wrapped as `{ status, body }`, so the engine's status never
/// masquerades as this daemon's own.
fn engine_answer(answer: std::io::Result<(u16, Vec<u8>)>) -> Response {
    match answer {
        Ok((status, body)) => Response::json(
            200,
            "OK",
            &serde_json::json!({
                "status": status,
                "body": String::from_utf8_lossy(&body),
            }),
        ),
        Err(e) if e.kind() == std::io::ErrorKind::Unsupported => {
            Response::not_implemented("docker proxy is only supported on unix hosts")
        }
        Err(_) => Response::text(502, "Bad Gateway", "could not reach the docker socket"),
    }
}

/// Deploy a validated compose project on the local host, streaming `docker
/// compose up` output. The spec is structured (never raw YAML), validated, and
/// rendered here, so the web container can only ever request Polaris-shaped
/// containers.
fn deploy_up<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let spec: DeploySpec = match serde_json::from_slice(&raw) {
        Ok(s) => s,
        Err(_) => return Response::bad_request("invalid deploy spec"),
    };
    if let Err(msg) = deploy::validate_spec(&spec, &state.config) {
        return Response::bad_request(&msg);
    }
    // The Matter bridge alone may share the host's network, and only once the
    // registry has vouched for the image (see the module doc of `deploy`).
    if let Err(msg) = deploy::verify_host_network_image(&spec) {
        return Response::text(409, "Conflict", &msg);
    }
    // Private networks the spec names are created here, because compose refuses to
    // join one another project created (see `networks`).
    if let Err(msg) = networks::ensure(
        &spec.networks,
        false,
        networks::is_connector_project(&spec.project),
    ) {
        return Response::text(502, "Bad Gateway", &msg);
    }
    // A share that is not mounted is refused here, not bound: the volume would be
    // an empty folder on this machine's own disk, and what is written to it
    // would never reach the share.
    #[cfg(unix)]
    if let Ok(table) = std::fs::read_to_string("/proc/self/mountinfo") {
        let points = deploy::nas_mount_points(&spec, &state.config);
        let missing = deploy::unmounted_points(&table, &points);
        if !missing.is_empty() {
            let names: Vec<String> = missing
                .iter()
                .map(|point| point.to_string_lossy().into_owned())
                .collect();
            return Response::text(
                409,
                "Conflict",
                &format!(
                    "the share for a volume is not mounted on this machine ({}); not starting onto an empty folder",
                    names.join(", ")
                ),
            );
        }
    }
    if let Err(e) = deploy::write_service_files(&state.config, &spec) {
        eprintln!("writing the files of {} failed: {e}", spec.project);
        return Response::text(502, "Bad Gateway", "could not write the service's files");
    }
    let yaml = deploy::render_compose(&spec, &state.config);
    match deploy::compose_up(&state.config, &spec.project, &yaml) {
        Ok(reader) => stream_response(reader),
        Err(e) => {
            eprintln!("compose up for {} failed: {e}", spec.project);
            Response::text(502, "Bad Gateway", "could not start docker compose")
        }
    }
}

/// The private networks the dashboard still has a use for.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct NetworksReconcileRequest {
    keep: Vec<String>,
}

/// The most names one reconcile may carry: one per environment and one per
/// service, with room to spare, and a bound on what a request can make this walk.
const MAX_KEPT_NETWORKS: usize = 20_000;

/// Keep this machine's private networks in line with what the dashboard still
/// uses: attach Polaris's own containers to each wanted one and remove the rest
/// (see `networks::reconcile`). Every name is checked against the private shape,
/// so nothing sent here can name any other network.
fn deploy_networks_reconcile<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    if !state.config.docker_socket.exists() {
        return Response::not_implemented("docker is not available on this host");
    }
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: NetworksReconcileRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid reconcile request"),
    };
    if request.keep.len() > MAX_KEPT_NETWORKS {
        return Response::bad_request("too many networks");
    }
    if request
        .keep
        .iter()
        .any(|name| !networks::is_private_network(name))
    {
        return Response::bad_request("invalid network name");
    }
    let report = networks::reconcile(&request.keep);
    Response::json(
        200,
        "OK",
        &serde_json::json!({
            "kept": report.kept,
            "removed": report.removed,
            "ipv6": report.ipv6,
        }),
    )
}

/// A link network to close now.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct NetworkCutRequest {
    name: String,
}

/// Close a link between two projects at once (see `networks::cut`). Only a link
/// network can be named; answers how many containers were taken off it.
fn deploy_networks_cut<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    if !state.config.docker_socket.exists() {
        return Response::not_implemented("docker is not available on this host");
    }
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: NetworkCutRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid cut request"),
    };
    if !networks::is_link_network(&request.name) {
        return Response::bad_request("invalid network name");
    }
    match networks::cut(&request.name) {
        Ok(disconnected) => Response::json(
            200,
            "OK",
            &serde_json::json!({ "disconnected": disconnected }),
        ),
        Err(msg) => Response::text(502, "Bad Gateway", &msg),
    }
}

/// The application compose directories under the deploy root (see `deploy_dirs`).
fn deploy_dirs_list(state: &AppState) -> Response {
    match crate::deploy_dirs::list(&state.config.deploy_root) {
        Ok(projects) => Response::json(200, "OK", &serde_json::json!({ "projects": projects })),
        // No deploy root yet is no directories, not a failure.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Response::json(200, "OK", &serde_json::json!({ "projects": [] }))
        }
        Err(_) => Response::text(502, "Bad Gateway", "could not read the deploy directory"),
    }
}

/// One application compose directory to remove.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct DirRemoveRequest {
    project: String,
}

/// Remove one application compose directory the dashboard named.
fn deploy_dirs_remove<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: DirRemoveRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid remove request"),
    };
    if !crate::deploy_dirs::is_app_project(&request.project) {
        return Response::bad_request("invalid project name");
    }
    // A directory a container still belongs to is a live install's, not a
    // leftover; and an engine that will not say is not permission either.
    match crate::deploy_dirs::project_in_use(&request.project) {
        Some(false) => {}
        Some(true) => return Response::text(409, "Conflict", "project still has containers"),
        None => {
            return Response::text(
                502,
                "Bad Gateway",
                "could not check the project's containers",
            )
        }
    }
    match crate::deploy_dirs::remove(&state.config.deploy_root, &request.project) {
        Ok(removed) => {
            crate::service_files::forget(&state.config.mount_root, &request.project);
            Response::json(200, "OK", &serde_json::json!({ "removed": removed }))
        }
        Err(msg) => Response::text(502, "Bad Gateway", &msg),
    }
}

/// Deploy a validated spec onto a swarm via `docker stack deploy`, streaming
/// output. Same structured spec as compose up; replicas are honored by swarm.
fn deploy_stack_up<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let spec: DeploySpec = match serde_json::from_slice(&raw) {
        Ok(s) => s,
        Err(_) => return Response::bad_request("invalid deploy spec"),
    };
    if let Err(msg) = deploy::validate_spec(&spec, &state.config) {
        return Response::bad_request(&msg);
    }
    if deploy::uses_host_network(&spec) {
        return Response::bad_request("a swarm stack cannot share the host's network");
    }
    if let Err(msg) = networks::ensure(
        &spec.networks,
        true,
        networks::is_connector_project(&spec.project),
    ) {
        return Response::text(502, "Bad Gateway", &msg);
    }
    if let Err(e) = deploy::write_service_files(&state.config, &spec) {
        eprintln!("writing the files of {} failed: {e}", spec.project);
        return Response::text(502, "Bad Gateway", "could not write the service's files");
    }
    let yaml = deploy::render_compose(&spec, &state.config);
    match deploy::stack_up(&state.config, &spec.project, &yaml) {
        Ok(reader) => stream_response(reader),
        Err(_) => Response::text(502, "Bad Gateway", "could not deploy the stack"),
    }
}

fn deploy_stack_down<R: Read>(_state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: DownRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid down request"),
    };
    if !deploy::valid_project(&request.project) {
        return Response::bad_request("invalid project name");
    }
    match deploy::stack_down(&request.project) {
        Ok(reader) => stream_response(reader),
        Err(_) => Response::text(502, "Bad Gateway", "could not remove the stack"),
    }
}

fn deploy_down<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: DownRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid down request"),
    };
    if !deploy::valid_project(&request.project) {
        return Response::bad_request("invalid project name");
    }
    match deploy::compose_down(&state.config, &request.project) {
        Ok(reader) => stream_response(reader),
        Err(_) => Response::text(502, "Bad Gateway", "could not stop the project"),
    }
}

fn deploy_pull<R: Read>(_state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: PullRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid pull request"),
    };
    if !deploy::valid_image(&request.image) {
        return Response::bad_request("invalid image reference");
    }
    match deploy::pull(&request.image) {
        Ok(reader) => stream_response(reader),
        Err(_) => Response::text(502, "Bad Gateway", "could not pull the image"),
    }
}

/// Hand out a kept release image as a gzipped archive, for a service that was
/// built on this machine and runs on another. Only images under the release
/// repository: nothing an operator pulled or built by hand leaves this way.
fn deploy_image_export<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: ExportImageRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid export request"),
    };
    if !deploy::valid_release_image(&request.image) {
        return Response::bad_request("only a kept release image can be exported");
    }
    match deploy::export_image(&request.image) {
        Ok(reader) => {
            Response::stream(200, "OK", reader).with_header("Content-Type", "application/gzip")
        }
        Err(_) => Response::text(502, "Bad Gateway", "could not export the image"),
    }
}

/// A unique name for a staged upload, so two at once never share a file.
fn staged_name(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!(
        "{prefix}-{}-{nanos}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

/// Take in a gzipped `docker save` archive of kept release images built on another
/// machine, and load it. Staged to disk under the deploy root, bounded, and read
/// for what it would load before anything is loaded: an archive naming any image
/// outside the release repository is refused whole.
fn deploy_image_import<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    const MAX_ARCHIVE: u64 = 16 * 1024 * 1024 * 1024;
    if req.content_length == 0 {
        return Response::bad_request("an image archive is required");
    }
    if req.content_length > MAX_ARCHIVE {
        return Response::text(
            413,
            "Payload Too Large",
            "the image archive is larger than 16 GB",
        );
    }
    let dir = state.config.deploy_root.join("_images");
    if std::fs::create_dir_all(&dir).is_err() {
        return Response::server_error();
    }
    let staged = dir.join(format!("{}.tar.gz", staged_name("import")));
    let mut file = match std::fs::File::create(&staged) {
        Ok(f) => f,
        Err(_) => return Response::server_error(),
    };
    let mut limited = body.take(req.content_length);
    let copied = std::io::copy(&mut limited, &mut file);
    drop(file);
    if !matches!(copied, Ok(n) if n == req.content_length) {
        let _ = std::fs::remove_file(&staged);
        return Response::bad_request("the image archive arrived incomplete");
    }
    if !deploy::archive_is_release(&staged) {
        let _ = std::fs::remove_file(&staged);
        return Response::bad_request("the archive holds something other than kept release images");
    }
    let reopened = match std::fs::File::open(&staged) {
        Ok(f) => f,
        Err(_) => return Response::server_error(),
    };
    // The child holds its own descriptor, so the name can go now.
    let _ = std::fs::remove_file(&staged);
    match deploy::load_image(reopened) {
        Ok(reader) => stream_response(reader),
        Err(_) => Response::text(502, "Bad Gateway", "could not load the image"),
    }
}

/// Report a locally present image's declared exposed TCP ports, so a deploy can
/// default an app's container port to what the image listens on. Read-only: it
/// inspects an already-pulled image and neither pulls nor runs anything.
fn deploy_inspect<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: InspectImageRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid inspect request"),
    };
    if !deploy::valid_image(&request.image) {
        return Response::bad_request("invalid image reference");
    }
    match deploy::inspect_image(&request.image) {
        Ok((ports, user)) => Response::json(
            200,
            "OK",
            &serde_json::json!({ "exposedPorts": ports, "user": user }),
        ),
        Err(_) => Response::text(502, "Bad Gateway", "could not inspect the image"),
    }
}

fn deploy_login<R: Read>(_state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: LoginRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid login request"),
    };
    if !deploy::valid_registry(&request.registry)
        || !deploy::valid_registry_username(&request.username)
    {
        return Response::bad_request("invalid registry or username");
    }
    if request.password.is_empty() || request.password.len() > 4096 {
        return Response::bad_request("invalid password");
    }
    match deploy::login(&request.registry, &request.username, &request.password) {
        Ok(true) => Response::empty(204, "No Content"),
        Ok(false) => Response::text(502, "Bad Gateway", "registry login failed"),
        Err(_) => Response::text(502, "Bad Gateway", "could not run registry login"),
    }
}

fn deploy_logs<R: Read>(_state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: LogsRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid logs request"),
    };
    if !deploy::valid_container_ref(&request.container) {
        return Response::bad_request("invalid container reference");
    }
    match deploy::logs(&request.container, request.follow, request.tail) {
        Ok(reader) => stream_response(reader),
        Err(_) => Response::text(502, "Bad Gateway", "could not read container logs"),
    }
}

/// Build an image from a tar context streamed as the request body. The image tag
/// and dockerfile path travel in headers, since hostd strips query strings.
fn deploy_build<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let tag = req.header("x-polaris-tag").unwrap_or("");
    let dockerfile = req.header("x-polaris-dockerfile").unwrap_or("Dockerfile");
    if !deploy::valid_image(tag) {
        return Response::bad_request("invalid or missing X-Polaris-Tag");
    }
    if dockerfile.is_empty()
        || dockerfile.bytes().any(|b| b < 0x20 || b == 0x7f)
        || dockerfile.contains("..")
    {
        return Response::bad_request("invalid X-Polaris-Dockerfile");
    }
    let builder = req.header("x-polaris-builder").unwrap_or("docker");
    if builder != "docker" && builder != "nixpacks" {
        return Response::bad_request("invalid X-Polaris-Builder");
    }
    // Subdirectory of the context the build is rooted at (a monorepo's one app).
    // Confined to the context by the same rules as the dockerfile path: a value that
    // can climb out of it would let a build read the deploy root.
    let root = req.header("x-polaris-root").unwrap_or("");
    if root.bytes().any(|b| b < 0x20 || b == 0x7f)
        || root.contains("..")
        || root.starts_with('/')
        || root.starts_with('\\')
    {
        return Response::bad_request("invalid X-Polaris-Root");
    }

    // A Dockerfile build's target stage and ARG values. Read and refused before
    // the context is taken in, so a bad one costs nothing to send back.
    let mut options = match deploy::parse_build_options(
        req.header("x-polaris-target").unwrap_or(""),
        req.header("x-polaris-build-args").unwrap_or(""),
    ) {
        Ok(options) => options,
        Err(message) => return Response::bad_request(&message),
    };
    options.no_cache = req.header("x-polaris-no-cache") == Some("1");

    // Stream the tar context to a private file under the deploy root, bounded.
    let build_dir = state.config.deploy_root.join("_build");
    if std::fs::create_dir_all(&build_dir).is_err() {
        return Response::server_error();
    }
    let tar_path = build_dir.join(format!("{}.tar", staged_name("ctx")));
    let mut file = match std::fs::File::create(&tar_path) {
        Ok(f) => f,
        Err(_) => return Response::server_error(),
    };
    const MAX_CONTEXT: u64 = 2 * 1024 * 1024 * 1024;
    let mut limited = body.take(req.content_length.min(MAX_CONTEXT));
    if std::io::copy(&mut limited, &mut file).is_err() {
        let _ = std::fs::remove_file(&tar_path);
        return Response::server_error();
    }
    drop(file);

    // Nixpacks needs the context as a directory: unpack the tar, then build (the
    // build script removes the directory when it finishes).
    if builder == "nixpacks" {
        let extract_dir = build_dir.join(staged_name("nixpacks"));
        if std::fs::create_dir_all(&extract_dir).is_err() {
            let _ = std::fs::remove_file(&tar_path);
            return Response::server_error();
        }
        let unpacked = std::process::Command::new("tar")
            .arg("-xf")
            .arg(&tar_path)
            .arg("-C")
            .arg(&extract_dir)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        let _ = std::fs::remove_file(&tar_path);
        if !unpacked {
            let _ = std::fs::remove_dir_all(&extract_dir);
            return Response::text(502, "Bad Gateway", "could not unpack the build context");
        }
        return match deploy::build_nixpacks(tag, &extract_dir, root, options.no_cache) {
            Ok(reader) => stream_response(reader),
            Err(_) => {
                let _ = std::fs::remove_dir_all(&extract_dir);
                Response::text(502, "Bad Gateway", "could not start the build")
            }
        };
    }

    let reopened = match std::fs::File::open(&tar_path) {
        Ok(f) => f,
        Err(_) => return Response::server_error(),
    };
    // The tar file can be removed now; the child holds an open descriptor.
    let _ = std::fs::remove_file(&tar_path);
    match deploy::build(tag, dockerfile, &options, reopened) {
        Ok(reader) => stream_response(reader),
        Err(_) => Response::text(502, "Bad Gateway", "could not start the build"),
    }
}

#[cfg_attr(not(unix), allow(unused_variables))]
fn deploy_exec_create<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: ExecCreateRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid exec request"),
    };
    if !deploy::valid_container_ref(&request.container) {
        return Response::bad_request("invalid container reference");
    }
    #[cfg(unix)]
    {
        match deploy::exec_create(
            &state.config.docker_socket,
            &request.container,
            &request.cmd,
            request.tty,
        ) {
            Ok(id) => Response::json(200, "OK", &serde_json::json!({ "execId": id })),
            Err(_) => Response::text(502, "Bad Gateway", "could not create the exec"),
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (state, request);
        Response::not_implemented("exec is only supported on unix hosts")
    }
}

#[cfg_attr(not(unix), allow(unused_variables))]
fn deploy_exec_resize<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: ExecResizeRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid resize request"),
    };
    if !deploy::valid_container_ref(&request.exec_id) {
        return Response::bad_request("invalid exec id");
    }
    let width = request.width.clamp(1, 500);
    let height = request.height.clamp(1, 300);
    #[cfg(unix)]
    {
        match deploy::exec_resize(&state.config.docker_socket, &request.exec_id, width, height) {
            Ok(()) => Response::empty(200, "OK"),
            Err(_) => Response::text(502, "Bad Gateway", "could not resize the exec"),
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (state, width, height);
        Response::not_implemented("exec is only supported on unix hosts")
    }
}

/// Wrap a streaming reader as a plain-text streamed response.
fn stream_response(reader: Box<dyn std::io::Read + Send>) -> Response {
    Response::stream(200, "OK", reader).with_header("Content-Type", "text/plain; charset=utf-8")
}

/// Read-only container filesystem commands (list/stat/read/tar/measure). argv[0]
/// is held to a small allowlist; the file browser and the volume usage sampler
/// only ever use these. `du` reads sizes and writes nothing, so it belongs to the
/// read set as much as `stat` does.
const FS_READ_ALLOWED: &[&str] = &["ls", "stat", "cat", "tar", "find", "test", "du"];

/// Run a read-only filesystem command inside a container and stream stdout. stderr
/// is dropped so a binary read (cat/tar) is never corrupted by diagnostics.
fn deploy_fs_read<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: FsReadRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid fs read request"),
    };
    if !deploy::valid_container_ref(&request.container) {
        return Response::bad_request("invalid container reference");
    }
    if request.argv.is_empty() || request.argv.len() > 32 {
        return Response::bad_request("argv must have 1-32 elements");
    }
    if !FS_READ_ALLOWED.contains(&request.argv[0].as_str()) {
        return Response::forbidden("command not permitted by the fs read allowlist");
    }
    for arg in &request.argv {
        if arg.len() > 4096 || arg.bytes().any(|b| b == 0) {
            return Response::bad_request("argv element too long or contains a NUL");
        }
    }
    // A stopped container has no process to enter, so the same read is served by
    // borrowing its volumes instead. Which one applies is asked here rather than
    // by the caller: whether a container is up is the daemon's to know, and a
    // control plane that decided from what it last saw would refuse exactly when
    // somebody needs the files most.
    let result = if deploy::container_running(&request.container) {
        deploy::exec_run(&request.container, &request.argv, None, false)
    } else {
        deploy::exec_stopped(&request.container, &request.argv, None, false)
    };
    match result {
        Ok(reader) => Response::stream(200, "OK", reader)
            .with_header("Content-Type", "application/octet-stream"),
        Err(_) => Response::text(502, "Bad Gateway", "could not run the command"),
    }
}

/// The most output a one-shot exec may report back. These commands answer with a
/// status line or an error, so anything past this is a runaway, not a result.
/// Only consumed by the unix `run_in_container`, so it is dead code on a
/// non-unix build.
#[cfg_attr(not(unix), allow(dead_code))]
const EXEC_RUN_MAX_OUTPUT: usize = 16 * 1024;

/// Run a command inside a container, wait for it, and report how it went.
///
/// The interactive endpoint above already opens an arbitrary command in a
/// container, so this grants nothing new; what it adds is an answer a caller can
/// act on - the exit status and the output - which a streamed exec does not
/// give. Provisioning a database inside an engine that is already running is
/// what needs it: the caller has to know whether `CREATE DATABASE` worked.
fn deploy_exec_run<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: ExecRunRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid exec run request"),
    };
    if !deploy::valid_container_ref(&request.container) {
        return Response::bad_request("invalid container reference");
    }
    if request.argv.is_empty() || request.argv.len() > 32 {
        return Response::bad_request("argv must have 1-32 elements");
    }
    for arg in &request.argv {
        if arg.len() > 16384 || arg.bytes().any(|b| b == 0) {
            return Response::bad_request("argv element too long or contains a NUL");
        }
    }
    match run_in_container(&request.container, &request.argv) {
        Ok((code, output)) => {
            let body = serde_json::json!({ "code": code, "output": output });
            Response::json(200, "OK", &body)
        }
        Err(error) => {
            eprintln!("exec run in {} failed: {error}", request.container);
            Response::text(502, "Bad Gateway", "could not run the command")
        }
    }
}

/// `docker exec` the argv and collect what it said. stdout and stderr are joined
/// because the caller wants the reason a statement was refused, and engines put
/// that on either stream depending on the client.
#[cfg(unix)]
fn run_in_container(container: &str, argv: &[String]) -> std::io::Result<(i32, String)> {
    use std::process::Command;
    let mut cmd = Command::new("docker");
    cmd.arg("exec").arg(container);
    for arg in argv {
        cmd.arg(arg);
    }
    let output = cmd.output()?;
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&output.stderr));
    truncate_on_char_boundary(&mut text, EXEC_RUN_MAX_OUTPUT);
    Ok((output.status.code().unwrap_or(-1), text))
}

/// Cut `text` down to `max` bytes at worst, stepping back to the nearest
/// character boundary.
///
/// `String::truncate` panics unless the byte index it is given starts a
/// character, and the cap almost never does: a container writes whatever it
/// likes, and decoding that leniently leaves a three-byte replacement wherever
/// the stream was not valid UTF-8. Cutting blind aborts the daemon.
///
/// Only called from the unix `run_in_container`, so it is dead code on a
/// non-unix build.
#[cfg_attr(not(unix), allow(dead_code))]
fn truncate_on_char_boundary(text: &mut String, max: usize) {
    if text.len() <= max {
        return;
    }
    let mut end = max;
    // Index 0 always starts a character, so this stops within three steps.
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
}

#[cfg(not(unix))]
fn run_in_container(_container: &str, _argv: &[String]) -> std::io::Result<(i32, String)> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "exec is only supported on unix hosts",
    ))
}

/// Write a file inside a container: stream the request body to the path via
/// `docker exec -i <c> sh -c 'cat > "$1"' _ <path>`. The path is a positional
/// argument (`$1`), never interpolated into the shell command, so it cannot inject.
fn deploy_fs_write<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let container = req.header("x-polaris-container").unwrap_or("");
    let path = req.header("x-polaris-path").unwrap_or("");
    if !deploy::valid_container_ref(container) {
        return Response::bad_request("invalid or missing X-Polaris-Container");
    }
    if path.is_empty() || path.len() > 4096 || path.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Response::bad_request("invalid or missing X-Polaris-Path");
    }

    let build_dir = state.config.deploy_root.join("_fs");
    if std::fs::create_dir_all(&build_dir).is_err() {
        return Response::server_error();
    }
    let tmp = build_dir.join(format!("{}.bin", staged_name("up")));
    let mut file = match std::fs::File::create(&tmp) {
        Ok(f) => f,
        Err(_) => return Response::server_error(),
    };
    const MAX_UPLOAD: u64 = 4 * 1024 * 1024 * 1024;
    let mut limited = body.take(req.content_length.min(MAX_UPLOAD));
    if std::io::copy(&mut limited, &mut file).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return Response::server_error();
    }
    drop(file);
    let reopened = match std::fs::File::open(&tmp) {
        Ok(f) => f,
        Err(_) => return Response::server_error(),
    };
    let _ = std::fs::remove_file(&tmp);
    let argv = vec![
        "sh".to_string(),
        "-c".to_string(),
        "cat > \"$1\"".to_string(),
        "polaris".to_string(),
        path.to_string(),
    ];
    // Written into the volumes of a stopped container the same way they are read
    // from one: editing a config while the server is off is the ordinary reason
    // to be in these files at all.
    let written = if deploy::container_running(container) {
        deploy::exec_run(container, &argv, Some(reopened), true)
    } else {
        deploy::exec_stopped(container, &argv, Some(reopened), true)
    };
    match written {
        Ok(reader) => stream_response(reader),
        Err(_) => Response::text(502, "Bad Gateway", "could not write the file"),
    }
}

/// A path a change may be made at: absolute, sane, and never the whole filesystem.
///
/// The root is refused outright. Every other guard here is about what a path is
/// allowed to contain; this one is about what it would mean - "remove /" is the
/// container's entire filesystem, and no file manager has ever meant it.
fn valid_fs_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 4096
        && path.starts_with('/')
        && !path.trim_matches('/').is_empty()
        && !path.bytes().any(|b| b < 0x20 || b == 0x7f)
}

/// Create a folder, rename an entry, or remove one, inside a container.
///
/// The second destructive primitive this daemon has, and like the first
/// (`deploy_volume_wipe`) it is destructive only where the caller points: the
/// operation is a word from a closed set, the argv is built here, and nothing
/// that arrives over the wire is ever run as a command. What it grants over what
/// was already possible is narrow - `exec/run` has entered a running container
/// with an arbitrary argv since it existed - and what it adds is the stopped
/// case, where the files are reached by borrowing the volumes exactly as
/// `fs/read` and `fs/write` already do. A server switched off while its
/// configuration is put right is the ordinary reason to be in these files.
fn deploy_fs_mutate<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: FsMutateRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid fs mutate request"),
    };
    if !deploy::valid_container_ref(&request.container) {
        return Response::bad_request("invalid container reference");
    }
    if !valid_fs_path(&request.path) {
        return Response::bad_request("invalid path");
    }

    let argv: Vec<String> = match request.op.as_str() {
        "mkdir" => vec![
            "mkdir".into(),
            "-p".into(),
            "--".into(),
            request.path.clone(),
        ],
        "rename" => {
            let Some(to) = request.to.as_deref() else {
                return Response::bad_request("rename needs a destination");
            };
            if !valid_fs_path(to) {
                return Response::bad_request("invalid destination");
            }
            // `-n` rather than `-f`: a rename that would land on something else is
            // a file silently destroyed, and the screen that asked has a name it
            // can offer instead.
            vec![
                "mv".into(),
                "-n".into(),
                "--".into(),
                request.path.clone(),
                to.to_string(),
            ]
        }
        "remove" => vec!["rm".into(), "-rf".into(), "--".into(), request.path.clone()],
        _ => return Response::bad_request("unknown fs operation"),
    };

    match deploy::run_against_files(&request.container, &argv) {
        Ok((code, output)) => {
            let body = serde_json::json!({ "code": code, "output": output });
            Response::json(200, "OK", &body)
        }
        Err(error) => {
            eprintln!("fs {} in {} failed: {error}", request.op, request.container);
            Response::text(502, "Bad Gateway", "could not change the file")
        }
    }
}

/// Where the dashboard puts the script this endpoint runs.
///
/// Hardcoded rather than taken from the request. The script is written into the
/// container by an ordinary file write, so what it contains is already the
/// dashboard's to decide - but the path being fixed here means this endpoint can
/// only ever start that one program, instead of becoming a way to run anything at
/// all inside somebody's volumes.
const WORLD_TRIM_SCRIPT: &str = "/data/.polaris-world-trim.py";

/// Take the chunks nobody has ever been in out of a world.
///
/// Refused while the container is running, and that refusal is the whole reason
/// this lives in the daemon rather than being a command the dashboard sends. A
/// running server holds its region files open and caches where every chunk sits
/// inside them; rewriting one underneath it is not a race that sometimes loses a
/// chunk, it is a world the server then writes back through a stale table. The
/// daemon is the only thing here that knows for certain whether the container is
/// up, so it is the thing that says no.
fn deploy_world_trim<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: WorldTrimRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid world trim request"),
    };
    if !deploy::valid_container_ref(&request.container) {
        return Response::bad_request("invalid container reference");
    }
    if !valid_fs_path(&request.world) {
        return Response::bad_request("invalid world path");
    }
    if deploy::container_running(&request.container) {
        return Response::text(
            409,
            "Conflict",
            "the server has to be stopped before its world can be optimized",
        );
    }

    let mut argv: Vec<String> = vec![
        "python3".into(),
        WORLD_TRIM_SCRIPT.into(),
        "--world".into(),
        request.world.clone(),
        "--keep-ticks".into(),
        request.keep_ticks.min(u32::MAX as u64).to_string(),
        "--keep-radius".into(),
        request.keep_radius.min(64).to_string(),
    ];
    if request.dry_run {
        argv.push("--dry-run".into());
    }

    match deploy::run_against_files(&request.container, &argv) {
        Ok((code, output)) => {
            let body = serde_json::json!({ "code": code, "output": output });
            Response::json(200, "OK", &body)
        }
        Err(error) => {
            eprintln!("world trim in {} failed: {error}", request.container);
            Response::text(502, "Bad Gateway", "could not optimize the world")
        }
    }
}

/// Empty a volume's mount point inside a container, leaving the directory itself
/// in place so the service still has somewhere to write when it comes back up.
///
/// The path is a positional argument (`$1`), never interpolated into the shell
/// command, exactly as `deploy_fs_write` does it - so a path cannot inject a
/// second command however it is spelled. The three globs cover ordinary, dotted,
/// and `..`-prefixed entries; a shell that expands none of them leaves the glob
/// itself as a literal, which `rm -f` then reports as missing and ignores.
///
/// This is the one destructive filesystem primitive the daemon offers, and it is
/// deliberately not a general `rm`: the caller chooses which volume, never what
/// the command is.
fn deploy_volume_wipe<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: VolumeWipeRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid volume wipe request"),
    };
    if !deploy::valid_container_ref(&request.container) {
        return Response::bad_request("invalid container reference");
    }
    // An absolute mount path with no control bytes. Refusing "/" outright is the
    // difference between emptying a volume and emptying the container.
    let path = request.path.trim();
    if !path.starts_with('/')
        || path.len() < 2
        || path.len() > 4096
        || path.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return Response::bad_request("invalid or missing mount path");
    }
    let argv = vec![
        "sh".to_string(),
        "-c".to_string(),
        "rm -rf -- \"$1\"/* \"$1\"/.[!.]* \"$1\"/..?* 2>/dev/null; exit 0".to_string(),
        "polaris".to_string(),
        path.to_string(),
    ];
    match deploy::exec_run(&request.container, &argv, None, true) {
        Ok(reader) => stream_response(reader),
        Err(_) => Response::text(502, "Bad Gateway", "could not wipe the volume"),
    }
}

/// Run one host-level security action (the hardening audit or the automatic
/// updates switch) and answer what it printed. The body names the action and
/// nothing else; the command is fixed in `host_security`. 409 while another is
/// still running.
fn host_security_run<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: host_security::HostSecurityRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid host security request"),
    };
    let Some(arguments) = request.arguments() else {
        return Response::bad_request("invalid host security request");
    };
    match host_security::run(request.action, &arguments) {
        Ok(Ok(run)) => Response::json(
            200,
            "OK",
            &serde_json::json!({ "exitCode": run.exit_code, "output": run.output }),
        ),
        Ok(Err(host_security::RunError::Busy)) => {
            Response::text(409, "Conflict", "another host scan is still running")
        }
        Ok(Err(host_security::RunError::TimedOut)) => Response::text(
            504,
            "Gateway Timeout",
            "the host scan took too long and was stopped",
        ),
        Err(_) => Response::text(502, "Bad Gateway", "could not start the host scan"),
    }
}

/// The addresses on the host's own interfaces, so the dashboard - which only
/// sees its docker bridge - can tell a server that holds its public address
/// from one behind a router.
/// Which of the dish's reads is asked for.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct DishRequest {
    request: String,
}

/// Ask the Starlink dish from the host's network (see `dish`). The reply is hex;
/// none means the dish did not answer.
fn host_dish<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let Some(frame) = serde_json::from_slice::<DishRequest>(&raw)
        .ok()
        .and_then(|asked| crate::dish::request_frame(&asked.request))
    else {
        return Response::bad_request("invalid dish request");
    };
    let (shadowed, reply) = crate::dish::ask(&frame);
    let reply = reply.ok();
    let hex = reply.as_ref().map(|one| {
        one.body
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    });
    Response::json(
        200,
        "OK",
        &serde_json::json!({
            "shadowed": shadowed,
            "reply": hex,
            "grpcStatus": reply.and_then(|one| one.grpc_status),
        }),
    )
}

fn host_addresses() -> Response {
    match addresses::read() {
        Some(list) => Response::json(200, "OK", &serde_json::json!({ "addresses": list })),
        None => Response::text(502, "Bad Gateway", "could not read the host's addresses"),
    }
}

/// The legs this host holds on isolated networks (see `legs`).
fn host_legs_read() -> Response {
    match crate::legs::read() {
        Ok(report) => Response::json(
            200,
            "OK",
            &serde_json::to_value(&report).unwrap_or_default(),
        ),
        Err(msg) => Response::text(502, "Bad Gateway", &msg),
    }
}

/// Bring the host to exactly the legs listed, and keep them across a reboot.
/// A set that would cut the server off is refused whole.
fn host_legs_apply<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: crate::legs::LegsRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid legs request"),
    };
    match crate::legs::apply(&request.legs) {
        Ok(report) => {
            if let Err(e) = crate::legs::save(&state.config.legs_file(), &request.legs) {
                eprintln!("polaris-hostd: legs not saved: {e}");
            }
            Response::json(
                200,
                "OK",
                &serde_json::to_value(&report).unwrap_or_default(),
            )
        }
        Err(msg) => Response::text(422, "Unprocessable Entity", &msg),
    }
}

/// Send a WS-Discovery probe out of every leg and answer what came back.
fn host_legs_probe<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: crate::legs::ProbeRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid probe request"),
    };
    match crate::legs::probe(&request) {
        Ok(answers) => Response::json(200, "OK", &serde_json::json!({ "answers": answers })),
        Err(msg) => Response::text(422, "Unprocessable Entity", &msg),
    }
}

/// Tell the legs the hardware address of devices that miss broadcast ARP.
fn host_legs_neighbors<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: crate::legs::NeighborsRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid neighbors request"),
    };
    match crate::legs::set_neighbors(&request.neighbors) {
        Ok(set) => Response::json(200, "OK", &serde_json::json!({ "set": set })),
        Err(msg) => Response::text(422, "Unprocessable Entity", &msg),
    }
}

/// What the host's NVIDIA cards are doing, as the script's own lines for the
/// dashboard to parse. `present: false` on a host without the driver, which is
/// answered from memory and starts nothing.
fn host_gpu() -> Response {
    if !gpu::has_nvidia() {
        return Response::json(200, "OK", &serde_json::json!({ "present": false }));
    }
    match gpu::read() {
        Ok(Ok(output)) => Response::json(
            200,
            "OK",
            &serde_json::json!({ "present": true, "output": output }),
        ),
        Ok(Err(gpu::GpuError::Busy)) => {
            Response::text(409, "Conflict", "a GPU reading is still running")
        }
        Ok(Err(gpu::GpuError::TimedOut)) => {
            Response::text(504, "Gateway Timeout", "the GPU reading took too long")
        }
        Err(_) => Response::text(502, "Bad Gateway", "could not read the GPU"),
    }
}

/// How every disk in this host is doing, as the daemon read it. Reading asks
/// each NVMe controller one question and the kernel log, so it is quick, but a
/// controller that has stopped answering is why this exists: the ask is on a
/// thread, and a reading that does not come back in time says so.
fn host_disk_health() -> Response {
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = sender.send(disk_health::read());
    });
    match receiver.recv_timeout(std::time::Duration::from_secs(20)) {
        Ok(report) => Response::json(
            200,
            "OK",
            &serde_json::json!({ "available": true, "report": report }),
        ),
        Err(_) => Response::text(504, "Gateway Timeout", "the disk reading took too long"),
    }
}

/// What the overload guard last saw and did. `status` is null until it has read
/// the machine once.
fn host_guard_read(state: &AppState) -> Response {
    Response::json(
        200,
        "OK",
        &serde_json::json!({ "status": guard::read_status(&state.config.guard_dir) }),
    )
}

/// Replace the overload guard's policy. It is read again on its next turn.
fn host_guard_set<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(raw) => raw,
        Err(response) => return response,
    };
    let policy = match guard::parse_policy(&raw) {
        Ok(policy) => policy,
        Err(reason) => return Response::bad_request(reason),
    };
    match guard::write_policy(&state.config.guard_dir, &policy) {
        Ok(()) => Response::json(200, "OK", &serde_json::json!({ "policy": policy })),
        Err(e) => {
            eprintln!("polaris-hostd: could not keep the guard policy: {e}");
            Response::server_error()
        }
    }
}

/// Every UPS on this host's USB bus with its NUT variables. `available: false`
/// from an image that can neither run NUT nor install it, so the dashboard can
/// say an update adds it.
fn ups_list() -> Response {
    if !ups::nut_available() {
        return Response::json(
            200,
            "OK",
            &serde_json::json!({ "available": false, "devices": [] }),
        );
    }
    match ups::list_usb(std::path::Path::new("/sys/bus/usb/devices")) {
        Ok(found) => {
            let devices: Vec<serde_json::Value> = found
                .into_iter()
                .map(|(device, reading)| match reading {
                    Ok(r) => serde_json::json!({ "device": device, "vars": r.vars, "commands": r.commands }),
                    Err(e) => serde_json::json!({ "device": device, "error": e }),
                })
                .collect();
            Response::json(
                200,
                "OK",
                &serde_json::json!({ "available": true, "devices": devices }),
            )
        }
        Err(e) => {
            eprintln!("polaris-hostd: ups supervision failed: {e}");
            Response::text(502, "Bad Gateway", "could not start the UPS service")
        }
    }
}

/// The reading of an SNMP UPS, its driver started here on first ask.
fn ups_snmp<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let Ok(source) = serde_json::from_slice::<ups::SnmpSource>(&raw) else {
        return Response::bad_request("invalid SNMP source");
    };
    if let Err(why) = source.validate() {
        return Response::bad_request(why);
    }
    if !ups::nut_available() {
        return Response::json(200, "OK", &serde_json::json!({ "available": false }));
    }
    let name = source.name();
    match ups::read_snmp(source) {
        Ok(Ok(r)) => Response::json(
            200,
            "OK",
            &serde_json::json!({ "available": true, "id": name, "vars": r.vars, "commands": r.commands }),
        ),
        Ok(Err(e)) => Response::json(
            200,
            "OK",
            &serde_json::json!({ "available": true, "id": name, "error": e }),
        ),
        Err(e) => {
            eprintln!("polaris-hostd: snmp ups supervision failed: {e}");
            Response::text(502, "Bad Gateway", "could not start the UPS service")
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpsSnmpSetRequest {
    sources: Vec<ups::SnmpSource>,
}

/// Most SNMP UPSes one daemon drives; the dashboard keeps at most 200 UPSes.
const MAX_SNMP_SOURCES: usize = 200;

/// Every SNMP UPS this daemon should drive; any other is stopped and forgotten.
fn ups_snmp_set<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let Ok(request) = serde_json::from_slice::<UpsSnmpSetRequest>(&raw) else {
        return Response::bad_request("invalid SNMP sources");
    };
    if request.sources.len() > MAX_SNMP_SOURCES {
        return Response::bad_request("too many SNMP sources");
    }
    for source in &request.sources {
        if let Err(why) = source.validate() {
            return Response::bad_request(why);
        }
    }
    if !ups::nut_available() {
        return Response::json(200, "OK", &serde_json::json!({ "available": false }));
    }
    match ups::set_snmp(request.sources) {
        Ok(()) => Response::json(200, "OK", &serde_json::json!({ "available": true })),
        Err(e) => {
            eprintln!("polaris-hostd: snmp ups supervision failed: {e}");
            Response::text(502, "Bad Gateway", "could not start the UPS service")
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpsCommandRequest {
    id: String,
    command: String,
}

/// Run one allow-listed instant command on a UPS this daemon drives.
fn ups_command<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let Ok(request) = serde_json::from_slice::<UpsCommandRequest>(&raw) else {
        return Response::bad_request("invalid UPS command");
    };
    match ups::command(&request.id, &request.command) {
        Ok(()) => Response::json(200, "OK", &serde_json::json!({ "ok": true })),
        Err(why) => Response::json(200, "OK", &serde_json::json!({ "ok": false, "error": why })),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpsSetRequest {
    id: String,
    var: String,
    value: String,
}

/// Set one variable the UPS lists as writable.
fn ups_set<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let Ok(request) = serde_json::from_slice::<UpsSetRequest>(&raw) else {
        return Response::bad_request("invalid UPS variable");
    };
    match ups::set_var(&request.id, &request.var, &request.value) {
        Ok(()) => Response::json(200, "OK", &serde_json::json!({ "ok": true })),
        Err(why) => Response::json(200, "OK", &serde_json::json!({ "ok": false, "error": why })),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpsNetserverRequest {
    /// Null stops offering the UPS service to the network.
    netserver: Option<ups::Netserver>,
}

/// Offer the UPSes this daemon drives to other machines' `upsmon`, or stop.
fn ups_netserver<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let Ok(request) = serde_json::from_slice::<UpsNetserverRequest>(&raw) else {
        return Response::bad_request("invalid UPS network setting");
    };
    if !ups::nut_available() {
        return Response::json(200, "OK", &serde_json::json!({ "available": false }));
    }
    match ups::set_netserver(request.netserver) {
        Ok(changed) => Response::json(
            200,
            "OK",
            &serde_json::json!({ "available": true, "ok": true, "changed": changed }),
        ),
        Err(why) => Response::json(
            200,
            "OK",
            &serde_json::json!({ "available": true, "ok": false, "error": why }),
        ),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PowerOffRequest {
    /// Must be exactly true: a typo or an empty body never powers a host off.
    confirm: bool,
}

/// Power this host off cleanly, for a UPS whose battery is running out.
fn host_poweroff<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    match serde_json::from_slice::<PowerOffRequest>(&raw) {
        Ok(PowerOffRequest { confirm: true }) => {}
        _ => return Response::bad_request("invalid power-off request"),
    }
    match ups::power_off() {
        Ok(()) => Response::json(202, "Accepted", &serde_json::json!({ "status": "started" })),
        Err(_) => Response::text(502, "Bad Gateway", "could not start the power-off"),
    }
}

/// Export an image built here into a short-lived `polaris-secscan-image-*`
/// volume for a scan to read, or remove that volume. Only that volume name
/// shape and a plain image reference are accepted; the commands are fixed.
fn host_security_image<R: Read>(req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: host_security::ImageExportRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid image export request"),
    };
    if request.action == host_security::ExportAction::List {
        return match host_security::list_exports() {
            Some(volumes) => Response::json(200, "OK", &serde_json::json!({ "volumes": volumes })),
            None => Response::text(502, "Bad Gateway", "could not list export volumes"),
        };
    }
    if !host_security::valid_export_volume(&request.volume) {
        return Response::bad_request("invalid export volume");
    }
    match request.action {
        host_security::ExportAction::List => unreachable!("answered above"),
        host_security::ExportAction::Remove => {
            if host_security::remove_export(&request.volume) {
                Response::json(200, "OK", &serde_json::json!({ "removed": true }))
            } else {
                Response::text(502, "Bad Gateway", "could not remove the export volume")
            }
        }
        host_security::ExportAction::Packages => {
            match host_security::export_packages(&request.volume) {
                Ok(()) => Response::json(200, "OK", &serde_json::json!({ "copied": true })),
                Err(host_security::ExportError::Busy) => {
                    Response::text(409, "Conflict", "another host scan is still running")
                }
                Err(host_security::ExportError::TimedOut) => Response::text(
                    504,
                    "Gateway Timeout",
                    "the package copy took too long and was stopped",
                ),
                Err(_) => Response::text(502, "Bad Gateway", "could not copy the package database"),
            }
        }
        host_security::ExportAction::Export => {
            let image = match request.image.as_deref() {
                Some(image) if host_security::valid_export_image(image) => image,
                _ => return Response::bad_request("invalid image reference"),
            };
            match host_security::export_image(image, &request.volume) {
                Ok(size) => Response::json(200, "OK", &serde_json::json!({ "size": size })),
                Err(host_security::ExportError::Busy) => {
                    Response::text(409, "Conflict", "another host scan is still running")
                }
                Err(host_security::ExportError::NoImage) => {
                    Response::text(404, "Not Found", "no such image on this host")
                }
                Err(host_security::ExportError::NoRoom) => {
                    Response::text(507, "Insufficient Storage", "not enough free disk")
                }
                Err(host_security::ExportError::TimedOut) => Response::text(
                    504,
                    "Gateway Timeout",
                    "the image export took too long and was stopped",
                ),
                Err(host_security::ExportError::Failed) => {
                    Response::text(502, "Bad Gateway", "could not export the image")
                }
            }
        }
    }
}

/// Map a path-resolution error to a safe 403/400 response.
fn path_error_response(err: PathError) -> Response {
    match err {
        PathError::Nul => Response::bad_request("path contains a NUL byte"),
        PathError::Escape => Response::forbidden("path escapes the allowed root"),
    }
}

/// Read a control body into memory, refusing anything over the cap.
fn read_control_body<R: Read>(req: &Request, body: &mut R) -> Result<Vec<u8>, Response> {
    if req.content_length > MAX_CONTROL_BODY {
        return Err(Response::text(
            413,
            "Payload Too Large",
            "request body too large",
        ));
    }
    let mut buf = Vec::new();
    let mut limited = body.take(MAX_CONTROL_BODY);
    if limited.read_to_end(&mut buf).is_err() {
        return Err(Response::bad_request("could not read request body"));
    }
    Ok(buf)
}

fn mount_create<R: Read>(state: &AppState, req: &Request, body: &mut R) -> Response {
    let raw = match read_control_body(req, body) {
        Ok(b) => b,
        Err(resp) => return resp,
    };
    let request: MountRequest = match serde_json::from_slice(&raw) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid mount request body"),
    };

    // Validate every field before it reaches an argument vector.
    if let Err(msg) = security::validate_mount_id(&request.id) {
        return Response::bad_request(&msg);
    }
    for (name, value) in [("source", &request.source), ("target", &request.target)] {
        if let Err(msg) = security::validate_mount_field(name, value) {
            return Response::bad_request(&msg);
        }
    }
    if let Some(opts) = &request.options {
        if let Err(msg) = security::validate_mount_field("options", opts) {
            return Response::bad_request(&msg);
        }
    }
    // Credentials go into a line-based credentials file, so a newline or NUL would
    // let one field inject another. Everything else is allowed (passwords are
    // arbitrary); they never reach an argument vector.
    for (name, value) in [
        ("username", &request.username),
        ("password", &request.password),
    ] {
        if let Some(v) = value {
            if v.contains('\n') || v.contains('\0') {
                return Response::bad_request(&format!("{name} must not contain newlines or NUL"));
            }
        }
    }

    // Confine the target under the mount root.
    let target = match security::resolve_within(&state.config.mount_root, &request.target) {
        Ok(p) => p,
        Err(e) => return path_error_response(e),
    };

    // One mount of one share at a time. Requests arrive on a thread each, and the
    // dashboard asks on every read of a share - a wall of avatars is a dozen of
    // them at once - so two used to race here: both checked the target, both ran
    // `mount` onto it, and the first to finish deleted the credentials file the
    // second's `mount.cifs` had not opened yet ("error opening credential file").
    let lock = mount_lock(&request.id);
    let _held = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    match run_mount(&request, &target) {
        Ok(created) => {
            state
                .mounts
                .lock()
                .unwrap()
                .insert(request.id.clone(), target.clone());
            let body = serde_json::json!({
                "id": request.id,
                "mountpoint": target.to_string_lossy(),
                "created": created,
            });
            Response::json(201, "Created", &body)
        }
        Err(MountError::Unsupported) => {
            Response::not_implemented("mount is only supported on Linux hosts")
        }
        Err(MountError::Failed(reason)) => Response::text(502, "Bad Gateway", &reason),
    }
}

fn mount_delete(state: &AppState, id: &str) -> Response {
    if let Err(msg) = security::validate_mount_id(id) {
        return Response::bad_request(&msg);
    }
    let target = match state.mounts.lock().unwrap().get(id).cloned() {
        Some(t) => t,
        None => return Response::not_found(),
    };
    let lock = mount_lock(id);
    let _held = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    match run_umount(&target) {
        Ok(()) => {
            state.mounts.lock().unwrap().remove(id);
            Response::empty(204, "No Content")
        }
        Err(MountError::Unsupported) => {
            Response::not_implemented("umount is only supported on Linux hosts")
        }
        Err(MountError::Failed(reason)) => Response::text(502, "Bad Gateway", &reason),
    }
}

/// The lock that serializes everything done to one mount id.
///
/// Per id rather than one for the daemon: a NAS that is switched off holds its
/// `mount` call for as long as the kernel's connect retries take, and that must not
/// queue a deploy that mounts a different share behind it.
fn mount_lock(id: &str) -> std::sync::Arc<Mutex<()>> {
    use std::sync::{Arc, OnceLock};
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let locks = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut locks = locks
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    locks
        .entry(id.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

/// Where one mount call's CIFS credentials are written: a name of its own per call,
/// so no other request's cleanup can remove it while `mount.cifs` is reading it.
#[cfg_attr(not(unix), allow(dead_code))]
fn mount_creds_path(id: &str) -> PathBuf {
    std::path::Path::new("/run/polaris").join(staged_name(&format!("mount-creds-{id}")))
}

enum MountError {
    /// Non-Linux host: mounting is not available (dev shim). Only produced by the
    /// non-unix implementations, so it is dead code on a unix build.
    #[cfg_attr(unix, allow(dead_code))]
    Unsupported,
    /// The operation failed, carrying what the kernel or the mount helper said.
    /// The reason reaches the caller verbatim: "mount command failed" tells an
    /// operator nothing, while "Host is down" or "Permission denied" names the
    /// thing they have to go and fix. Only the helper's own diagnostic goes in
    /// here - a host-side io::Error or path stays on the daemon's stderr.
    /// Only constructed by the unix `run_mount`/`run_umount`, so it is dead
    /// code on a non-unix build.
    #[cfg_attr(not(unix), allow(dead_code))]
    Failed(String),
}

/// Run `mount` with an argument vector (never a shell). Filesystem type is
/// selected from the validated `kind`, so no client string reaches the type
/// flag. Target has already been confined under the mount root.
/// Establish a mount. Returns `Ok(true)` when a new mount was created and
/// `Ok(false)` when the target was already mounted (idempotent no-op). Callers
/// use the flag to know a mount had to be re-established (e.g. after a host
/// reboot) and act on it - a boot reconcile restarts the apps bound to it.
#[cfg(unix)]
fn run_mount(request: &MountRequest, target: &std::path::Path) -> Result<bool, MountError> {
    // Idempotent: a live mountpoint is already what the caller wants. Re-mounting
    // would stack mounts (SMB) or fail; deploys call this on every redeploy.
    //
    // A mountpoint whose session has died (the NAS rebooted, the share went away,
    // the SMB session expired past reconnect) is the case that has to be cleared
    // rather than reused. Nothing can even stat such a path - it answers
    // EHOSTDOWN - so leaving it in place fails every later mount, and the failure
    // lands on `create_dir_all` below, far from the cause.
    if is_mountpoint(target) {
        if mount_answers(target) {
            let _ = crate::packages::start(mount_helper(&request.kind));
            apply_missing_flags(request, target);
            return Ok(false);
        }
        force_unmount(target)?;
    }
    if let Err(error) = std::fs::create_dir_all(target) {
        eprintln!(
            "could not create the mount point {}: {error}",
            target.to_string_lossy()
        );
        return Err(MountError::Failed(
            "could not create the mount point".to_string(),
        ));
    }
    let output = mount_command(request, target, false)?;
    if output.status.success() {
        return Ok(true);
    }
    Err(MountError::Failed(format!(
        "mounting {} failed: {}",
        request.source,
        command_message(&output)
    )))
}

/// The package that provides the `mount.<type>` helper for `kind`.
#[cfg(unix)]
fn mount_helper(kind: &MountKind) -> crate::packages::Tool {
    match kind {
        MountKind::Smb => crate::packages::Tool::Cifs,
        MountKind::Nfs => crate::packages::Tool::Nfs,
    }
}

/// Run `mount` for `request` onto `target`, or `-o remount` it in place.
#[cfg(unix)]
fn mount_command(
    request: &MountRequest,
    target: &std::path::Path,
    remount: bool,
) -> Result<std::process::Output, MountError> {
    use std::process::Command;

    let fstype = match request.kind {
        MountKind::Smb => "cifs",
        MountKind::Nfs => "nfs",
    };
    // `mount.cifs` and `mount.nfs` are not in the image (their libraries carry
    // open advisories and most hosts never mount a network share); each is
    // installed here the first time a share needs it, which every container
    // start repeats from the kept cache.
    crate::packages::ensure(mount_helper(&request.kind)).map_err(MountError::Failed)?;
    // For CIFS credentials, write a 0600 credentials file on the daemon's tmpfs and
    // pass `credentials=<file>` - so the password never shows in `ps`/argv or the
    // mount table. Removed right after the mount call (the kernel keeps the session).
    let mut opts: Vec<String> = Vec::new();
    if remount {
        opts.push("remount".to_string());
    }
    let mut creds_file: Option<std::path::PathBuf> = None;
    if let (MountKind::Smb, Some(user), Some(pass)) =
        (&request.kind, &request.username, &request.password)
    {
        let path = mount_creds_path(&request.id);
        if let Err(error) = write_creds_file(&path, user, pass) {
            eprintln!(
                "could not write the credentials file for mount {}: {error}",
                request.id
            );
            return Err(MountError::Failed(
                "could not write the credentials file".to_string(),
            ));
        }
        opts.push(format!("credentials={}", path.to_string_lossy()));
        creds_file = Some(path);
    }
    if let Some(extra) = &request.options {
        if !extra.is_empty() {
            opts.push(extra.clone());
        }
    }
    let mut cmd = Command::new("mount");
    cmd.arg("-t").arg(fstype).arg(&request.source).arg(target);
    if !opts.is_empty() {
        cmd.arg("-o").arg(opts.join(","));
    }
    let output = cmd.output();
    if let Some(path) = creds_file {
        let _ = std::fs::remove_file(path);
    }
    output.map_err(|error| {
        eprintln!("could not run mount for {}: {error}", request.source);
        MountError::Failed("could not run mount".to_string())
    })
}

/// Re-apply, in place, the flags a live mount was asked for but does not carry.
///
/// A share mounted before Polaris asked for a flag keeps the options it was
/// mounted with until something mounts it again, and nothing does while it
/// answers. `mfsymlinks` is the one that made this matter: a share mounted
/// without it refuses every link with "Not supported", so a game server's world
/// could not move to the NAS until the machine restarted. A remount changes the
/// superblock every container's bind of the share sees, without detaching it.
///
/// Tried once per share and option set for the daemon's lifetime: a flag the
/// filesystem accepts but never lists would otherwise remount on every call. A
/// remount the kernel refuses leaves the mount as it was, and is only logged:
/// the share still works for everything but the missing flag.
#[cfg(unix)]
fn apply_missing_flags(request: &MountRequest, target: &std::path::Path) {
    let Some(options) = request.options.as_deref() else {
        return;
    };
    let Ok(table) = std::fs::read_to_string("/proc/self/mountinfo") else {
        return;
    };
    let Some(shown) = mountinfo_options(&table, &target.to_string_lossy()) else {
        return;
    };
    let missing = missing_flags(options, &shown);
    if missing.is_empty() || !first_remount(&request.id, options) {
        return;
    }
    match mount_command(request, target, true) {
        Ok(output) if output.status.success() => {
            eprintln!("remounted {} to apply {}", request.id, missing.join(","))
        }
        Ok(output) => eprintln!(
            "remounting {} to apply {} failed: {}",
            request.id,
            missing.join(","),
            command_message(&output)
        ),
        Err(_) => {}
    }
}

/// Whether this is the first remount of share `id` with `options`.
#[cfg(unix)]
fn first_remount(id: &str, options: &str) -> bool {
    use std::collections::HashSet;
    use std::sync::OnceLock;
    static TRIED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    TRIED
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(format!("{id}\n{options}"))
}

/// The options a `/proc/self/mountinfo` table shows for mount point `point`: the
/// per-mount ones and the filesystem's own, after the `-` separator. The last
/// line wins, since that is the mount stacked on top. None when it is not listed.
#[cfg_attr(not(unix), allow(dead_code))]
fn mountinfo_options(table: &str, point: &str) -> Option<Vec<String>> {
    table
        .lines()
        .rev()
        .map(|line| line.split(' ').collect::<Vec<_>>())
        .find(|fields| fields.get(4).map(|f| f.replace("\\040", " ")).as_deref() == Some(point))
        .map(|fields| {
            let separator = fields.iter().position(|field| *field == "-");
            let own = separator.and_then(|at| fields.get(at + 3)).copied();
            [fields.get(5).copied(), own]
                .into_iter()
                .flatten()
                .flat_map(|list| list.split(','))
                .map(str::to_string)
                .collect()
        })
}

/// The bare flags (options without a value, like `mfsymlinks`) in a requested
/// option string that a mount's `shown` options do not carry. Valued options are
/// left out: the kernel prints many of them in another form than the one asked
/// for, or not at all, and none of them is what a missing feature hangs on.
#[cfg_attr(not(unix), allow(dead_code))]
fn missing_flags(requested: &str, shown: &[String]) -> Vec<String> {
    requested
        .split(',')
        .map(str::trim)
        .filter(|option| !option.is_empty() && !option.contains('='))
        .filter(|option| !shown.iter().any(|have| have == option))
        .map(str::to_string)
        .collect()
}

/// What a failed `mount`/`umount` said, as one line fit to show an operator.
/// stderr first (that is where both the kernel reason and the helper's own
/// diagnostics land), stdout as the fallback, and the exit status when the
/// process printed nothing at all.
#[cfg(unix)]
fn command_message(output: &std::process::Output) -> String {
    for stream in [&output.stderr, &output.stdout] {
        let text = String::from_utf8_lossy(stream);
        // The helper prints a usage banner under the real reason; the first
        // non-empty line is the reason.
        if let Some(line) = text.lines().map(str::trim).find(|line| !line.is_empty()) {
            return line.to_string();
        }
    }
    match output.status.code() {
        Some(code) => format!("exit status {code}"),
        None => "killed by a signal".to_string(),
    }
}

/// Whether a mount still answers, within a deadline.
///
/// The question is "is this session dead", and the only way to ask a mounted
/// filesystem that is to touch it - but a network mount whose server stopped
/// answering does not fail the stat, it BLOCKS in it, for as long as the
/// protocol's own timeouts take. That is a stat inside a deploy, so it is given
/// a deadline: a mount that has not answered by then is treated as dead and
/// re-established, which is the same conclusion the stat would eventually reach
/// without holding the deploy open to reach it.
///
/// The probe thread is left to finish on its own. It is parked in the kernel and
/// cannot be canceled; it costs one thread until the filesystem gives up, which
/// is the price of not waiting for it.
#[cfg(unix)]
fn mount_answers(target: &std::path::Path) -> bool {
    use std::sync::mpsc;

    let (tx, rx) = mpsc::channel();
    let path = target.to_path_buf();
    std::thread::spawn(move || {
        let _ = tx.send(std::fs::metadata(&path).is_ok());
    });
    rx.recv_timeout(MOUNT_PROBE_TIMEOUT).unwrap_or(false)
}

/// How long a mount gets to prove it is alive before it is treated as dead.
#[cfg(unix)]
const MOUNT_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// Detach a mount whose session is dead.
///
/// Lazy first, deliberately. `umount -f` is the intuitive order and the wrong
/// one: MNT_FORCE asks the filesystem to give up, which for a server that is
/// gone means waiting out its timeouts - the deploy sits there for a minute and
/// then usually fails anyway. MNT_DETACH takes the mount out of the tree
/// immediately and lets the kernel clean it up in the background, which is safe
/// precisely because nothing can read through a dead mount. `-f` stays as the
/// fallback for the case lazy refuses.
///
/// A failure carries what umount said. Without it the operator gets "could not
/// be detached" and no way to tell a busy mount from a missing helper.
#[cfg(unix)]
fn force_unmount(target: &std::path::Path) -> Result<(), MountError> {
    use std::process::Command;

    let mut reasons: Vec<String> = Vec::new();
    for args in [vec!["-l"], vec!["-f"]] {
        let output = Command::new("umount").args(&args).arg(target).output();
        match output {
            Ok(output) if output.status.success() => return Ok(()),
            Ok(output) => reasons.push(format!(
                "umount {}: {}",
                args.join(" "),
                command_message(&output)
            )),
            Err(error) => {
                eprintln!(
                    "could not run umount on {}: {error}",
                    target.to_string_lossy()
                );
                return Err(MountError::Failed("could not run umount".to_string()));
            }
        }
    }
    // Both attempts and what they said go to the daemon's log, where the path is
    // useful; the caller gets the one line it can act on without being told where
    // on the host the mount sits.
    eprintln!(
        "{} holds a dead mount that could not be detached ({})",
        target.to_string_lossy(),
        reasons.join("; ")
    );
    Err(MountError::Failed(
        "the mount point holds a dead mount that could not be detached; unmount it on the host and retry"
            .to_string(),
    ))
}

/// True when `path` is a mount point.
///
/// Read from the mount table rather than by comparing device numbers with the
/// parent: a mount whose server is gone cannot be stat'ed at all, and that is
/// exactly the mount this has to recognize. The device comparison stays as the
/// fallback for a unix host without procfs.
#[cfg(unix)]
fn is_mountpoint(path: &std::path::Path) -> bool {
    if let Ok(table) = std::fs::read_to_string("/proc/self/mountinfo") {
        return mountinfo_lists(&table, &path.to_string_lossy());
    }
    use std::os::unix::fs::MetadataExt;
    match (
        std::fs::metadata(path),
        path.parent().map(std::fs::metadata),
    ) {
        (Ok(here), Some(Ok(parent))) => here.dev() != parent.dev(),
        _ => false,
    }
}

/// True when a `/proc/self/mountinfo` table carries `point` as a mount point.
pub(crate) fn mountinfo_lists(table: &str, point: &str) -> bool {
    table.lines().any(|line| {
        // Field 5 is the mount point, with whitespace octal-escaped.
        line.split(' ')
            .nth(4)
            .is_some_and(|field| field.replace("\\040", " ") == point)
    })
}

/// Write a CIFS credentials file readable only by the daemon (mode 0600).
#[cfg(unix)]
fn write_creds_file(path: &std::path::Path, user: &str, pass: &str) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?;
    write!(file, "username={user}\npassword={pass}\n")
}

#[cfg(not(unix))]
fn run_mount(_request: &MountRequest, _target: &std::path::Path) -> Result<bool, MountError> {
    Err(MountError::Unsupported)
}

#[cfg(unix)]
fn run_umount(target: &std::path::Path) -> Result<(), MountError> {
    use std::process::Command;
    match Command::new("umount").arg(target).output() {
        Ok(output) if output.status.success() => Ok(()),
        // A mount the caller wants gone but whose server has died refuses a plain
        // umount, so fall through to the same detach the mount path uses.
        Ok(_) => force_unmount(target),
        Err(error) => {
            eprintln!(
                "could not run umount on {}: {error}",
                target.to_string_lossy()
            );
            Err(MountError::Failed("could not run umount".to_string()))
        }
    }
}

#[cfg(not(unix))]
fn run_umount(_target: &std::path::Path) -> Result<(), MountError> {
    Err(MountError::Unsupported)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrent_mounts_of_one_share_never_share_a_credentials_file() {
        // The file is removed the moment its own `mount` returns, so a second call
        // writing to the same name had its file deleted under it.
        let first = mount_creds_path("nas");
        let second = mount_creds_path("nas");
        assert_ne!(first, second);
        assert!(first.starts_with("/run/polaris"));
        assert!(first
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("mount-creds-nas-"));
    }

    #[test]
    fn one_share_is_mounted_by_one_request_at_a_time() {
        // Same id, same lock: the second request waits for the first rather than
        // running `mount` onto the same target beside it.
        assert!(std::sync::Arc::ptr_eq(
            &mount_lock("nas"),
            &mount_lock("nas")
        ));
        // Another share is not held up by it.
        assert!(!std::sync::Arc::ptr_eq(
            &mount_lock("nas"),
            &mount_lock("other")
        ));
    }

    #[test]
    fn mount_request_parses_and_rejects_unknown_fields() {
        let ok =
            br#"{"id":"nas","kind":"smb","source":"//nas/share","target":"nas","options":"rw"}"#;
        let parsed: MountRequest = serde_json::from_slice(ok).unwrap();
        assert_eq!(parsed.kind, MountKind::Smb);
        assert_eq!(parsed.options.as_deref(), Some("rw"));

        // Unknown field is rejected.
        let unknown = br#"{"id":"nas","kind":"nfs","source":"s","target":"t","evil":1}"#;
        assert!(serde_json::from_slice::<MountRequest>(unknown).is_err());

        // Unknown kind is rejected.
        let bad_kind = br#"{"id":"nas","kind":"ftp","source":"s","target":"t"}"#;
        assert!(serde_json::from_slice::<MountRequest>(bad_kind).is_err());

        // Missing required field is rejected.
        let missing = br#"{"id":"nas","kind":"nfs","source":"s"}"#;
        assert!(serde_json::from_slice::<MountRequest>(missing).is_err());
    }

    #[test]
    fn fs_mutate_request_is_a_word_and_a_path_never_a_command() {
        let ok = br#"{"container":"polaris-web-1","op":"mkdir","path":"/data/config"}"#;
        let parsed: FsMutateRequest = serde_json::from_slice(ok).unwrap();
        assert_eq!(parsed.op, "mkdir");
        assert!(parsed.to.is_none());

        // An argv is not a thing this endpoint takes: the daemon builds it.
        let argv = br#"{"container":"c","op":"mkdir","path":"/x","argv":["rm","-rf","/"]}"#;
        assert!(serde_json::from_slice::<FsMutateRequest>(argv).is_err());

        let rename = br#"{"container":"c","op":"rename","path":"/a","to":"/b"}"#;
        let parsed: FsMutateRequest = serde_json::from_slice(rename).unwrap();
        assert_eq!(parsed.to.as_deref(), Some("/b"));
    }

    #[test]
    fn a_path_is_absolute_printable_and_never_the_root() {
        assert!(valid_fs_path("/data/config/corpse-server.toml"));
        assert!(valid_fs_path("/data"));
        // The whole filesystem of the container. "Remove everything" is not
        // something any file manager means, so it cannot be asked for.
        assert!(!valid_fs_path("/"));
        assert!(!valid_fs_path("//"));
        assert!(!valid_fs_path(""));
        // A relative path is read against whatever directory the command happens
        // to start in, which is not a place anybody chose.
        assert!(!valid_fs_path("data/config"));
        // A newline is how one command becomes two wherever a path is put through
        // a shell, and these paths are handed to containers that have one.
        assert!(!valid_fs_path("/data\nrm -rf /"));
        assert!(!valid_fs_path("/data\u{7f}"));
    }

    #[test]
    fn options_are_optional() {
        let no_opts = br#"{"id":"nas","kind":"nfs","source":"srv:/x","target":"nas"}"#;
        let parsed: MountRequest = serde_json::from_slice(no_opts).unwrap();
        assert!(parsed.options.is_none());
    }

    /// A dead mount is unreadable, so it can only be recognized from the mount
    /// table - the case that made every redeploy fail on a NAS that had gone away.
    #[cfg(unix)]
    #[test]
    fn mountinfo_recognises_the_mount_point() {
        let table = concat!(
            "25 30 0:24 / /proc rw,relatime shared:5 - proc proc rw\n",
            "31 30 0:29 / /mnt/polaris/nas-1 rw,relatime - cifs //nas/share rw\n",
            "32 30 0:30 / /mnt/polaris/with\\040space rw,relatime - cifs //nas/other rw\n"
        );
        assert!(mountinfo_lists(table, "/mnt/polaris/nas-1"));
        assert!(mountinfo_lists(table, "/mnt/polaris/with space"));
        // A path under a mount point is not itself one.
        assert!(!mountinfo_lists(table, "/mnt/polaris/nas-1/sub"));
        assert!(!mountinfo_lists(table, "/mnt/polaris"));
    }

    /// A share mounted before `mfsymlinks` was asked for is remounted with it,
    /// and one that already has every flag is left alone.
    #[test]
    fn a_live_mount_missing_a_requested_flag_is_found() {
        let table = concat!(
            "31 30 0:29 / /mnt/polaris/nas-1 rw,relatime - cifs //nas/share rw,vers=3.0,uid=0,nobrl\n",
            "32 30 0:30 / /mnt/polaris/nas-2 rw,relatime - cifs //nas/other rw,vers=3.0,nobrl,mfsymlinks\n"
        );
        let requested = "vers=3.0,uid=0,gid=0,file_mode=0666,dir_mode=0777,nobrl,mfsymlinks";
        let old = mountinfo_options(table, "/mnt/polaris/nas-1").unwrap();
        assert_eq!(missing_flags(requested, &old), vec!["mfsymlinks"]);
        let current = mountinfo_options(table, "/mnt/polaris/nas-2").unwrap();
        assert!(missing_flags(requested, &current).is_empty());
        assert!(mountinfo_options(table, "/mnt/polaris/nas-3").is_none());
        // Per-mount options count too, and stacked mounts read as the top one.
        let stacked = concat!(
            "31 30 0:29 / /mnt/x rw - cifs //a/b rw\n",
            "33 31 0:31 / /mnt/x ro,noatime - nfs a:/b rw,hard\n"
        );
        let top = mountinfo_options(stacked, "/mnt/x").unwrap();
        assert!(missing_flags("noatime,hard", &top).is_empty());
        assert_eq!(missing_flags("soft", &top), vec!["soft"]);
    }

    #[cfg(unix)]
    #[test]
    fn command_message_prefers_the_first_stderr_line() {
        use std::os::unix::process::ExitStatusExt;
        let failed = std::process::ExitStatus::from_raw(256);
        let with_stderr = std::process::Output {
            status: failed,
            stdout: b"ignored".to_vec(),
            stderr: b"\nmount error(112): Host is down\nRefer to the mount.cifs(8) manual page\n"
                .to_vec(),
        };
        assert_eq!(
            command_message(&with_stderr),
            "mount error(112): Host is down"
        );

        // Nothing printed at all still names something actionable.
        let silent = std::process::Output {
            status: failed,
            stdout: Vec::new(),
            stderr: Vec::new(),
        };
        assert_eq!(command_message(&silent), "exit status 1");
    }

    /// The reason a mount failure carries reaches the caller verbatim, so it may
    /// only ever hold the helper's own diagnostic - never a host-side path.
    #[cfg(unix)]
    #[test]
    fn two_builds_never_stage_under_one_name() {
        assert_ne!(staged_name("ctx"), staged_name("ctx"));
    }

    #[test]
    fn a_failed_detach_does_not_name_the_host_path() {
        let target =
            std::env::temp_dir().join(format!("polaris-hostd-test-detach-{}", std::process::id()));
        std::fs::create_dir_all(&target).unwrap();
        let reason = match force_unmount(&target) {
            Err(MountError::Failed(reason)) => reason,
            other => panic!(
                "detaching a path that is not mounted must fail: {}",
                other.is_ok()
            ),
        };
        let _ = std::fs::remove_dir(&target);
        assert!(!reason.contains(&*target.to_string_lossy()));
        assert!(!reason.contains(&*std::env::temp_dir().to_string_lossy()));
    }

    /// Output past the cap used to abort the whole daemon whenever it held a
    /// character wider than a byte, which binary output guarantees.
    #[test]
    fn exec_output_is_cut_on_a_character_boundary() {
        let mut wide = "€".repeat(EXEC_RUN_MAX_OUTPUT);
        truncate_on_char_boundary(&mut wide, EXEC_RUN_MAX_OUTPUT);
        assert!(wide.len() <= EXEC_RUN_MAX_OUTPUT);
        // Every character survived whole; none was cut in half.
        assert!(wide.chars().all(|c| c == '€'));

        // Binary output decodes to replacement characters, also three bytes.
        let mut lossy = String::from_utf8_lossy(&vec![0xff; EXEC_RUN_MAX_OUTPUT]).into_owned();
        truncate_on_char_boundary(&mut lossy, EXEC_RUN_MAX_OUTPUT);
        assert!(lossy.len() <= EXEC_RUN_MAX_OUTPUT);
        assert!(lossy.chars().all(|c| c == char::REPLACEMENT_CHARACTER));

        // Anything under the cap is left alone.
        let mut short = "created".to_string();
        truncate_on_char_boundary(&mut short, EXEC_RUN_MAX_OUTPUT);
        assert_eq!(short, "created");
    }

    #[test]
    fn capabilities_reports_flags() {
        let mut config = Config::from_env();
        config.auto_update = false;
        let caps = capabilities(&config);
        assert_eq!(caps["hostFilesystem"], false);
        assert_eq!(caps["nativeMounts"], true);
        assert_eq!(caps["autoUpdate"], false);
        // Presence-based flags are booleans regardless of host.
        assert!(caps["docker"].is_boolean());
        assert!(caps["systemd"].is_boolean());
        assert!(caps["privateNetworks"].is_boolean());
        assert!(caps["sealedNetworks"].is_boolean());
        assert!(caps["privateNames"].is_boolean());
        assert!(caps["limitedNetworks"].is_boolean());
        assert_eq!(caps["countedRestart"], true);
        assert_eq!(caps["gpuDevices"], true);
        assert_eq!(caps["buildOptions"], true);
        assert_eq!(caps["buildNoCache"], true);
        assert_eq!(caps["serviceFiles"], true);
        assert_eq!(caps["sessionMachines"], true);
        assert_eq!(caps["hardening"], true);
    }
}
