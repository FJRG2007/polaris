//! Private networks for deployed services.
//!
//! Every deployed service used to join one shared network, so any container
//! Polaris ran could reach any other by name - a database in one project was one
//! connection string away from an application in another. A private network is
//! the fix: the services of one environment (or of one link on its canvas) join a
//! network of their own, and only those services can reach each other on it.
//!
//! Compose cannot create these itself. A deploy is one compose project per
//! service, a network compose creates belongs to the project that created it, and
//! a second project that names the same network is refused - the same reason the
//! shared proxy network is declared external. So the daemon creates each private
//! network the first time a spec names it, before `compose up` runs.
//!
//! Only names under the private prefix are ever created, and the only other thing
//! done to one is attaching Polaris's own containers to it - the dashboard (found
//! by the `polaris.role=edge` label the stack gives it) and the edge, the guard
//! and the remote desktop gateway of the same compose project - so the data
//! browser can still open a database that has left the shared network, and the
//! edge and the gateway can still dial a service by name.
//! Nothing an app sends can name any other container or any other network.
//!
//! Three more kinds carry a service's private names (`<name>.polaris.internal`
//! and the bare `<name>`): one per environment (`n`), one per service in a
//! linked environment (`p`), and one per link between two projects (`x`). Those
//! names are chosen by whoever owns the service, so Polaris's own containers are
//! never attached to them: a stack container that resolves `postgres` must find
//! the stack's database, never a service somebody called `postgres`.
//!
//! An environment that limits where its services connect to uses two of its own
//! instead: `c` in place of `e`, and `m` in place of `n`. Both are created
//! `--internal`, so nothing on them has a route off the machine and the
//! environment's outgoing proxy is the one way out. The stack joins the first, as
//! it does an ordinary environment network, so domains keep answering.

use crate::subnets::{self, Net};
use std::collections::BTreeMap;
use std::process::{Command, Stdio};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

/// The prefix every private network carries, and the only names this module acts on.
const PREFIX: &str = "polaris-net-";

/// The label every private network is created with, so unused ones can be pruned
/// without touching anybody else's networks.
const LABEL: &str = "polaris.network=private";

/// How many subnets are tried when the engine says one is already in use.
const SUBNET_ATTEMPTS: u32 = 32;

/// A private network name as the dashboard mints them: the prefix, one letter for
/// what it scopes (`e` an environment, `s` a service, `n` an environment's
/// names, `p` a service's names, `x` a link between two projects, `i` a sealed
/// network - a Code session's own, or a remote desktop connector's proxy
/// network, `c` a limited environment, `m` a limited environment's names), and
/// ten hex characters.
pub fn is_private_network(name: &str) -> bool {
    let Some(rest) = name.strip_prefix(PREFIX) else {
        return false;
    };
    let mut chars = rest.chars();
    matches!(
        chars.next(),
        Some('e' | 's' | 'n' | 'p' | 'x' | 'i' | 'c' | 'm')
    ) && rest.len() == 11
        && chars.all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
}

/// Whether a private network carries names its owner chose, which Polaris's own
/// containers are never attached to (see the module notes).
pub fn is_names_network(name: &str) -> bool {
    is_private_network(name)
        && matches!(
            name.as_bytes().get(PREFIX.len()),
            Some(b'n' | b'p' | b'x' | b'm')
        )
}

/// Whether a network must have no route off the machine: a sealed one, or one of
/// the two a limited environment's services are on.
pub fn is_routeless_network(name: &str) -> bool {
    is_private_network(name)
        && matches!(name.as_bytes().get(PREFIX.len()), Some(b'i' | b'c' | b'm'))
}

/// Whether a network is a sealed one: a Code session whose environment limits its
/// network is on it alone, beside its egress proxy, or a remote desktop
/// connector's own proxy network. Always created `--internal`, so nothing on it
/// has a route off the machine, and the dashboard is attached to it (for a
/// session's preview, or so the gateway can dial the connector's proxy when it
/// runs in the web container) - plus the desktop gateway too when the network
/// carries a connector (`sealed_joiners`) - never the edge, which would be a way
/// to every app this machine serves that does not pass the session's proxy.
pub fn is_sealed_network(name: &str) -> bool {
    is_private_network(name) && name.as_bytes().get(PREFIX.len()) == Some(&b'i')
}

/// Whether a network is the one a link between two projects runs over - the only
/// kind `cut` acts on.
pub fn is_link_network(name: &str) -> bool {
    is_names_network(name) && name.as_bytes().get(PREFIX.len()) == Some(&b'x')
}

