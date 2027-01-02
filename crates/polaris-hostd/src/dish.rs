//! Asking the Starlink dish from the host's own network.
//!
//! The dashboard is attached to every private network, so one that covers the
//! dish's fixed address (BUG-0502) takes that address away from it: no route of
//! the host's can help a container that has the range on a link of its own. The
//! daemon is on the host's network, so it asks over gRPC-Web and hands the reply
//! back. Where a bridge covers the address on the host too, a `/32` through the
//! default route goes in first - more specific than the bridge, and it touches
//! no network or container.
//!
//! Only the two reads are offered: the same API reboots and stows the dish.

use crate::subnets::{self, Route};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const DISH: Ipv4Addr = Ipv4Addr::new(192, 168, 100, 1);
const PORT: u16 = 9201;
const TIMEOUT: Duration = Duration::from_secs(4);
const MAX_BYTES: usize = 4 * 1024 * 1024;

/// The gRPC frame of one read: an empty message in the request's field.
pub fn request_frame(name: &str) -> Option<[u8; 8]> {
    // Field 1004 (status) and 1007 (history), length-delimited and empty.
    let tag = match name {
        "status" => 0xE2,
        "history" => 0xFA,
        _ => return None,
    };
    Some([0, 0, 0, 0, 3, tag, 0x3E, 0])
}

/// Whether a network's bridge covers the dish's address.
pub fn shadowed(routes: &[Route]) -> bool {
    routes
        .iter()
        .any(|route| route.is_engine_bridge() && route.net.contains(DISH))
}

/// The `ip` arguments that send the dish's address out by the default route.
pub fn bypass(routes: &[Route]) -> Option<Vec<String>> {
    let way = routes
        .iter()
        .filter(|route| route.is_default() && !route.is_engine_bridge())
        .min_by_key(|route| route.metric)?;
    let mut args: Vec<String> = ["route", "replace", "192.168.100.1/32"]
        .map(String::from)
        .into();
    if !way.gateway.is_unspecified() {
        args.extend(["via".to_string(), way.gateway.to_string()]);
    }
    args.extend(["dev".to_string(), way.interface.clone()]);
    Some(args)
}

/// What the dish answered.
pub struct Reply {
    pub body: Vec<u8>,
    pub grpc_status: Option<u32>,
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|part| part == needle)
}

fn dechunk(mut rest: &[u8]) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    loop {
        let end = find(rest, b"\r\n")?;
        let size = std::str::from_utf8(&rest[..end]).ok()?;
        let size = usize::from_str_radix(size.split(';').next()?.trim(), 16).ok()?;
        if size == 0 {
            return Some(body);
        }
        let from = end + 2;
        let to = from.checked_add(size)?;
        body.extend_from_slice(rest.get(from..to)?);
        rest = rest.get(to + 2..)?;
    }
}

/// An HTTP/1.1 reply once all of it is in; None while more is to come. `closed`
/// says the other side is done, which ends a reply with no length of its own.
pub fn parse_reply(raw: &[u8], closed: bool) -> Option<Result<Reply, String>> {
    let head_end = find(raw, b"\r\n\r\n")?;
    let head = String::from_utf8_lossy(&raw[..head_end]).to_ascii_lowercase();
    let rest = &raw[head_end + 4..];
    if head.lines().next()?.split_whitespace().nth(1) != Some("200") {
        return Some(Err("the dish refused the request".into()));
    }
    let header = |name: &str| {
        head.lines().find_map(|line| {
            let (key, value) = line.split_once(':')?;
            (key == name).then(|| value.trim().to_string())
        })
    };
    let body = if header("transfer-encoding").is_some_and(|value| value.contains("chunked")) {
        dechunk(rest)?
    } else if let Some(length) = header("content-length").and_then(|value| value.parse().ok()) {
        rest.get(..length)?.to_vec()
    } else if closed {
        rest.to_vec()
    } else {
        return None;
    };
    Some(Ok(Reply {
        body,
        grpc_status: header("grpc-status").and_then(|value| value.parse().ok()),
    }))
}

