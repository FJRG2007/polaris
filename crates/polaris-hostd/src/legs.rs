//! Legs: VLAN subinterfaces the host holds so Polaris itself sits on the isolated
//! networks the router serves (cameras, home automation), and Places finds and
//! drives devices there exactly as it does on the host's own LAN.
//!
//! A leg is `plg<vlan>` on top of the interface that carries the host's default
//! route (detected, never configured), with one address in the network's subnet
//! and nothing else: no gateway, so no route through it, ever. The whole desired
//! set is sent at once and reconciled: legs this daemon owns that are not listed
//! are removed, and only `plg*` links are ever touched. The primary interface's
//! addresses and routes are never changed, and a leg whose subnet overlaps any
//! network the host already has is refused, since that would cut the server off
//! or shadow a route.
//!
//! A leg is Polaris-to-device access, not a door in: the host firewall drops
//! everything arriving on a leg except replies and the discovery answers Places
//! needs (mDNS 5353, SSDP and WS-Discovery replies), nothing is forwarded to or
//! from a leg (docker's published ports included), and the kernel answers ARP for
//! a leg's address only on the leg.
//!
//! IPv6 on a leg is link-local only, for Matter, which speaks nothing else: no
//! router advertisements, no global address, no forwarding, and an `ip6tables`
//! twin of the input policy. Where that policy cannot be installed, IPv6 stays
//! off on the legs and IPv4 works as before.
//!
//! There are two doors in, each opt-in per leg and each only to the leg's own
//! address. A guest network's captive portal (`portal`) takes new TCP
//! connections on port 80, which the edge answers with the sign-in page. The
//! edge door (`edge`) takes them on port 443, so a device on an isolated network
//! (a TV) reaches its Polaris server over https. Nothing else is opened. A
//! firewall cannot tell host names apart, so the dashboard publishes an edge
//! route by source subnet that answers such a request with the dashboard, never
//! a deployed app. The door keeps the device's own source address, which that
//! route depends on.
//!
//! The desired set is persisted and re-applied when the daemon starts.

use std::net::Ipv4Addr;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

/// Prefix of every interface this module owns.
pub const PREFIX: &str = "plg";
const MAX_LEGS: usize = 16;
/// The chain that holds the leg input policy.
const CHAIN: &str = "POLARIS-LEGS";
/// The chain that lets new connections through a leg's doors. The name predates
/// the edge door and is kept, so an update leaves no orphaned chain behind.
const DOOR_CHAIN: &str = "POLARIS-PORTAL";
/// The port the captive portal's sign-in page is served on.
const PORTAL_PORT: &str = "80";
/// The port the edge serves https on.
const EDGE_PORT: &str = "443";
/// Interface-name wildcard iptables uses for every leg.
const WILDCARD: &str = "plg+";

/// Rules that hook a chain in, as `(chain, arguments)`, in the order they sit.
pub type Hooks = Vec<(&'static str, Vec<&'static str>)>;

static APPLY: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LegSpec {
    pub vlan: u16,
    pub address: String,
    pub prefix: u8,
    /// Whether guests on this network sign in through the captive portal, which
    /// needs port 80 on the leg's address. Absent from older dashboards: no door.
    #[serde(default)]
    pub portal: bool,
    /// Whether devices on this network may reach the server's https edge on the
    /// leg's address. Absent from older dashboards and saved sets: no door.
    #[serde(default)]
    pub edge: bool,
}

/// One port opened on one leg's own address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Door {
    pub vlan: u16,
    pub address: Ipv4Addr,
    pub port: &'static str,
}

/// The doors a desired set asks for. An address that does not parse has none;
/// `validate` refuses it anyway.
pub fn doors(legs: &[LegSpec]) -> Vec<Door> {
    let mut out = Vec::new();
    for leg in legs {
        let Ok(address) = leg.address.parse() else {
            continue;
        };
        for (open, port) in [(leg.portal, PORTAL_PORT), (leg.edge, EDGE_PORT)] {
            if open {
                out.push(Door {
                    vlan: leg.vlan,
                    address,
                    port,
                });
            }
        }
    }
    out
}

#[derive(Debug, Deserialize)]
pub struct LegsRequest {
    pub legs: Vec<LegSpec>,
}

/// A host address on an interface, as `ip -4 -o addr` prints it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostNet {
    pub iface: String,
    pub address: Ipv4Addr,
    pub prefix: u8,
}

pub fn link_name(vlan: u16) -> String {
    format!("{PREFIX}{vlan}")
}

/// The vlan a managed link name carries, None for any other interface.
pub fn managed_vlan(name: &str) -> Option<u16> {
    let rest = name.strip_prefix(PREFIX)?;
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    rest.parse().ok()
}

fn mask(prefix: u8) -> u32 {
    if prefix == 0 {
        0
    } else {
        u32::MAX << (32 - u32::from(prefix))
    }
}

fn network_of(address: Ipv4Addr, prefix: u8) -> u32 {
    u32::from(address) & mask(prefix)
}

fn overlaps(a: (Ipv4Addr, u8), b: (Ipv4Addr, u8)) -> bool {
    let shorter = a.1.min(b.1);
    network_of(a.0, shorter) == network_of(b.0, shorter)
}

/// Why a desired set is refused, or the parsed set. `host` is what the host holds
/// right now, managed legs excluded by the caller: they are being replaced.
pub fn validate(legs: &[LegSpec], host: &[HostNet]) -> Result<Vec<(u16, Ipv4Addr, u8)>, String> {
    if legs.len() > MAX_LEGS {
        return Err("too many legs".into());
    }
    let mut parsed: Vec<(u16, Ipv4Addr, u8)> = Vec::new();
    for leg in legs {
        if !(2..=4094).contains(&leg.vlan) {
            return Err(format!("vlan {} is out of range", leg.vlan));
        }
        if !(16..=30).contains(&leg.prefix) {
            return Err(format!("prefix /{} is not supported", leg.prefix));
        }
        let address: Ipv4Addr = leg
            .address
            .parse()
            .map_err(|_| format!("{} is not an IPv4 address", leg.address))?;
        if address.is_loopback()
            || address.is_link_local()
            || address.is_multicast()
            || address.is_unspecified()
            || address.is_broadcast()
        {
            return Err(format!("{address} cannot be a leg address"));
        }
        let host_bits = u32::from(address) & !mask(leg.prefix);
        if host_bits == 0 || host_bits == !mask(leg.prefix) {
            return Err(format!("{address} is the network or broadcast address"));
        }
        if parsed.iter().any(|(vlan, _, _)| *vlan == leg.vlan) {
            return Err(format!("vlan {} is listed twice", leg.vlan));
        }
        if parsed
            .iter()
            .any(|(_, other, prefix)| overlaps((address, leg.prefix), (*other, *prefix)))
        {
            return Err(format!("{address}/{} overlaps another leg", leg.prefix));
        }
        if host
            .iter()
            .any(|net| overlaps((address, leg.prefix), (net.address, net.prefix)))
        {
            return Err(format!(
                "{address}/{} overlaps a network this server is already on",
                leg.prefix
            ));
        }
        parsed.push((leg.vlan, address, leg.prefix));
    }
    Ok(parsed)
}