/// Close a link between two projects now: every container on its network is
/// disconnected from it, so the two services stop reaching each other at once
/// rather than on their next deploy. The network itself is left, empty, for the
/// reconcile to remove; a container that is restarted does not rejoin it, since
/// a disconnect also drops it from the container's own settings. A network that
/// is not there is nothing to close.
pub fn cut(name: &str) -> Result<usize, String> {
    if !is_link_network(name) {
        return Err("only a link network can be cut".into());
    }
    if !exists(name) {
        return Ok(0);
    }
    let Some(attached) = attached_ids(name) else {
        return Err(format!("could not read who is on {name}"));
    };
    for id in &attached {
        let (ok, said) = docker(&[
            "network".to_string(),
            "disconnect".to_string(),
            "-f".to_string(),
            name.to_string(),
            id.clone(),
        ]);
        if !ok {
            return Err(format!(
                "could not disconnect a container from {name}: {}",
                said.trim()
            ));
        }
    }
    // Read back: what decides whether access is closed is who is still on it.
    match attached_ids(name) {
        Some(left) if left.is_empty() => Ok(attached.len()),
        _ => Err(format!("{name} still has containers on it")),
    }
}

/// Whether Polaris's own containers join a private network: the environment and
/// service networks, which carry only container names Polaris minted.
fn stack_joins(name: &str) -> bool {
    is_private_network(name) && !is_names_network(name)
}

