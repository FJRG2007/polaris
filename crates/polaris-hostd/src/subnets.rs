//! Which addresses a private network may take, and which routes of this host
//! they must stay clear of. Pure, apart from reading `/proc/net/route`.
//!
//! Left to itself the container engine carves networks out of its default pools,
//! which include 192.168.0.0/16: a `/20` there covers 192.168.100.1, the fixed
//! address of a Starlink dish, and the host then routes that address into an
//! empty bridge. So every private network is given an explicit subnet from
//! Polaris's own range instead (BUG-0502).

use std::net::Ipv4Addr;

/// Polaris's range: 10.208.0.0/12, cut into `/24`s. Clear of the engine's default
/// pools (172.17-31, 192.168), of swarm's overlay pool which fills 10.0.0.0/8
/// from the bottom, and of the Kubernetes and k3s defaults (10.42, 10.43, 10.96).
const POOL_BASE: u32 = 0x0AD0_0000;
pub const SLOTS: u32 = 4096;

/// An IPv4 network.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Net {
    base: u32,
    bits: u8,
}

fn mask(bits: u8) -> u32 {
    if bits == 0 {
        0
    } else {
        u32::MAX << (32 - u32::from(bits.min(32)))
    }
}

impl Net {
    pub fn new(address: Ipv4Addr, bits: u8) -> Self {
        let bits = bits.min(32);
        Net {
            base: u32::from(address) & mask(bits),
            bits,
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        let (address, bits) = text.trim().split_once('/')?;
        let bits: u8 = bits.parse().ok().filter(|bits| *bits <= 32)?;
        Some(Net::new(address.parse().ok()?, bits))
    }

    pub fn overlaps(&self, other: &Net) -> bool {
        let shared = mask(self.bits.min(other.bits));
        self.base & shared == other.base & shared
    }

    pub fn contains(&self, address: Ipv4Addr) -> bool {
        u32::from(address) & mask(self.bits) == self.base
    }
}

impl std::fmt::Display for Net {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}/{}", Ipv4Addr::from(self.base), self.bits)
    }
}

/// Home and office LANs, the dish's 192.168.100.0/24 among them.
pub fn home_ranges() -> Net {
    Net::new(Ipv4Addr::new(192, 168, 0, 0), 16)
}

/// A route of the host's main table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Route {
    pub interface: String,
    pub net: Net,
    pub gateway: Ipv4Addr,
    pub metric: u32,
}

impl Route {
    pub fn is_default(&self) -> bool {
        self.net.bits == 0
    }

    /// Whether the route is the container engine's own: a network's bridge.
    pub fn is_engine_bridge(&self) -> bool {
        let name = self.interface.as_str();
        name == "docker0"
            || name == "docker_gwbridge"
            || name
                .strip_prefix("br-")
                .is_some_and(|id| id.len() == 12 && id.bytes().all(|b| b.is_ascii_hexdigit()))
    }
}

/// `/proc/net/route`: addresses are hex words in the kernel's byte order.
pub fn parse_routes(text: &str) -> Vec<Route> {
    let word = |hex: &str| {
        u32::from_str_radix(hex, 16)
            .ok()
            .map(|value| Ipv4Addr::from(value.to_le_bytes()))
    };
    text.lines()
        .skip(1)
        .filter_map(|line| {
            let columns: Vec<&str> = line.split_whitespace().collect();
            let bits = u32::from(word(columns.get(7)?)?).count_ones() as u8;
            Some(Route {
                interface: (*columns.first()?).to_string(),
                net: Net::new(word(columns.get(1)?)?, bits),
                gateway: word(columns.get(2)?)?,
                metric: columns.get(6)?.parse().ok()?,
            })
        })
        .collect()
}

pub fn host_routes() -> Vec<Route> {
    std::fs::read_to_string("/proc/net/route")
        .map(|text| parse_routes(&text))
        .unwrap_or_default()
}

/// The LANs and routes the host has that are not the engine's.
pub fn lan_nets(routes: &[Route]) -> Vec<Net> {
    routes
        .iter()
        .filter(|route| !route.is_default() && !route.is_engine_bridge())
        .map(|route| route.net)
        .collect()
}

/// Whether an existing network sits on addresses that belong to somebody else.
pub fn reserved_overlap(subnets: &[Net], lans: &[Net]) -> bool {
    subnets.iter().any(|subnet| {
        subnet.overlaps(&home_ranges()) || lans.iter().any(|lan| subnet.overlaps(lan))
    })
}

/// The `/24` a network of this name gets: the first free one from where the
/// name's hash points, so a network asks for the same range every time.
pub fn allocate(hash: u32, taken: &[Net]) -> Option<Net> {
    (0..SLOTS)
        .map(|step| Net {
            base: POOL_BASE + ((hash.wrapping_add(step) % SLOTS) << 8),
            bits: 24,
        })
        .find(|slot| !slot.overlaps(&home_ranges()) && !taken.iter().any(|net| slot.overlaps(net)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROUTES: &str = "Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT
eth0 00000000 0158A8C0 0003 0 0 100 00000000 0 0 0
eth0 0058A8C0 00000000 0001 0 0 100 00FFFFFF 0 0 0
br-0123456789ab 0060A8C0 00000000 0001 0 0 0 00F0FFFF 0 0 0
";

    fn net(text: &str) -> Net {
        Net::parse(text).unwrap()
    }

    #[test]
    fn the_host_routes_are_read_and_bridges_told_apart() {
        let routes = parse_routes(ROUTES);
        assert_eq!(routes[0].gateway, Ipv4Addr::new(192, 168, 88, 1));
        assert!(routes[0].is_default());
        assert_eq!(lan_nets(&routes), vec![net("192.168.88.0/24")]);
        assert_eq!(routes[2].net, net("192.168.96.0/20"));
        assert!(routes[2].is_engine_bridge());
        assert!(routes[2].net.contains(Ipv4Addr::new(192, 168, 100, 1)));
    }

    #[test]
    fn no_slot_of_the_pool_ever_covers_the_dish_or_a_home_range() {
        let dish = net("192.168.100.0/24");
        for hash in 0..SLOTS {
            let slot = allocate(hash, &[]).unwrap();
            assert!(!slot.overlaps(&dish), "{slot}");
            assert!(!slot.overlaps(&home_ranges()), "{slot}");
        }
    }

    #[test]
    fn a_lan_or_a_network_inside_the_pool_is_never_handed_out_again() {
        let taken = vec![net("10.208.0.0/16"), net("10.209.0.0/24")];
        for hash in 0..SLOTS {
            let slot = allocate(hash, &taken).unwrap();
            assert!(taken.iter().all(|one| !slot.overlaps(one)), "{slot}");
        }
        assert_eq!(allocate(7, &[net("10.0.0.0/8")]), None);
    }

    #[test]
    fn a_network_on_home_addresses_or_on_a_lan_is_reserved_overlap() {
        let lans = vec![net("172.20.0.0/16")];
        assert!(reserved_overlap(&[net("192.168.96.0/20")], &[]));
        assert!(reserved_overlap(&[net("172.20.1.0/24")], &lans));
        assert!(!reserved_overlap(&[net("10.208.1.0/24")], &lans));
    }
}