/// The interface the default route leaves by, from `/proc/net/route` (lowest
/// metric among the up default routes).
pub fn parse_default_iface(route: &str) -> Option<String> {
    let mut best: Option<(u32, String)> = None;
    for line in route.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 8 || cols[1] != "00000000" || cols[7] != "00000000" {
            continue;
        }
        let up = u32::from_str_radix(cols[3], 16).is_ok_and(|flags| flags & 1 == 1);
        let metric: u32 = cols[6].parse().unwrap_or(u32::MAX);
        if up && best.as_ref().is_none_or(|(m, _)| metric < *m) {
            best = Some((metric, cols[0].to_string()));
        }
    }
    best.map(|(_, iface)| iface)
}

/// `ip -4 -o addr show` lines: `2: br0    inet 192.0.2.10/24 brd ... scope global br0`.
pub fn parse_ip_addr(text: &str) -> Vec<HostNet> {
    let mut out = Vec::new();
    for line in text.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        let Some(at) = cols.iter().position(|c| *c == "inet") else {
            continue;
        };
        let (Some(iface), Some(cidr)) = (cols.get(1), cols.get(at + 1)) else {
            continue;
        };
        let Some((address, prefix)) = cidr.split_once('/') else {
            continue;
        };
        if let (Ok(address), Ok(prefix)) = (address.parse(), prefix.parse()) {
            out.push(HostNet {
                iface: iface.trim_end_matches(':').to_string(),
                address,
                prefix,
            });
        }
    }
    out
}

/// Managed links from `ip -o link show` as `(name, parent)`: `5: plg30@br0: <...`.
pub fn parse_managed_links(text: &str) -> Vec<(String, Option<String>)> {
    let mut out = Vec::new();
    for line in text.lines() {
        let Some(second) = line.split_whitespace().nth(1) else {
            continue;
        };
        let full = second.trim_end_matches(':');
        let (name, parent) = match full.split_once('@') {
            Some((name, parent)) => (name, Some(parent.to_string())),
            None => (full, None),
        };
        if managed_vlan(name).is_some() {
            out.push((name.to_string(), parent));
        }
    }
    out
}

fn add_link(parent: &str, vlan: u16, name: &str) -> Vec<String> {
    [
        "link",
        "add",
        "link",
        parent,
        "name",
        name,
        "type",
        "vlan",
        "id",
        &vlan.to_string(),
    ]
    .iter()
    .map(|p| p.to_string())
    .collect()
}

/// The `ip` commands that bring the managed links to `want`, as argument lists.
/// A link on another parent is rebuilt. Only `plg*` links are ever deleted, and
/// the parent appears only as the `link` of a creation.
pub fn plan_commands(
    parent: &str,
    want: &[(u16, Ipv4Addr, u8)],
    present: &[(String, Option<String>)],
    have: &[HostNet],
) -> Vec<Vec<String>> {
    let s = |parts: &[&str]| parts.iter().map(|p| p.to_string()).collect::<Vec<String>>();
    let mut out = Vec::new();
    for (name, _) in present {
        let Some(vlan) = managed_vlan(name) else {
            continue;
        };
        if !want.iter().any(|(v, _, _)| *v == vlan) {
            out.push(s(&["link", "del", name]));
        }
    }
    for (vlan, address, prefix) in want {
        let name = link_name(*vlan);
        match present.iter().find(|(n, _)| *n == name) {
            Some((_, current)) if current.as_deref() == Some(parent) => {}
            Some(_) => {
                out.push(s(&["link", "del", &name]));
                out.push(add_link(parent, *vlan, &name));
            }
            None => out.push(add_link(parent, *vlan, &name)),
        }
        let held: Vec<&HostNet> = have.iter().filter(|net| net.iface == name).collect();
        let exact = held.len() == 1 && held[0].address == *address && held[0].prefix == *prefix;
        // A link rebuilt above has no address left, whatever `have` says.
        let rebuilt = out.iter().any(|c| {
            c.first().map(String::as_str) == Some("link")
                && c.get(1).map(String::as_str) == Some("add")
                && c.get(5) == Some(&name)
        });
        if !exact || rebuilt {
            if !held.is_empty() && !rebuilt {
                // IPv4 only: a flush of everything takes the link-local address
                // with it, and an interface already up does not make another.
                out.push(s(&["-4", "addr", "flush", "dev", &name]));
            }
            out.push(s(&[
                "addr",
                "add",
                &format!("{address}/{prefix}"),
                "dev",
                &name,
            ]));
        }
        out.push(s(&["link", "set", &name, "up"]));
    }
    out
}

/// Kernel settings of a leg: ARP answered only for the address on the leg and
/// announced from it, loose reverse-path filtering, no redirects.
pub fn sysctls(vlan: u16) -> Vec<(String, &'static str)> {
    let name = link_name(vlan);
    vec![
        (format!("/proc/sys/net/ipv4/conf/{name}/arp_ignore"), "1"),
        (format!("/proc/sys/net/ipv4/conf/{name}/arp_announce"), "2"),
        (format!("/proc/sys/net/ipv4/conf/{name}/rp_filter"), "2"),
        (
            format!("/proc/sys/net/ipv4/conf/{name}/accept_redirects"),
            "0",
        ),
        (
            format!("/proc/sys/net/ipv4/conf/{name}/send_redirects"),
            "0",
        ),
    ]
}