/// FNV-1a over the name, so a network asks for the same fallback range every time
/// it is recreated rather than wandering.
fn name_hash(name: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in name.bytes() {
        hash ^= u32::from(byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

/// Whether a subnet it was given is already in use, which moves on to the next.
fn subnet_taken(said: &str) -> bool {
    said.to_ascii_lowercase().contains("overlap")
}

/// The arguments that create one private network. `ipv6` asks a bridge for dual
/// stack, with Docker choosing a unique local prefix for it; an overlay is never
/// asked, since swarm refuses IPv6 without a prefix given to it.
pub fn create_args(name: &str, swarm: bool, subnet: Option<&str>, ipv6: bool) -> Vec<String> {
    let mut args = vec![
        "network".to_string(),
        "create".to_string(),
        "--label".to_string(),
        LABEL.to_string(),
    ];
    // Every attempt, fallback ranges included: a sealed network made without it
    // would be an ordinary one under a name that promises otherwise.
    if is_routeless_network(name) {
        args.push("--internal".to_string());
    }
    if swarm {
        // A stack's services run as swarm tasks, which can only join an overlay;
        // attachable so the dashboard's plain container can join it too.
        args.extend(["--driver", "overlay", "--attachable"].map(String::from));
    } else {
        args.extend(["--driver", "bridge"].map(String::from));
        if ipv6 {
            args.push("--ipv6".to_string());
        }
    }
    if let Some(subnet) = subnet {
        args.push("--subnet".to_string());
        args.push(subnet.to_string());
    }
    args.push(name.to_string());
    args
}

/// Run `docker` with these arguments and answer whether it worked and what it said.
fn docker(args: &[String]) -> (bool, String) {
    match Command::new("docker")
        .args(args)
        .stdin(Stdio::null())
        .output()
    {
        Ok(output) => {
            let mut said = String::from_utf8_lossy(&output.stderr).to_string();
            said.push_str(&String::from_utf8_lossy(&output.stdout));
            (output.status.success(), said)
        }
        Err(error) => (false, error.to_string()),
    }
}

/// Whether an existing network has no route off the machine, as Docker reports it.
fn is_internal(name: &str) -> bool {
    let (ok, printed) = docker(&[
        "network".to_string(),
        "inspect".to_string(),
        "--format".to_string(),
        "{{.Internal}}".to_string(),
        name.to_string(),
    ]);
    ok && printed.trim() == "true"
}

/// Refuse a sealed network that is not internal - one somebody made by hand under
/// the name, or left from anything else. Failing here fails the deploy, which is
/// the safe answer: the session does not start rather than starting with a route.
pub fn sealed_check(name: &str, internal: bool) -> Result<(), String> {
    if is_routeless_network(name) && !internal {
        return Err(format!(
            "{name} exists without --internal, so what runs on it could reach anywhere"
        ));
    }
    Ok(())
}

fn exists(name: &str) -> bool {
    docker(&[
        "network".to_string(),
        "inspect".to_string(),
        name.to_string(),
    ])
    .0
}

/// The subnets of every network the engine holds here.
fn engine_subnets() -> Vec<Net> {
    let (ok, printed) = docker(&["network".to_string(), "ls".to_string(), "-q".to_string()]);
    if !ok {
        return Vec::new();
    }
    let mut args: Vec<String> = [
        "network",
        "inspect",
        "--format",
        "{{range .IPAM.Config}}{{.Subnet}} {{end}}",
    ]
    .map(String::from)
    .into();
    args.extend(ids_of(&printed));
    let (_, printed) = docker(&args);
    printed.split_whitespace().filter_map(Net::parse).collect()
}

/// Create one network on an explicit subnet from Polaris's range (see
/// `subnets`), clear of the host's routes and of every other network.
///
/// A bridge is asked for dual stack first. An engine that cannot give it one
/// refuses, and the network is made IPv4-only; what it ended up with is reported
/// by `reconcile`, so the dashboard never claims IPv6 a network does not have.
fn create(name: &str, swarm: bool) -> Result<(), String> {
    let mut taken = engine_subnets();
    taken.extend(
        subnets::host_routes()
            .iter()
            .filter(|route| !route.is_default())
            .map(|route| route.net),
    );
    for _ in 0..SUBNET_ATTEMPTS {
        let Some(net) = subnets::allocate(name_hash(name), &taken) else {
            break;
        };
        let subnet = net.to_string();
        if !swarm && docker(&create_args(name, false, Some(&subnet), true)).0 {
            return Ok(());
        }
        let (ok, said) = docker(&create_args(name, swarm, Some(&subnet), false));
        if ok || exists(name) {
            return Ok(());
        }
        if !subnet_taken(&said) {
            return Err(format!("could not create network {name}: {}", said.trim()));
        }
        taken.push(net);
    }
    Err(format!(
        "could not create network {name}: this server has no address range left for another network"
    ))
}

/// Marks a project's own default network that was given its range by Polaris.
const OWN_DEFAULT: &str = "polaris.network=default";

/// Whether the engine has no range of its own left to give a new network.
fn pools_empty(said: &str) -> bool {
    said.to_ascii_lowercase().contains("fully subnetted")
}

/// The range to write for a project's own default network, which compose creates
/// with whatever the engine hands out. The engine has some thirty ranges for
/// every network on the machine, and a server with more projects than that could
/// not start another one. `None` leaves it to compose, as long as there is a range
/// left to hand out.
///
/// A network that already has a range from here keeps it in every later file: a
/// file that stopped naming it would have compose replace the network under the
/// containers on it.
pub fn default_subnet(project: &str) -> Option<String> {
    let name = format!("{project}_default");
    let (ok, printed) = docker(
        &[
            "network",
            "inspect",
            "--format",
            "{{index .Labels \"polaris.network\"}} {{range .IPAM.Config}}{{.Subnet}} {{end}}",
            &name,
        ]
        .map(String::from),
    );
    if ok {
        return kept_subnet(&printed);
    }
    let probe = format!("polaris-range-probe-{:08x}", name_hash(&name));
    let remove = || docker(&["network", "rm", &probe].map(String::from));
    let (ok, said) = docker(&["network", "create", &probe].map(String::from));
    if ok {
        remove();
        return None;
    }
    if !pools_empty(&said) {
        return None;
    }
    let mut taken = engine_subnets();
    taken.extend(
        subnets::host_routes()
            .iter()
            .filter(|route| !route.is_default())
            .map(|route| route.net),
    );
    for _ in 0..SUBNET_ATTEMPTS {
        let net = subnets::allocate(name_hash(&name), &taken)?;
        let subnet = net.to_string();
        if docker(&["network", "create", "--subnet", &subnet, &probe].map(String::from)).0 {
            remove();
            return Some(subnet);
        }
        taken.push(net);
    }
    None
}

/// The range of an existing default network when it was Polaris that gave it one,
/// from its label and its ranges as the engine prints them. Pure.
fn kept_subnet(printed: &str) -> Option<String> {
    let mut words = printed.split_whitespace();
    if words.next() != OWN_DEFAULT.split('=').nth(1) {
        return None;
    }
    words.find_map(Net::parse).map(|net| net.to_string())
}

/// The lines that give a project's default network its range. Pure.
pub fn default_network_lines(subnet: &str) -> String {
    format!(
        "  default:\n    labels:\n      - \"{OWN_DEFAULT}\"\n    ipam:\n      config:\n        - subnet: \"{subnet}\"\n"
    )
}

/// When each network was last named by a deploy. Held while one is made or
/// moved, so a move never removes a network a deploy is about to join.
static RECENT: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());

/// How long after a deploy named it a network is left where it is: compose joins
/// it only after `ensure` has returned.
const SETTLE: Duration = Duration::from_secs(30 * 60);

/// Whether a network on reserved addresses can be moved without stopping
/// anything: a bridge with nothing of anybody's on it, stopped containers
/// included (one would be left naming a network that no longer exists). A
/// network a service is on is never moved: disconnecting it would break that
/// service's open connections. Pure.
pub fn movable(
    driver: &str,
    nets: &[Net],
    lans: &[Net],
    on_it: &[String],
    stack: &[String],
) -> bool {
    driver == "bridge" && subnets::reserved_overlap(nets, lans) && only_stack_attached(on_it, stack)
}

/// Make a network again on a safe subnet when `movable` allows it; the caller
/// attaches Polaris's own containers back.
fn move_off_reserved(name: &str, stack: &[String]) {
    let recent = RECENT.lock().unwrap_or_else(PoisonError::into_inner);
    if recent.get(name).is_some_and(|at| at.elapsed() < SETTLE) {
        return;
    }
    let (ok, printed) = docker(&[
        "network".to_string(),
        "inspect".to_string(),
        "--format".to_string(),
        "{{.Driver}} {{range .IPAM.Config}}{{.Subnet}} {{end}}".to_string(),
        name.to_string(),
    ]);
    if !ok {
        return;
    }
    let mut words = printed.split_whitespace();
    let driver = words.next().unwrap_or_default();
    let nets: Vec<Net> = words.filter_map(Net::parse).collect();
    let (ok, on_it) = docker(&[
        "ps".to_string(),
        "-a".to_string(),
        "-q".to_string(),
        "--no-trunc".to_string(),
        "--filter".to_string(),
        format!("network={name}"),
    ]);
    let lans = subnets::lan_nets(&subnets::host_routes());
    if !ok || !movable(driver, &nets, &lans, &ids_of(&on_it), stack) {
        return;
    }
    for id in stack {
        let _ = docker(&[
            "network".to_string(),
            "disconnect".to_string(),
            "-f".to_string(),
            name.to_string(),
            id.clone(),
        ]);
    }
    if docker(&["network".to_string(), "rm".to_string(), name.to_string()]).0 {
        if let Err(error) = create(name, false) {
            eprintln!("polaris-hostd: {error}");
        }
    }
}

/// The services of Polaris's own stack that have to reach what is on a private
/// network: the dashboard (its data browser opens databases by name), the edge
/// that routes to services with no published port, the guard in front of it, and
/// the remote desktop gateway, which dials a desktop by the same names the
/// dashboard would.
const STACK_SERVICES: &[&str] = &["web", "traefik", "edge-guard", GATEWAY_SERVICE];

/// The compose service of the remote desktop gateway. It carries the
/// `polaris.role=edge` label too - the edge only routes containers that do - so it
/// is the one edge-labeled container that is never the dashboard.
const GATEWAY_SERVICE: &str = "desktop-gateway";

/// The edge-labeled containers, the dashboard first.
///
/// Since the gateway carries the same label, `ps` can list it before the
/// dashboard, and whichever comes first is the one a sealed network is joined by
/// and the one whose compose project names the rest of the stack. So each id is
/// paired with its compose service and the gateway is moved behind everything
/// else, keeping the order otherwise; an id whose service could not be read stays
/// where it was, since an install predating the gateway labels only its dashboard.
fn dashboard_first(edge: Vec<(String, String)>) -> Vec<String> {
    let (gateways, others): (Vec<_>, Vec<_>) = edge
        .into_iter()
        .partition(|(_, service)| service == GATEWAY_SERVICE);
    others
        .into_iter()
        .chain(gateways)
        .map(|(id, _)| id)
        .collect()
}

/// The compose service a container belongs to, or empty when it has none.
fn compose_service(id: &str) -> String {
    let (ok, service) = docker(&[
        "inspect".to_string(),
        "--format".to_string(),
        "{{index .Config.Labels \"com.docker.compose.service\"}}".to_string(),
        id.to_string(),
    ]);
    if ok {
        service.trim().to_string()
    } else {
        String::new()
    }
}

/// Container ids as `docker ps -q` prints them, and nothing else.
fn ids_of(printed: &str) -> Vec<String> {
    printed
        .split_whitespace()
        .filter(|id| !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(String::from)
        .collect()
}

/// A compose project name as compose writes it into its label.
fn valid_compose_project(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

/// The containers of Polaris's own stack on this machine: the dashboard, found by
/// the label the stack gives it, and the edge and guard of the same compose
/// project. Found by the dashboard's project rather than by name, because an
/// install names its containers after whatever directory it was started from.
fn stack_container_ids() -> Vec<String> {
    let (ok, printed) = docker(&[
        "ps".to_string(),
        "-q".to_string(),
        "--filter".to_string(),
        "label=polaris.role=edge".to_string(),
    ]);
    if !ok {
        return Vec::new();
    }
    let edge = ids_of(&printed);
    // One edge-labeled container is the common case and needs no reading.
    let mut ids = if edge.len() > 1 {
        let labeled = edge
            .into_iter()
            .map(|id| {
                let service = compose_service(&id);
                (id, service)
            })
            .collect();
        dashboard_first(labeled)
    } else {
        edge
    };
    let Some(dashboard) = ids.first().cloned() else {
        return ids;
    };
    let (ok, project) = docker(&[
        "inspect".to_string(),
        "--format".to_string(),
        "{{index .Config.Labels \"com.docker.compose.project\"}}".to_string(),
        dashboard,
    ]);
    let project = project.trim().to_string();
    if !ok || !valid_compose_project(&project) {
        return ids;
    }
    for service in STACK_SERVICES {
        let (ok, printed) = docker(&[
            "ps".to_string(),
            "-q".to_string(),
            "--filter".to_string(),
            format!("label=com.docker.compose.project={project}"),
            "--filter".to_string(),
            format!("label=com.docker.compose.service={service}"),
        ]);
        if ok {
            for id in ids_of(&printed) {
                if !ids.contains(&id) {
                    ids.push(id);
                }
            }
        }
    }
    ids
}

/// The dashboard alone, out of the stack's containers: `stack_container_ids` puts
/// it first (the edge-labeled container that is not the desktop gateway), before
/// the edge, the guard and the gateway. A sealed network's base joiner
/// (`sealed_joiners` adds the gateway too for a connector's network).
fn dashboard_only(stack: &[String]) -> Vec<String> {
    stack.first().cloned().into_iter().collect()
}

/// The compose project a remote desktop network path's connector runs under
/// (`connectorNames` in the dashboard's `remote-desktops-tailnet.ts`).
const CONNECTOR_PROJECT: &str = "polaris-rdnet-";

/// Whether a compose project is a remote desktop connector's.
pub fn is_connector_project(project: &str) -> bool {
    project.starts_with(CONNECTOR_PROJECT)
}

/// Whether a network's attached container names, as `network inspect` prints
/// them space-separated, include a remote desktop connector. Pure.
pub fn names_carry_connector(printed: &str) -> bool {
    printed
        .split_whitespace()
        .any(|name| name.trim_start_matches('/').starts_with(CONNECTOR_PROJECT))
}

/// Who joins a sealed network: the dashboard alone, and when the network carries
/// a remote desktop connector, the desktop gateway too - it is the gateway that
/// makes every session's dial through the connector's proxy, so a connector it
/// cannot reach reads as one that is down. Pure.
pub fn sealed_joiners(stack: &[String], gateways: &[String], connector: bool) -> Vec<String> {
    let mut joiners = dashboard_only(stack);
    if connector {
        for id in gateways {
            if stack.contains(id) && !joiners.contains(id) {
                joiners.push(id.clone());
            }
        }
    }
    joiners
}

/// The desktop gateway's containers among the stack's.
fn gateway_ids(stack: &[String]) -> Vec<String> {
    stack
        .iter()
        .filter(|id| compose_service(id) == GATEWAY_SERVICE)
        .cloned()
        .collect()
}

/// Whether a network has a remote desktop connector attached now.
fn carries_connector(name: &str) -> bool {
    let (ok, printed) = docker(&[
        "network".to_string(),
        "inspect".to_string(),
        "--format".to_string(),
        "{{range .Containers}}{{.Name}} {{end}}".to_string(),
        name.to_string(),
    ]);
    ok && names_carry_connector(&printed)
}

/// Attach Polaris's own containers to a network. Already attached is fine, and so
/// is there being none - an install whose dashboard is elsewhere attaches nothing.
fn attach_stack(name: &str, stack: &[String]) {
    for id in stack {
        let _ = docker(&[
            "network".to_string(),
            "connect".to_string(),
            name.to_string(),
            id.clone(),
        ]);
    }
}

/// Make sure every private network a spec names exists, before compose is asked
/// to join it. Names that are not private are left alone: the shared networks are
/// created by the daemon at startup or by the stack itself.
pub fn ensure(networks: &[String], swarm: bool, connector: bool) -> Result<(), String> {
    let private: Vec<&String> = networks
        .iter()
        .filter(|name| is_private_network(name))
        .collect();
    if private.is_empty() {
        return Ok(());
    }
    let stack = if private.iter().any(|name| stack_joins(name)) {
        stack_container_ids()
    } else {
        Vec::new()
    };
    for name in private {
        {
            let mut recent = RECENT.lock().unwrap_or_else(PoisonError::into_inner);
            recent.retain(|_, at| at.elapsed() < SETTLE);
            recent.insert(name.clone(), Instant::now());
            if !exists(name) {
                create(name, swarm)?;
            }
        }
        if is_routeless_network(name) {
            sealed_check(name, is_internal(name))?;
        }
        if is_sealed_network(name) {
            let gateways = if connector {
                gateway_ids(&stack)
            } else {
                Vec::new()
            };
            attach_stack(name, &sealed_joiners(&stack, &gateways, connector));
        } else if stack_joins(name) {
            attach_stack(name, &stack);
        }
    }
    Ok(())
}

/// What a reconcile did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Reconciled {
    pub kept: usize,
    pub removed: usize,
    /// The kept networks that are dual stack, so the dashboard can say so.
    pub ipv6: Vec<String>,
}

/// Which private networks on this machine are no longer wanted: every one not
/// named in `keep`. Pure, so the one decision here that removes something is the
/// part that is tested.
pub fn unwanted<'a>(present: &'a [String], keep: &[String]) -> Vec<&'a String> {
    present
        .iter()
        .filter(|name| is_private_network(name) && !keep.contains(name))
        .collect()
}

/// Whether every container on a network is one of Polaris's own - the one case in
/// which a network nothing wants can go. A network an application is still on is
/// left exactly as it is, stack attachments included, because that application
/// has not been redeployed onto its new networks yet and is still reached there.
pub fn only_stack_attached(attached: &[String], stack: &[String]) -> bool {
    attached.iter().all(|id| {
        stack
            .iter()
            .any(|own| own.starts_with(id.as_str()) || id.starts_with(own.as_str()))
    })
}

/// The ids of the containers on a network, or None when Docker would not say.
fn attached_ids(name: &str) -> Option<Vec<String>> {
    let (ok, printed) = docker(&[
        "network".to_string(),
        "inspect".to_string(),
        "--format".to_string(),
        "{{range $id, $c := .Containers}}{{$id}} {{end}}".to_string(),
        name.to_string(),
    ]);
    ok.then(|| ids_of(&printed))
}

/// Bring this machine's private networks in line with the ones Polaris still has a
/// use for: Polaris's own containers are attached to every wanted one - the edge
/// loses its attachments whenever it is recreated by an update - and a network
/// nothing wants any more, and that nothing but Polaris's own containers is on, is
/// detached from them and removed.
pub fn reconcile(keep: &[String]) -> Reconciled {
    let (ok, printed) = docker(&[
        "network".to_string(),
        "ls".to_string(),
        "--filter".to_string(),
        format!("label={LABEL}"),
        "--format".to_string(),
        "{{.Name}} {{.IPv6}}".to_string(),
    ]);
    if !ok {
        return Reconciled::default();
    }
    let listed = listed_networks(&printed);
    let present: Vec<String> = listed.iter().map(|(name, _)| name.clone()).collect();
    let stack = stack_container_ids();
    let mut report = Reconciled::default();
    let gone = unwanted(&present, keep);
    for name in &present {
        let removable = gone.contains(&name)
            && attached_ids(name).is_some_and(|attached| only_stack_attached(&attached, &stack));
        if removable {
            for id in &stack {
                let _ = docker(&[
                    "network".to_string(),
                    "disconnect".to_string(),
                    "-f".to_string(),
                    name.clone(),
                    id.clone(),
                ]);
            }
            if docker(&["network".to_string(), "rm".to_string(), name.clone()]).0 {
                report.removed += 1;
            }
        } else {
            if !gone.contains(&name) {
                move_off_reserved(name, &stack);
            }
            if is_sealed_network(name) {
                // The gateway is recreated by an update like the edge, so a
                // connector's network gets it back here.
                let connector = carries_connector(name);
                let gateways = if connector {
                    gateway_ids(&stack)
                } else {
                    Vec::new()
                };
                attach_stack(name, &sealed_joiners(&stack, &gateways, connector));
            } else if stack_joins(name) {
                attach_stack(name, &stack);
            }
            report.kept += 1;
            if listed.iter().any(|(listed, ipv6)| listed == name && *ipv6) {
                report.ipv6.push(name.clone());
            }
        }
    }
    report
}

/// The private networks `docker network ls` printed as `<name> <ipv6>` lines, with
/// whether each is dual stack. Anything else on a line is ignored.
pub fn listed_networks(printed: &str) -> Vec<(String, bool)> {
    printed
        .lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let name = parts.next()?;
            is_private_network(name).then(|| (name.to_string(), parts.next() == Some("true")))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_a_network_with_nothing_on_it_is_moved() {
        let net = |text: &str| vec![super::Net::parse(text).unwrap()];
        let stack = vec!["aaaa".to_string()];
        let service = vec!["aaaa".to_string(), "bbbb".to_string()];
        let bad = net("192.168.96.0/20");
        assert!(super::movable("bridge", &bad, &[], &[], &stack));
        assert!(super::movable("bridge", &bad, &[], &stack, &stack));
        assert!(!super::movable("bridge", &bad, &[], &service, &stack));
        assert!(!super::movable("overlay", &bad, &[], &[], &stack));
        let good = net("10.208.1.0/24");
        assert!(!super::movable("bridge", &good, &[], &[], &stack));
    }

    #[test]
    fn a_connector_network_is_joined_by_the_gateway_too_and_no_other_sealed_one_is() {
        let stack = vec!["dash".to_string(), "edge".to_string(), "gw".to_string()];
        let gateways = vec!["gw".to_string()];
        assert_eq!(sealed_joiners(&stack, &gateways, true), vec!["dash", "gw"]);
        assert_eq!(sealed_joiners(&stack, &gateways, false), vec!["dash"]);
        // A gateway id that is not one of the stack's is never attached.
        assert_eq!(
            sealed_joiners(&stack, &["other".to_string()], true),
            vec!["dash"]
        );
        // No dashboard found, nothing joins.
        assert!(sealed_joiners(&[], &gateways, true).is_empty());
    }

    #[test]
    fn a_connector_is_told_by_its_project_and_by_its_container_name() {
        assert!(is_connector_project("polaris-rdnet-0123456789"));
        assert!(!is_connector_project("polaris-session-0123456789"));
        assert!(names_carry_connector(
            "polaris-rdnet-0123456789-polaris-rdnet-0123456789-1 polaris-web-1 "
        ));
        assert!(names_carry_connector("/polaris-rdnet-ab"));
        assert!(!names_carry_connector("polaris-web-1 polaris-session-x-1"));
        assert!(!names_carry_connector(""));
    }

    use super::*;

    #[test]
    fn a_default_network_keeps_only_a_range_polaris_gave_it() {
        assert_eq!(
            kept_subnet("default 10.214.9.0/24 fd00::/64\n"),
            Some("10.214.9.0/24".to_string())
        );
        // One compose made by itself has no label, whatever range it is on.
        assert_eq!(kept_subnet(" 172.21.0.0/16 \n"), None);
        assert_eq!(kept_subnet("10.214.9.0/24\n"), None);
        assert_eq!(kept_subnet("private 10.214.9.0/24\n"), None);
        assert_eq!(kept_subnet(""), None);
    }

    #[test]
    fn only_an_engine_with_no_ranges_left_is_given_one() {
        assert!(pools_empty(
            "Error response from daemon: all predefined address pools have been fully subnetted"
        ));
        assert!(!pools_empty("Cannot connect to the Docker daemon"));
        assert!(!pools_empty("network with name p_default already exists"));
    }

    #[test]
    fn only_the_minted_shape_is_private() {
        assert!(is_private_network("polaris-net-e0123456789"));
        assert!(is_private_network("polaris-net-sabcdef0123"));
        assert!(is_private_network("polaris-net-n0123456789"));
        assert!(is_private_network("polaris-net-p0123456789"));
        assert!(is_private_network("polaris-net-x0123456789"));
        for other in [
            "polaris-proxy",
            "polaris-net-",
            "polaris-net-z0123456789",
            "polaris-net-e012345678",
            "polaris-net-e0123456789a",
            "polaris-net-eABCDEF0123",
            "bridge",
            "host",
        ] {
            assert!(!is_private_network(other), "{other}");
        }
    }

    #[test]
    fn a_sealed_network_is_private_internal_and_never_joined_by_the_edge() {
        assert!(is_private_network("polaris-net-i0123456789"));
        assert!(is_sealed_network("polaris-net-iabcdef0123"));
        assert!(!is_sealed_network("polaris-net-s0123456789"));
        assert!(!is_sealed_network("polaris-net-i012345678"));
        assert!(!is_names_network("polaris-net-i0123456789"));
        for (subnet, ipv6) in [(None, true), (None, false), (Some("10.211.4.0/24"), false)] {
            let args = create_args("polaris-net-i0123456789", false, subnet, ipv6);
            assert!(args.contains(&"--internal".to_string()), "{args:?}");
            assert_eq!(args.last().unwrap(), "polaris-net-i0123456789");
        }
        assert!(!create_args("polaris-net-s0123456789", false, None, false)
            .contains(&"--internal".to_string()));
        let stack = vec![
            "dashboard".to_string(),
            "edge".to_string(),
            "guard".to_string(),
        ];
        assert_eq!(dashboard_only(&stack), vec!["dashboard".to_string()]);
        assert!(dashboard_only(&[]).is_empty());
    }

    #[test]
    fn the_desktop_gateway_is_never_taken_for_the_dashboard() {
        let pair = |id: &str, service: &str| (id.to_string(), service.to_string());
        // Listed first, the gateway would be the one a sealed network is joined by.
        let ordered = dashboard_first(vec![pair("gw", "desktop-gateway"), pair("dash", "web")]);
        assert_eq!(ordered, vec!["dash".to_string(), "gw".to_string()]);
        assert_eq!(dashboard_only(&ordered), vec!["dash".to_string()]);
        // An unreadable service keeps its place, and so does an order already right.
        let ordered = dashboard_first(vec![pair("dash", ""), pair("gw", "desktop-gateway")]);
        assert_eq!(ordered, vec!["dash".to_string(), "gw".to_string()]);
        assert!(dashboard_first(Vec::new()).is_empty());
        assert!(STACK_SERVICES.contains(&GATEWAY_SERVICE));
    }

    #[test]
    fn refuses_a_sealed_name_that_is_not_internal() {
        assert!(sealed_check("polaris-net-i0123456789", false).is_err());
        assert!(sealed_check("polaris-net-i0123456789", true).is_ok());
        assert!(sealed_check("polaris-net-s0123456789", false).is_ok());
    }

    #[test]
    fn builds_the_arguments_for_either_engine() {
        assert_eq!(
            create_args("polaris-net-e0123456789", false, None, false),
            [
                "network",
                "create",
                "--label",
                "polaris.network=private",
                "--driver",
                "bridge",
                "polaris-net-e0123456789"
            ]
        );
        let dual = create_args("polaris-net-n0123456789", false, None, true);
        assert!(dual.contains(&"--ipv6".to_string()));
        assert!(!create_args("polaris-net-n0123456789", true, None, true)
            .contains(&"--ipv6".to_string()));
        let swarm = create_args(
            "polaris-net-e0123456789",
            true,
            Some("10.211.4.0/24"),
            false,
        );
        assert!(swarm.contains(&"overlay".to_string()));
        assert!(swarm.contains(&"--attachable".to_string()));
        assert!(swarm.contains(&"10.211.4.0/24".to_string()));
        assert_eq!(swarm.last().unwrap(), "polaris-net-e0123456789");
    }

    #[test]
    fn removes_only_private_networks_nobody_wants() {
        let present = vec![
            "polaris-net-e0123456789".to_string(),
            "polaris-net-eabcdefabcd".to_string(),
            "polaris-proxy".to_string(),
        ];
        let keep = vec!["polaris-net-e0123456789".to_string()];
        assert_eq!(unwanted(&present, &keep), vec![&present[1]]);
        // Nothing is wanted: still never the shared network.
        assert_eq!(unwanted(&present, &[]).len(), 2);
    }

    #[test]
    fn keeps_a_network_an_application_is_still_on() {
        let stack = vec!["aaaaaaaaaaaa".to_string(), "bbbbbbbbbbbb".to_string()];
        // Docker inspect prints full ids, ps prints short ones; either matches.
        assert!(only_stack_attached(
            &["aaaaaaaaaaaa0123456789".to_string()],
            &stack
        ));
        assert!(only_stack_attached(&[], &stack));
        assert!(!only_stack_attached(
            &["aaaaaaaaaaaa".to_string(), "cccccccccccc".to_string()],
            &stack
        ));
    }

    #[test]
    fn reads_only_container_ids_out_of_docker_ps() {
        assert_eq!(
            ids_of("3f2a1b\nzz-not-an-id\n0123abcd ; rm -rf /\n"),
            vec!["3f2a1b", "0123abcd"]
        );
        assert!(valid_compose_project("polaris"));
        assert!(!valid_compose_project("Polaris; x"));
    }

    #[test]
    fn the_stack_never_joins_a_network_of_chosen_names() {
        assert!(stack_joins("polaris-net-e0123456789"));
        assert!(stack_joins("polaris-net-s0123456789"));
        for names in [
            "polaris-net-n0123456789",
            "polaris-net-p0123456789",
            "polaris-net-x0123456789",
        ] {
            assert!(is_names_network(names), "{names}");
            assert!(!stack_joins(names), "{names}");
        }
        assert!(!is_names_network("polaris-proxy"));
    }

    #[test]
    fn only_a_link_network_can_be_cut() {
        assert!(is_link_network("polaris-net-x0123456789"));
        for other in [
            "polaris-net-n0123456789",
            "polaris-net-e0123456789",
            "polaris-proxy",
            "bridge",
        ] {
            assert!(!is_link_network(other), "{other}");
            assert!(cut(other).is_err(), "{other}");
        }
    }

    #[test]
    fn reads_which_networks_are_dual_stack() {
        assert_eq!(
            listed_networks(
                "polaris-net-n0123456789 true\npolaris-net-e0123456789 false\npolaris-proxy true\n\n"
            ),
            vec![
                ("polaris-net-n0123456789".to_string(), true),
                ("polaris-net-e0123456789".to_string(), false)
            ]
        );
    }

    #[test]
    fn leaves_names_that_are_not_private_alone() {
        // Nothing runs for these: the loop filters them out before any docker call.
        assert!(ensure(
            &["polaris-proxy".to_string(), "polaris-hub".to_string()],
            false,
            false
        )
        .is_ok());
    }

    #[test]
    fn a_limited_environment_has_no_route_out_and_keeps_its_domains() {
        for name in ["polaris-net-c0123456789", "polaris-net-m0123456789"] {
            assert!(is_private_network(name));
            assert!(is_routeless_network(name));
            assert!(!is_sealed_network(name));
            for (swarm, subnet) in [(false, None), (true, None), (false, Some("10.211.1.0/24"))] {
                let args = create_args(name, swarm, subnet, false);
                assert!(args.contains(&"--internal".to_string()));
            }
            assert!(sealed_check(name, false).is_err());
            assert!(sealed_check(name, true).is_ok());
        }
        assert!(stack_joins("polaris-net-c0123456789"));
        assert!(!stack_joins("polaris-net-m0123456789"));
        assert!(!is_routeless_network("polaris-net-e0123456789"));
    }
}
