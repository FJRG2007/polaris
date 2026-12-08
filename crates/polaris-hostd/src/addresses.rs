//! The addresses this host holds on its own interfaces, for the dashboard's
//! "where is this server" question.
//!
//! The dashboard runs on a docker bridge, so every address it can see is the
//! bridge's. This daemon is on the host's network, so `/proc/net` here is the
//! host's: an address the internet sees us as that is also one of these is a
//! machine that holds its public address itself (a VPS or dedicated server),
//! never one behind a home router. Read-only and takes no input.

use std::fs;
use std::net::{Ipv4Addr, Ipv6Addr};

/// Every non-loopback address on the host's interfaces, IPv4 first, deduplicated.
/// None when neither table could be read at all.
pub fn read() -> Option<Vec<String>> {
    let v4 = fs::read_to_string("/proc/net/fib_trie").ok();
    let v6 = fs::read_to_string("/proc/net/if_inet6").ok();
    if v4.is_none() && v6.is_none() {
        return None;
    }
    let mut out = v4.as_deref().map(parse_fib_trie).unwrap_or_default();
    for address in v6.as_deref().map(parse_if_inet6).unwrap_or_default() {
        if !out.contains(&address) {
            out.push(address);
        }
    }
    Some(out)
}

/// The host's own IPv4 addresses from `/proc/net/fib_trie`: a `|-- a.b.c.d` leaf
/// followed by a `/32 host LOCAL` line is an address assigned to an interface.
/// Every other leaf (networks, broadcasts) is a route, not an address.
pub fn parse_fib_trie(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut leaf: Option<Ipv4Addr> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("|-- ") {
            leaf = rest.trim().parse().ok();
        } else if trimmed.starts_with("/32 host LOCAL") {
            if let Some(address) = leaf.take() {
                let text = address.to_string();
                if !address.is_loopback() && !out.contains(&text) {
                    out.push(text);
                }
            }
        } else if !trimmed.starts_with('/') {
            leaf = None;
        }
    }
    out
}

/// The host's own IPv6 addresses from `/proc/net/if_inet6`, one per line as
/// 32 hex digits followed by the interface index, prefix, scope, flags and name.
pub fn parse_if_inet6(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in text.lines() {
        let Some(hex) = line.split_whitespace().next() else {
            continue;
        };
        if hex.len() != 32 {
            continue;
        }
        let Ok(bits) = u128::from_str_radix(hex, 16) else {
            continue;
        };
        let address = Ipv6Addr::from(bits);
        let text = address.to_string();
        if !address.is_loopback() && !out.contains(&text) {
            out.push(text);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIB_TRIE: &str = "Main:
  +-- 0.0.0.0/0 3 0 5
     |-- 0.0.0.0
        /0 universe UNICAST
     +-- 127.0.0.0/8 2 0 2
        +-- 127.0.0.0/31 1 0 0
           |-- 127.0.0.0
              /8 host LOCAL
           |-- 127.0.0.1
              /32 host LOCAL
        |-- 127.255.255.255
           /32 link BROADCAST
     +-- 203.0.113.0/24 2 0 2
        |-- 203.0.113.0
           /24 link UNICAST
        |-- 203.0.113.7
           /32 host LOCAL
        |-- 203.0.113.255
           /32 link BROADCAST
     +-- 172.17.0.0/16 2 0 2
        |-- 172.17.0.1
           /32 host LOCAL
Local:
  +-- 0.0.0.0/0 3 0 5
     |-- 203.0.113.7
        /32 host LOCAL
";

    #[test]
    fn fib_trie_lists_assigned_addresses_once_without_loopback_or_routes() {
        assert_eq!(parse_fib_trie(FIB_TRIE), vec!["203.0.113.7", "172.17.0.1"]);
    }

    #[test]
    fn fib_trie_of_nothing_is_empty() {
        assert!(parse_fib_trie("").is_empty());
    }

    #[test]
    fn if_inet6_lists_addresses_without_loopback() {
        let text = "00000000000000000000000000000001 01 80 10 80       lo
20010db8000000000000000000000001 02 40 00 00     eth0
fe800000000000000000000000000001 02 40 20 80     eth0
garbage
";
        assert_eq!(parse_if_inet6(text), vec!["2001:db8::1", "fe80::1"]);
    }
}