/// The IPv6 settings of a leg, in the order they are written. `on` gives it a
/// link-local address and nothing a device on the network can add to it; the
/// switch itself is last, so nothing is configured under looser settings.
pub fn ipv6_sysctls(vlan: u16, on: bool) -> Vec<(String, &'static str)> {
    let at = |key: &str| format!("/proc/sys/net/ipv6/conf/{}/{key}", link_name(vlan));
    if !on {
        return vec![(at("disable_ipv6"), "1")];
    }
    vec![
        (at("accept_ra"), "0"),
        (at("autoconf"), "0"),
        (at("accept_redirects"), "0"),
        (at("forwarding"), "0"),
        // A host set to generate none would leave the leg with no address.
        (at("addr_gen_mode"), "0"),
        (at("disable_ipv6"), "0"),
    ]
}

/// The IPv6 twin of `chain_rules`: replies, neighbor discovery (without which
/// nothing on the link can be addressed), the multicast listener query a
/// snooping switch relies on, echo, and mDNS from link-local. Matter's UDP 5540
/// is only ever opened by Polaris, so it comes back as established.
pub fn chain_rules6() -> Vec<Vec<&'static str>> {
    let icmp = |kind: &'static str| vec!["-p", "ipv6-icmp", "--icmpv6-type", kind, "-j", "ACCEPT"];
    vec![
        vec![
            "-m",
            "conntrack",
            "--ctstate",
            "ESTABLISHED,RELATED",
            "-j",
            "ACCEPT",
        ],
        icmp("128"),
        icmp("130"),
        icmp("133"),
        icmp("134"),
        icmp("135"),
        icmp("136"),
        vec![
            "-s",
            "fe80::/10",
            "-p",
            "udp",
            "--sport",
            "5353",
            "--dport",
            "5353",
            "-j",
            "ACCEPT",
        ],
        vec!["-j", "DROP"],
    ]
}

/// The IPv6 twin of `hook_rules`. A link-local address is never routed, so
/// nothing at all is forwarded to or from a leg.
pub fn hook_rules6(forward: &'static str) -> Hooks {
    vec![
        ("INPUT", vec!["-i", WILDCARD, "-j", CHAIN]),
        (forward, vec!["-i", WILDCARD, "-j", "DROP"]),
        (forward, vec!["-o", WILDCARD, "-j", "DROP"]),
    ]
}

/// The rules of the leg input chain, in order (iptables arguments after `-A CHAIN`).
/// Replies and the answers to Places's own discovery are let in; everything else
/// a device sends to the server is dropped.
pub fn chain_rules(doors: &[Door]) -> Vec<Vec<String>> {
    let mut rules: Vec<Vec<String>> = base_chain_rules()
        .into_iter()
        .map(|rule| rule.into_iter().map(String::from).collect())
        .collect();
    let drop = rules.pop().expect("the chain ends in a drop");
    for door in doors {
        rules.push(
            [
                "-i",
                &link_name(door.vlan),
                "-d",
                &door.address.to_string(),
                "-p",
                "tcp",
                "--dport",
                door.port,
                "-j",
                "ACCEPT",
            ]
            .map(String::from)
            .to_vec(),
        );
    }
    rules.push(drop);
    rules
}

/// The forward chain a leg's new connections pass through before the drop: a
/// connection to a door on the leg's own address, which docker has already
/// rewritten to the edge container, is let through; anything else returns to the
/// drop.
pub fn door_rules(doors: &[Door]) -> Vec<Vec<String>> {
    doors
        .iter()
        .map(|door| {
            [
                "-i",
                &link_name(door.vlan),
                "-p",
                "tcp",
                "-m",
                "conntrack",
                "--ctstate",
                "NEW",
                "--ctorigdst",
                &door.address.to_string(),
                "--ctorigdstport",
                door.port,
                "-j",
                "ACCEPT",
            ]
            .map(String::from)
            .to_vec()
        })
        .collect()
}

fn base_chain_rules() -> Vec<Vec<&'static str>> {
    vec![
        vec![
            "-m",
            "conntrack",
            "--ctstate",
            "ESTABLISHED,RELATED",
            "-j",
            "ACCEPT",
        ],
        vec!["-p", "icmp", "--icmp-type", "echo-request", "-j", "ACCEPT"],
        vec![
            "-p", "udp", "--sport", "5353", "--dport", "5353", "-j", "ACCEPT",
        ],
        vec!["-p", "udp", "--sport", "1900", "-j", "ACCEPT"],
        vec!["-p", "udp", "--sport", "3702", "-j", "ACCEPT"],
        vec!["-j", "DROP"],
    ]
}

fn run(program: &str, args: &[String]) -> Result<String, String> {
    let output = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("{program}: {e}"))?;
    let said = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stderr),
        String::from_utf8_lossy(&output.stdout)
    );
    if output.status.success() {
        Ok(said)
    } else {
        Err(format!("{program} {}: {}", args.join(" "), said.trim()))
    }
}

fn ip(args: &[&str]) -> Result<String, String> {
    run(
        "ip",
        &args.iter().map(|a| a.to_string()).collect::<Vec<_>>(),
    )
}

/// The rules that keep a leg a way out for Polaris and nothing else, in the
/// order they must sit, as `(chain, arguments)`. `forward` is where docker's
/// own rules are overridden. Containers (the camera relay, the dashboard) may
/// open connections to a leg; a device may only answer them; nothing else is
/// forwarded to or from a leg.
pub fn hook_rules(forward: &'static str) -> Hooks {
    vec![
        ("INPUT", vec!["-i", WILDCARD, "-j", CHAIN]),
        (
            forward,
            vec![
                "-i",
                WILDCARD,
                "-m",
                "conntrack",
                "--ctstate",
                "ESTABLISHED,RELATED",
                "-j",
                "ACCEPT",
            ],
        ),
        (forward, vec!["-i", WILDCARD, "-j", DOOR_CHAIN]),
        (forward, vec!["-i", WILDCARD, "-j", "DROP"]),
        (
            forward,
            vec!["-o", WILDCARD, "-i", "docker0", "-j", "RETURN"],
        ),
        (forward, vec!["-o", WILDCARD, "-i", "br-+", "-j", "RETURN"]),
        (forward, vec!["-o", WILDCARD, "-j", "DROP"]),
    ]
}