fn exchange(frame: &[u8]) -> Result<Reply, String> {
    let address = SocketAddr::from((DISH, PORT));
    let fail = |error: std::io::Error| error.to_string();
    let mut stream = TcpStream::connect_timeout(&address, TIMEOUT).map_err(fail)?;
    stream.set_read_timeout(Some(TIMEOUT)).map_err(fail)?;
    stream.set_write_timeout(Some(TIMEOUT)).map_err(fail)?;
    let head = format!(
        "POST /SpaceX.API.Device.Device/Handle HTTP/1.1\r\nHost: {address}\r\n\
         Content-Type: application/grpc-web+proto\r\nX-Grpc-Web: 1\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n",
        frame.len()
    );
    stream.write_all(head.as_bytes()).map_err(fail)?;
    stream.write_all(frame).map_err(fail)?;
    let started = Instant::now();
    let mut raw = Vec::new();
    let mut part = [0u8; 16 * 1024];
    loop {
        let read = stream.read(&mut part).map_err(fail)?;
        raw.extend_from_slice(&part[..read]);
        if let Some(reply) = parse_reply(&raw, read == 0) {
            return reply;
        }
        if read == 0 || raw.len() > MAX_BYTES || started.elapsed() > TIMEOUT * 3 {
            return Err("the dish's reply was cut short".into());
        }
    }
}

/// Ask the dish, going around a bridge that covers it. Answers whether one does,
/// beside the reply.
pub fn ask(frame: &[u8]) -> (bool, Result<Reply, String>) {
    let routes = subnets::host_routes();
    let covered = shadowed(&routes);
    if covered {
        if let Some(args) = bypass(&routes) {
            match Command::new("ip").args(&args).stdin(Stdio::null()).output() {
                Ok(output) if output.status.success() => {}
                _ => eprintln!("polaris-hostd: could not route around the bridge to the dish"),
            }
        }
    }
    (covered, exchange(frame))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn routes(interface: &str) -> Vec<Route> {
        subnets::parse_routes(&format!(
            "header\neth0 00000000 0158A8C0 0003 0 0 100 00000000\n{interface} 0060A8C0 00000000 0001 0 0 0 00F0FFFF\n"
        ))
    }

    #[test]
    fn only_the_two_reads_can_be_asked() {
        assert_eq!(
            request_frame("status"),
            Some([0, 0, 0, 0, 3, 0xE2, 0x3E, 0])
        );
        assert_eq!(
            request_frame("history"),
            Some([0, 0, 0, 0, 3, 0xFA, 0x3E, 0])
        );
        assert_eq!(request_frame("reboot"), None);
    }

    #[test]
    fn a_covering_bridge_is_told_and_gone_around_by_the_default_route() {
        let covered = routes("br-0123456789ab");
        assert!(shadowed(&covered));
        assert!(!shadowed(&routes("eth1")));
        assert_eq!(
            bypass(&covered).unwrap().join(" "),
            "route replace 192.168.100.1/32 via 192.168.88.1 dev eth0"
        );
    }

    #[test]
    fn a_reply_is_read_by_length_by_chunks_or_to_the_close() {
        let sized = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nab";
        assert_eq!(parse_reply(sized, false).unwrap().unwrap().body, b"ab");
        assert!(parse_reply(&sized[..sized.len() - 1], false).is_none());
        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\ngrpc-status: 0\r\n\r\n2\r\nab\r\n0\r\n\r\n";
        let reply = parse_reply(chunked, false).unwrap().unwrap();
        assert_eq!(
            (reply.body.as_slice(), reply.grpc_status),
            (&b"ab"[..], Some(0))
        );
        let open = b"HTTP/1.1 200 OK\r\n\r\nab";
        assert!(parse_reply(open, false).is_none());
        assert_eq!(parse_reply(open, true).unwrap().unwrap().body, b"ab");
    }
}