/// The iptables front end the host's own firewall uses: the legacy one when it
/// holds docker's chain, else the default.
fn iptables_program() -> &'static str {
    let holds =
        |program: &str| run(program, &["-n", "-L", "DOCKER-USER"].map(String::from)).is_ok();
    if holds("iptables-legacy") {
        "iptables-legacy"
    } else {
        "iptables"
    }
}

/// Make the IPv4 firewall policy exist exactly once.
fn ensure_firewall(any_legs: bool, doors: &[Door]) -> Result<(), String> {
    let chains = [(CHAIN, chain_rules(doors)), (DOOR_CHAIN, door_rules(doors))];
    ensure_policy(iptables_program(), &chains, hook_rules, any_legs)
}

/// The same for IPv6, with the front end that matches the IPv4 one.
fn ensure_firewall6(any_legs: bool) -> Result<(), String> {
    let legacy = iptables_program() == "iptables-legacy"
        && run("ip6tables-legacy", &["-n", "-L", "INPUT"].map(String::from)).is_ok();
    let program = if legacy {
        "ip6tables-legacy"
    } else {
        "ip6tables"
    };
    let rules = chain_rules6()
        .into_iter()
        .map(|rule| rule.into_iter().map(String::from).collect())
        .collect();
    ensure_policy(program, &[(CHAIN, rules)], hook_rules6, any_legs)
}

/// The new rules of a chain, each inserted at its own place above the old ones.
/// The chain is never emptied, so a hooked one that ends in a drop keeps
/// dropping while it is rewritten.
fn insert_steps(chain: &str, rules: &[Vec<String>]) -> Vec<Vec<String>> {
    rules
        .iter()
        .enumerate()
        .map(|(at, rule)| {
            let mut step = vec!["-I".to_string(), chain.to_string(), (at + 1).to_string()];
            step.extend(rule.iter().cloned());
            step
        })
        .collect()
}

/// How many rules of an `iptables -S <chain>` listing sit below the `kept` new ones.
fn stale_rules(listing: &str, kept: usize) -> usize {
    listing
        .lines()
        .filter(|line| line.starts_with("-A "))
        .count()
        .saturating_sub(kept)
}

/// Fill the chains and hook them once, wherever docker's own rules sit.
fn ensure_policy(
    program: &str,
    chains: &[(&str, Vec<Vec<String>>)],
    hooks: fn(&'static str) -> Hooks,
    any_legs: bool,
) -> Result<(), String> {
    let tables = |args: &[&str]| {
        let mut all = vec!["-w".to_string(), "5".to_string()];
        all.extend(args.iter().map(|a| a.to_string()));
        run(program, &all)
    };
    for (chain, rules) in chains {
        let _ = tables(&["-N", chain]);
        if any_legs {
            for step in insert_steps(chain, rules) {
                tables(&step.iter().map(String::as_str).collect::<Vec<_>>())?;
            }
            // What is left below the new rules is the previous set.
            let below = (rules.len() + 1).to_string();
            for _ in 0..stale_rules(&tables(&["-S", chain])?, rules.len()) {
                tables(&["-D", chain, &below])?;
            }
        }
    }
    // Docker keeps DOCKER-USER first in FORWARD across restarts; use it when it exists.
    let forward = if tables(&["-n", "-L", "DOCKER-USER"]).is_ok() {
        "DOCKER-USER"
    } else {
        "FORWARD"
    };
    // Inserted last-first at the top, so the first rule ends up first.
    for (hook, rule) in hooks(forward).iter().rev() {
        let mut check = vec!["-C", *hook];
        check.extend(rule.iter().copied());
        let present = tables(&check).is_ok();
        if any_legs && !present {
            let mut insert = vec!["-I", *hook, "1"];
            insert.extend(rule.iter().copied());
            tables(&insert)?;
        } else if !any_legs && present {
            let mut delete = vec!["-D", *hook];
            delete.extend(rule.iter().copied());
            tables(&delete)?;
        }
    }
    if !any_legs {
        for (chain, _) in chains {
            let _ = tables(&["-F", chain]);
            let _ = tables(&["-X", chain]);
        }
    }
    Ok(())
}

/// Whether this kernel has IPv6 at all.
fn kernel_has_ipv6() -> bool {
    Path::new("/proc/sys/net/ipv6").exists()
}

fn write_settings(settings: Vec<(String, &'static str)>) -> Result<(), String> {
    for (path, value) in settings {
        std::fs::write(&path, value).map_err(|e| format!("{path}: {e}"))?;
    }
    Ok(())
}

/// Give a leg its kernel settings. IPv6 that cannot be configured safely is
/// switched off rather than failing the leg; an error means it could be neither.
fn settle(vlan: u16, ipv6: bool) -> Result<(), String> {
    write_settings(sysctls(vlan))?;
    if !kernel_has_ipv6() {
        return Ok(());
    }
    if ipv6 {
        match write_settings(ipv6_sysctls(vlan, true)) {
            Ok(()) => return Ok(()),
            Err(error) => eprintln!("polaris-hostd: IPv6 left off: {error}"),
        }
    }
    write_settings(ipv6_sysctls(vlan, false))
}

/// Whether a link has IPv6 switched on now.
fn ipv6_is_on(name: &str) -> bool {
    std::fs::read_to_string(format!("/proc/sys/net/ipv6/conf/{name}/disable_ipv6"))
        .is_ok_and(|value| value.trim() == "0")
}

/// The interface the host's default route leaves by.
pub fn parent_interface() -> Result<String, String> {
    let route = std::fs::read_to_string("/proc/net/route").map_err(|e| e.to_string())?;
    let parent = parse_default_iface(&route).ok_or("the server has no default route")?;
    if managed_vlan(&parent).is_some() {
        return Err("the default route runs through a leg".into());
    }
    Ok(parent)
}

#[derive(Debug, Serialize)]
pub struct LegState {
    pub vlan: u16,
    pub name: String,
    pub address: String,
    pub prefix: u8,
    /// Whether the leg speaks link-local IPv6, which Matter needs.
    pub ipv6: bool,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub parent: String,
    /// The parent's hardware address, for finding the server's port on the router.
    pub mac: Option<String>,
    pub legs: Vec<LegState>,
}

fn host_nets() -> Result<Vec<HostNet>, String> {
    Ok(parse_ip_addr(&ip(&["-4", "-o", "addr", "show"])?))
}

fn report(parent: String) -> Result<Report, String> {
    let mut legs: Vec<LegState> = host_nets()?
        .iter()
        .filter_map(|net| {
            managed_vlan(&net.iface).map(|vlan| LegState {
                vlan,
                name: net.iface.clone(),
                address: net.address.to_string(),
                prefix: net.prefix,
                ipv6: ipv6_is_on(&net.iface),
            })
        })
        .collect();
    legs.sort_by_key(|leg| leg.vlan);
    let mac = std::fs::read_to_string(format!("/sys/class/net/{parent}/address"))
        .ok()
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty());
    Ok(Report { parent, mac, legs })
}

/// What is held now, without changing anything.
pub fn read() -> Result<Report, String> {
    crate::packages::ensure(crate::packages::Tool::Iproute)?;
    report(parent_interface()?)
}

/// Bring the host to exactly `legs`.
pub fn apply(legs: &[LegSpec]) -> Result<Report, String> {
    let _guard = APPLY.lock().unwrap_or_else(|e| e.into_inner());
    let parent = parent_interface()?;
    use crate::packages::{ensure, Tool};
    ensure(Tool::Iproute)?;
    let all = host_nets()?;
    let host: Vec<HostNet> = all
        .iter()
        .filter(|&net| managed_vlan(&net.iface).is_none())
        .cloned()
        .collect();
    let want = validate(legs, &host)?;
    let present = parse_managed_links(&ip(&["-o", "link", "show"])?);
    // Rules left by an earlier set are removed with the tool that wrote them.
    if !want.is_empty() || !present.is_empty() {
        ensure(Tool::Iptables)?;
    }
    let doors = doors(legs);
    // The policy goes in before any leg has an address to be reached on.
    let mut ipv6 = false;
    let mut failed = Vec::new();
    if !want.is_empty() {
        ensure_firewall(true, &doors)?;
        if kernel_has_ipv6() {
            match ensure_firewall6(true) {
                Ok(()) => ipv6 = true,
                Err(error) => {
                    eprintln!("polaris-hostd: IPv6 left off on the legs: {error}");
                    // At once, in case a later step fails. A leg that keeps
                    // IPv6 with no policy for it is taken down.
                    for (name, _) in &present {
                        let Some(vlan) = managed_vlan(name) else {
                            continue;
                        };
                        if write_settings(ipv6_sysctls(vlan, false)).is_err() {
                            let _ = ip(&["link", "set", name, "down"]);
                        }
                    }
                }
            }
        }
    }
    for args in plan_commands(&parent, &want, &present, &all) {
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        // Settings go in while a new link is still down: brought up first, it
        // would listen to router advertisements until they were written.
        if let ["link", "set", name, "up"] = refs.as_slice() {
            if let Some(vlan) = managed_vlan(name) {
                if let Err(error) = settle(vlan, ipv6) {
                    // Never up with settings it did not take; the others go on.
                    let _ = ip(&["link", "set", name, "down"]);
                    failed.push(error);
                    continue;
                }
            }
        }
        ip(&refs)?;
    }
    if want.is_empty() {
        ensure_firewall(false, &[])?;
        if kernel_has_ipv6() {
            // A host that never allowed the rules has none to remove.
            if let Err(error) = ensure_firewall6(false) {
                eprintln!("polaris-hostd: IPv6 leg rules not removed: {error}");
            }
        }
    }
    if !failed.is_empty() {
        return Err(failed.join("; "));
    }
    report(parent)
}

/// The multicast group and port ONVIF devices listen for probes on.
const PROBE_GROUP: &str = "239.255.255.250:3702";
const MAX_PROBE_MESSAGE: usize = 8 * 1024;
const MAX_ANSWERS: usize = 256;

#[derive(Debug, Deserialize)]
pub struct ProbeRequest {
    pub message: String,
    #[serde(default)]
    pub window_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
pub struct ProbeAnswer {
    pub from: String,
    pub leg: String,
    pub body: String,
}

/// The listening window, clamped: a probe never holds the daemon for long.
pub fn probe_window(requested: Option<u64>) -> std::time::Duration {
    std::time::Duration::from_millis(requested.unwrap_or(3000).clamp(500, 5000))
}

/// Send the caller's WS-Discovery probe out of every leg and collect what
/// answers. The dashboard sits behind docker's bridge, where multicast cannot
/// leave, so cameras on a leg are found from here. Only the legs are probed:
/// the socket is bound to the leg's own address, which makes the kernel send the
/// multicast out of that interface.
pub fn probe(request: &ProbeRequest) -> Result<Vec<ProbeAnswer>, String> {
    if request.message.is_empty() || request.message.len() > MAX_PROBE_MESSAGE {
        return Err("the probe message is empty or too long".into());
    }
    let legs: Vec<HostNet> = host_nets()?
        .into_iter()
        .filter(|net| managed_vlan(&net.iface).is_some())
        .collect();
    let window = probe_window(request.window_ms);
    let handles: Vec<_> = legs
        .into_iter()
        .map(|leg| {
            let message = request.message.clone();
            std::thread::spawn(move || probe_leg(&leg, &message, window))
        })
        .collect();
    let mut out = Vec::new();
    for handle in handles {
        if let Ok(answers) = handle.join() {
            out.extend(answers);
        }
    }
    out.truncate(MAX_ANSWERS);
    Ok(out)
}

fn probe_leg(leg: &HostNet, message: &str, window: std::time::Duration) -> Vec<ProbeAnswer> {
    let mut out = Vec::new();
    let Ok(socket) = std::net::UdpSocket::bind((leg.address, 0)) else {
        return out;
    };
    let _ = socket.set_multicast_ttl_v4(1);
    if socket.send_to(message.as_bytes(), PROBE_GROUP).is_err() {
        return out;
    }
    let deadline = std::time::Instant::now() + window;
    let mut buffer = vec![0u8; 16 * 1024];
    while out.len() < MAX_ANSWERS {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        if left.is_zero() || socket.set_read_timeout(Some(left)).is_err() {
            break;
        }
        match socket.recv_from(&mut buffer) {
            Ok((len, from)) => out.push(ProbeAnswer {
                from: from.ip().to_string(),
                leg: leg.iface.clone(),
                body: String::from_utf8_lossy(&buffer[..len]).into_owned(),
            }),
            Err(_) => break,
        }
    }
    out
}

pub fn save(path: &Path, legs: &[LegSpec]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_vec(legs)?)?;
    std::fs::rename(tmp, path)
}

pub fn load(path: &Path) -> Vec<LegSpec> {
    std::fs::read(path)
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or_default()
}

/// Re-apply the saved legs after a boot: the network may not be up yet, so it
/// retries for a couple of minutes. Nothing saved is nothing done.
pub fn restore(path: &Path) {
    let legs = load(path);
    if legs.is_empty() {
        return;
    }
    for attempt in 0..24 {
        match apply(&legs) {
            Ok(_) => return,
            Err(error) if attempt == 23 => eprintln!("polaris-hostd: legs not restored: {error}"),
            Err(_) => std::thread::sleep(std::time::Duration::from_secs(5)),
        }
    }
}

// --- neighbor entries for devices that sleep through broadcasts ---------------

/// Most entries one call takes.
const MAX_NEIGHBORS: usize = 256;

/// A device's address and the hardware address the router knows it by.
#[derive(Debug, Deserialize)]
pub struct Neighbor {
    pub address: String,
    pub mac: String,
}

#[derive(Debug, Deserialize)]
pub struct NeighborsRequest {
    pub neighbors: Vec<Neighbor>,
}

/// A unicast, non-zero MAC in `aa:bb:cc:dd:ee:ff` form, lowercased.
fn unicast_mac(text: &str) -> Option<String> {
    let parts: Vec<&str> = text.split(':').collect();
    if parts.len() != 6 || parts.iter().any(|p| p.len() != 2) {
        return None;
    }
    let bytes: Vec<u8> = parts
        .iter()
        .map(|p| u8::from_str_radix(p, 16))
        .collect::<Result<_, _>>()
        .ok()?;
    if bytes[0] & 1 != 0 || bytes.iter().all(|b| *b == 0) {
        return None;
    }
    Some(text.to_ascii_lowercase())
}

/// The addresses the kernel already has a good answer for, from `ip neigh show`.
fn settled(table: &str) -> std::collections::HashSet<Ipv4Addr> {
    table
        .lines()
        .filter(|line| line.contains("REACHABLE") || line.contains("PERMANENT"))
        .filter_map(|line| line.split_whitespace().next()?.parse().ok())
        .collect()
}

/// The `ip neigh` commands for the entries that fall inside a leg. Anything
/// outside a leg, the leg's own, network and broadcast addresses, and bad
/// values are dropped: this can never touch the server's own network.
pub fn neighbor_commands(neighbors: &[Neighbor], legs: &[HostNet]) -> Vec<(Ipv4Addr, Vec<String>)> {
    neighbors
        .iter()
        .filter_map(|entry| {
            let address: Ipv4Addr = entry.address.parse().ok()?;
            let mac = unicast_mac(&entry.mac)?;
            let leg = legs.iter().find(|leg| {
                let host_bits = u32::from(address) & !mask(leg.prefix);
                managed_vlan(&leg.iface).is_some()
                    && network_of(address, leg.prefix) == network_of(leg.address, leg.prefix)
                    && address != leg.address
                    && host_bits != 0
                    && host_bits != !mask(leg.prefix)
            })?;
            let command = [
                "neigh",
                "replace",
                &address.to_string(),
                "lladdr",
                &mac,
                "dev",
                &leg.iface,
                "nud",
                "reachable",
            ]
            .map(String::from)
            .to_vec();
            Some((address, command))
        })
        .collect()
}

/// Give the legs the MAC of devices that do not answer a broadcast ARP, so a
/// datagram to them leaves at all. The entry ages like a learned one: the
/// kernel then asks the device directly. An address the kernel already reaches
/// is left alone. Answers how many were set.
pub fn set_neighbors(neighbors: &[Neighbor]) -> Result<usize, String> {
    if neighbors.len() > MAX_NEIGHBORS {
        return Err("too many neighbors".into());
    }
    let _guard = APPLY.lock().unwrap_or_else(|e| e.into_inner());
    let commands = neighbor_commands(neighbors, &host_nets()?);
    if commands.is_empty() {
        return Ok(0);
    }
    let known = settled(&ip(&["-4", "neigh", "show"])?);
    let mut set = 0;
    for (address, command) in commands {
        if known.contains(&address) {
            continue;
        }
        run("ip", &command)?;
        set += 1;
    }
    Ok(set)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leg(vlan: u16, address: &str, prefix: u8) -> LegSpec {
        LegSpec {
            vlan,
            address: address.into(),
            prefix,
            portal: false,
            edge: false,
        }
    }

    fn lan() -> Vec<HostNet> {
        vec![HostNet {
            iface: "br0".into(),
            address: "192.0.2.10".parse().unwrap(),
            prefix: 24,
        }]
    }

    #[test]
    fn accepts_a_separate_subnet() {
        let ok = validate(&[leg(30, "10.99.30.2", 24)], &lan()).unwrap();
        assert_eq!(ok, vec![(30, "10.99.30.2".parse().unwrap(), 24)]);
    }

    #[test]
    fn refuses_what_would_cut_the_server_off() {
        assert!(validate(&[leg(30, "192.0.2.50", 24)], &lan()).is_err());
        assert!(validate(&[leg(30, "192.0.5.5", 16)], &lan()).is_err());
        assert!(validate(
            &[leg(30, "10.99.30.2", 24), leg(31, "10.99.30.9", 24)],
            &lan()
        )
        .is_err());
        assert!(validate(
            &[leg(30, "10.99.30.2", 24), leg(30, "10.99.31.2", 24)],
            &lan()
        )
        .is_err());
    }

    #[test]
    fn refuses_bad_values() {
        assert!(validate(&[leg(1, "10.99.1.2", 24)], &[]).is_err());
        assert!(validate(&[leg(5000, "10.99.1.2", 24)], &[]).is_err());
        assert!(validate(&[leg(5, "10.99.1.0", 24)], &[]).is_err());
        assert!(validate(&[leg(5, "10.99.1.255", 24)], &[]).is_err());
        assert!(validate(&[leg(5, "127.0.0.2", 24)], &[]).is_err());
        assert!(validate(&[leg(5, "10.99.1.2", 8)], &[]).is_err());
        assert!(validate(&[leg(5, "not-an-ip", 24)], &[]).is_err());
        assert!(validate(&[], &[]).unwrap().is_empty());
    }

    #[test]
    fn finds_the_default_interface_with_the_lowest_metric() {
        let route =
            "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT
wlan0\t00000000\t0102000A\t0003\t0\t0\t600\t00000000\t0\t0\t0
br0\t00000000\t0102000A\t0003\t0\t0\t100\t00000000\t0\t0\t0
br0\t0002000A\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0
";
        assert_eq!(parse_default_iface(route).as_deref(), Some("br0"));
        assert_eq!(parse_default_iface("Iface\n"), None);
    }

    #[test]
    fn reads_addresses_and_managed_links() {
        let nets = parse_ip_addr(
            "2: br0    inet 192.0.2.10/24 brd 192.0.2.255 scope global br0\n3: plg30    inet 10.99.30.2/24 scope global plg30\n",
        );
        assert_eq!(nets.len(), 2);
        assert_eq!(nets[1].iface, "plg30");
        let links = parse_managed_links(
            "2: br0: <UP> mtu 1500\n5: plg30@br0: <UP> mtu 1500\n6: plg31@eth9: <UP>\n7: plgx: <UP>\n",
        );
        assert_eq!(
            links,
            vec![
                ("plg30".into(), Some("br0".into())),
                ("plg31".into(), Some("eth9".into()))
            ]
        );
    }

    #[test]
    fn plans_only_what_differs() {
        let want = vec![(30u16, "10.99.30.2".parse().unwrap(), 24u8)];
        let fresh = plan_commands("br0", &want, &[], &[]);
        assert_eq!(
            fresh[0].join(" "),
            "link add link br0 name plg30 type vlan id 30"
        );
        assert_eq!(fresh[1].join(" "), "addr add 10.99.30.2/24 dev plg30");
        assert_eq!(fresh[2].join(" "), "link set plg30 up");
        let held = vec![HostNet {
            iface: "plg30".into(),
            address: "10.99.30.2".parse().unwrap(),
            prefix: 24,
        }];
        let links = vec![("plg30".to_string(), Some("br0".to_string()))];
        let same = plan_commands("br0", &want, &links, &held);
        assert_eq!(same, vec![vec!["link", "set", "plg30", "up"]]);
        let readdressed = vec![HostNet {
            iface: "plg30".into(),
            address: "10.99.30.9".parse().unwrap(),
            prefix: 24,
        }];
        let changed = plan_commands("br0", &want, &links, &readdressed);
        assert_eq!(changed[0].join(" "), "-4 addr flush dev plg30");
        assert_eq!(changed[1].join(" "), "addr add 10.99.30.2/24 dev plg30");
        let moved = plan_commands("br1", &want, &links, &held);
        assert_eq!(moved[0].join(" "), "link del plg30");
        assert_eq!(moved[2].join(" "), "addr add 10.99.30.2/24 dev plg30");
        let gone = plan_commands("br0", &[], &links, &held);
        assert_eq!(gone, vec![vec!["link", "del", "plg30"]]);
    }

    #[test]
    fn never_adds_a_route_or_touches_another_interface() {
        let want = vec![(30u16, "10.99.30.2".parse().unwrap(), 24u8)];
        for args in plan_commands("br0", &want, &[("eth0".into(), None)], &[]) {
            assert_ne!(args[0], "route");
            assert!(!args.contains(&"via".to_string()));
        }
        // eth0 is not a leg: it is never in a delete.
        let dels = plan_commands("br0", &[], &[("eth0".into(), None)], &[]);
        assert!(dels
            .iter()
            .all(|c| c[0] != "link" || c[1] != "del" || c[2].starts_with("plg")));
    }

    #[test]
    fn containers_may_open_to_a_leg_and_devices_only_answer() {
        let rules = hook_rules("DOCKER-USER");
        let at = |needle: &[&str]| {
            rules
                .iter()
                .position(|(_, r)| r.as_slice() == needle)
                .unwrap()
        };
        let replies = at(&[
            "-i",
            "plg+",
            "-m",
            "conntrack",
            "--ctstate",
            "ESTABLISHED,RELATED",
            "-j",
            "ACCEPT",
        ]);
        let from_leg = at(&["-i", "plg+", "-j", "DROP"]);
        let to_leg = at(&["-o", "plg+", "-j", "DROP"]);
        let docker = at(&["-o", "plg+", "-i", "docker0", "-j", "RETURN"]);
        assert!(replies < from_leg && docker < to_leg);
        assert_eq!(rules[0].0, "INPUT");
    }

    #[test]
    fn a_probe_never_listens_for_long() {
        assert_eq!(probe_window(None).as_millis(), 3000);
        assert_eq!(probe_window(Some(1)).as_millis(), 500);
        assert_eq!(probe_window(Some(999_999)).as_millis(), 5000);
    }

    #[test]
    fn a_portal_leg_opens_port_80_on_its_own_address_only() {
        let portal = doors(&[LegSpec {
            portal: true,
            ..leg(20, "10.64.5.2", 24)
        }]);
        let input = chain_rules(&portal);
        assert_eq!(input.last().unwrap(), &vec!["-j", "DROP"]);
        let door = &input[input.len() - 2];
        assert_eq!(
            door.join(" "),
            "-i plg20 -d 10.64.5.2 -p tcp --dport 80 -j ACCEPT"
        );
        let forward = door_rules(&portal);
        assert_eq!(forward.len(), 1);
        assert_eq!(
            forward[0].join(" "),
            "-i plg20 -p tcp -m conntrack --ctstate NEW --ctorigdst 10.64.5.2 --ctorigdstport 80 -j ACCEPT"
        );
        // The forward door sits before the drop of everything else from a leg.
        let rules = hook_rules("DOCKER-USER");
        let at = |needle: &[&str]| {
            rules
                .iter()
                .position(|(_, r)| r.as_slice() == needle)
                .unwrap()
        };
        assert!(at(&["-i", "plg+", "-j", "POLARIS-PORTAL"]) < at(&["-i", "plg+", "-j", "DROP"]));
    }

    #[test]
    fn a_dashboard_that_predates_portals_opens_no_door() {
        let spec: LegSpec =
            serde_json::from_str(r#"{"vlan":20,"address":"10.64.5.2","prefix":24}"#).unwrap();
        assert!(!spec.portal && !spec.edge);
        assert!(doors(&[spec]).is_empty());
    }

    #[test]
    fn an_edge_leg_opens_port_443_on_its_own_address_only() {
        let edge = doors(&[
            LegSpec {
                edge: true,
                ..leg(30, "10.64.6.2", 24)
            },
            leg(31, "10.64.7.2", 24),
        ]);
        let input = chain_rules(&edge);
        assert_eq!(input.len(), chain_rules(&[]).len() + 1);
        assert_eq!(input.last().unwrap(), &vec!["-j", "DROP"]);
        assert_eq!(
            input[input.len() - 2].join(" "),
            "-i plg30 -d 10.64.6.2 -p tcp --dport 443 -j ACCEPT"
        );
        let forward: Vec<String> = door_rules(&edge).iter().map(|r| r.join(" ")).collect();
        assert_eq!(
            forward,
            vec!["-i plg30 -p tcp -m conntrack --ctstate NEW --ctorigdst 10.64.6.2 --ctorigdstport 443 -j ACCEPT"]
        );
        // IPv6 opens nothing for it.
        assert!(chain_rules6().iter().all(|r| !r.contains(&"443")));
    }

    #[test]
    fn a_saved_set_keeps_its_doors() {
        let spec = LegSpec {
            edge: true,
            ..leg(30, "10.64.6.2", 24)
        };
        let back: LegSpec = serde_json::from_str(&serde_json::to_string(&spec).unwrap()).unwrap();
        assert_eq!(back, spec);
    }

    #[test]
    fn leg_policy_drops_by_default() {
        assert_eq!(chain_rules(&[]).last().unwrap(), &vec!["-j", "DROP"]);
        assert!(door_rules(&[]).is_empty());
        assert!(sysctls(30)
            .iter()
            .any(|(p, v)| p.ends_with("plg30/arp_ignore") && *v == "1"));
    }

    #[test]
    fn rewriting_a_chain_never_leaves_it_without_its_drop() {
        let rules: Vec<Vec<String>> = chain_rules6()
            .into_iter()
            .map(|rule| rule.into_iter().map(String::from).collect())
            .collect();
        let mut chain = vec!["old accept".to_string(), "-j DROP".to_string()];
        for step in insert_steps("X", &rules) {
            let at: usize = step[2].parse().unwrap();
            chain.insert(at - 1, step[3..].join(" "));
            assert!(chain.iter().any(|rule| rule == "-j DROP"));
        }
        chain.truncate(rules.len());
        assert_eq!(chain.last().unwrap(), "-j DROP");
        assert_eq!(chain.len(), rules.len());
    }

    #[test]
    fn only_the_rules_below_the_new_ones_are_stale() {
        let listing = "-N X\n-A X -j ACCEPT\n-A X -j DROP\n-A X -j DROP\n";
        assert_eq!(stale_rules(listing, 2), 1);
        assert_eq!(stale_rules(listing, 0), 3);
        assert_eq!(stale_rules("-N X\n", 2), 0);
    }

    #[test]
    fn a_leg_takes_link_local_ipv6_and_nothing_a_network_can_add() {
        let on = ipv6_sysctls(30, true);
        let values: Vec<(&str, &str)> = on
            .iter()
            .map(|(path, value)| {
                let key = path.strip_prefix("/proc/sys/net/ipv6/conf/plg30/").unwrap();
                (key, *value)
            })
            .collect();
        assert_eq!(
            values,
            vec![
                ("accept_ra", "0"),
                ("autoconf", "0"),
                ("accept_redirects", "0"),
                ("forwarding", "0"),
                ("addr_gen_mode", "0"),
                ("disable_ipv6", "0"),
            ]
        );
        assert_eq!(
            ipv6_sysctls(30, false),
            vec![(
                "/proc/sys/net/ipv6/conf/plg30/disable_ipv6".to_string(),
                "1"
            )]
        );
    }

    #[test]
    fn the_ipv6_policy_lets_in_replies_discovery_and_nothing_else() {
        let rules: Vec<String> = chain_rules6().iter().map(|r| r.join(" ")).collect();
        let icmp = |kind| format!("-p ipv6-icmp --icmpv6-type {kind} -j ACCEPT");
        let mut expected = vec!["-m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT".to_string()];
        expected.extend([128, 130, 133, 134, 135, 136].map(icmp));
        expected.push("-s fe80::/10 -p udp --sport 5353 --dport 5353 -j ACCEPT".into());
        expected.push("-j DROP".into());
        assert_eq!(rules, expected);
        let hooks: Vec<String> = hook_rules6("FORWARD")
            .iter()
            .map(|(chain, rule)| format!("{chain} {}", rule.join(" ")))
            .collect();
        assert_eq!(
            hooks,
            vec![
                "INPUT -i plg+ -j POLARIS-LEGS",
                "FORWARD -i plg+ -j DROP",
                "FORWARD -o plg+ -j DROP",
            ]
        );
    }

    #[test]
    fn neighbor_entries_stay_inside_a_leg() {
        let net = |iface: &str, address: Ipv4Addr| HostNet {
            iface: iface.into(),
            address,
            prefix: 24,
        };
        let legs = [
            net("plg10", Ipv4Addr::new(10, 77, 0, 2)),
            net("eth0", Ipv4Addr::new(192, 168, 1, 10)),
        ];
        let entry = |address: &str, mac: &str| Neighbor {
            address: address.into(),
            mac: mac.into(),
        };
        let commands = neighbor_commands(
            &[
                entry("10.77.0.112", "C0:39:37:AA:BB:CC"),
                entry("192.168.1.1", "c0:39:37:aa:bb:cc"),
                entry("10.77.0.2", "c0:39:37:aa:bb:cc"),
                entry("10.77.0.255", "c0:39:37:aa:bb:cc"),
                entry("10.77.0.9", "ff:ff:ff:ff:ff:ff"),
                entry("10.77.0.9", "00:00:00:00:00:00"),
                entry("10.77.0.9", "-h"),
            ],
            &legs,
        );
        assert_eq!(commands.len(), 1);
        assert_eq!(
            commands[0].1.join(" "),
            "neigh replace 10.77.0.112 lladdr c0:39:37:aa:bb:cc dev plg10 nud reachable"
        );
        let table = "10.77.0.112 dev plg10 lladdr aa REACHABLE\n10.77.0.3 dev plg10 FAILED";
        assert_eq!(settled(table).len(), 1);
    }
}
