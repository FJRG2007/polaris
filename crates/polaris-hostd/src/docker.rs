//! Allowlisted Docker Engine API proxy.
//!
//! The web container is deliberately never given the Docker socket: it is
//! root-equivalent on the host. Instead the container asks this daemon to
//! perform a small, fixed set of read and lifecycle operations, and the daemon
//! forwards only those to the socket. Even a fully compromised web container can
//! therefore reach nothing beyond listing/inspecting containers, starting,
//! stopping, restarting and removing them - never `create`, `exec`, image
//! pulls, or arbitrary bind-mounted runs.
//!
//! The request the container sends is a JSON envelope `{ method, path }` rather
//! than the docker path in the URL, so the query string survives hostd's parser
//! and every value is validated here before it is spliced into an HTTP request
//! line bound for the socket.

use std::io;
use std::path::Path;
use std::time::Duration;

/// Upper bound on a forwarded Docker response we buffer. The allowlisted
/// endpoints (ping, info, a container list, one stats sample) are small; this
/// only refuses a pathological or hostile response from exhausting memory.
#[cfg_attr(not(unix), allow(dead_code))]
const MAX_DOCKER_RESPONSE: u64 = 32 * 1024 * 1024;

/// Read/write timeout for the socket round-trip, so a stuck daemon cannot pin a
/// request thread forever.
#[cfg_attr(not(unix), allow(dead_code))]
const DOCKER_TIMEOUT: Duration = Duration::from_secs(30);

/// The result of a validated allowlist match: the concrete Docker API path to
/// forward (already checked to be smuggling-safe). Fields are read only by the
/// unix `forward`, hence unused on the non-unix dev shim.
#[cfg_attr(not(unix), allow(dead_code))]
pub struct AllowedRequest<'a> {
    pub method: &'a str,
    pub path: &'a str,
}

/// Validate a proxy request against the allowlist. Returns `Ok` only for the
/// exact (method, path-shape) pairs the Containers app needs; everything else
/// is refused. Rejects any non-printable or whitespace byte first, which alone
/// defeats CRLF request-smuggling into the socket, then matches the route shape
/// and validates any `{id}` segment against the Docker id/name charset.
pub fn validate<'a>(method: &'a str, path: &'a str) -> Result<AllowedRequest<'a>, &'static str> {
    // Only printable ASCII, no spaces: blocks CR/LF (header injection) and any
    // control byte before the value ever reaches the request line.
    if path.is_empty() || !path.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
        return Err("path must be printable ASCII with no spaces");
    }
    if !path.starts_with('/') {
        return Err("path must be absolute");
    }

    // Split the route from its query string; the route decides the allowlist,
    // the query is only length- and charset-bounded (already printable above).
    let route = path.split('?').next().unwrap_or("");
    let segments: Vec<&str> = route[1..].split('/').collect();

    let allowed = match (method, segments.as_slice()) {
        ("GET", ["_ping"]) => true,
        ("GET", ["info"]) => true,
        ("GET", ["version"]) => true,
        ("GET", ["containers", "json"]) => true,
        ("GET", ["containers", id, "json"]) => valid_container_id(id),
        ("GET", ["containers", id, "stats"]) => valid_container_id(id),
        ("POST", ["containers", id, "start"]) => valid_container_id(id),
        ("POST", ["containers", id, "stop"]) => valid_container_id(id),
        ("POST", ["containers", id, "restart"]) => valid_container_id(id),
        // Removal is destructive but stays within the same boundary as stopping:
        // it acts on one already-existing container and creates nothing. The
        // caller decides `force`/`v` in the query string, which is bounded above.
        ("DELETE", ["containers", id]) => valid_container_id(id),
        // How much room the machine has and where it went. Read-only, and the
        // reason the two below are here: a deploy that fills the disk reports it
        // as a failed rename inside the image store, which reads like a corrupt
        // image, and an operator with no terminal cannot reach the real answer.
        ("GET", ["system", "df"]) => true,
        // Reclaiming, and only the two kinds that hold nothing anybody wrote.
        // Build cache is regenerable by definition and dangling images are the
        // layers no tag points at any more; both come back on the next build or
        // pull, at the cost of time. Neither touches a volume.
        ("POST", ["build", "prune"]) => true,
        ("POST", ["images", "prune"]) => true,
        // What volumes exist and what is holding them. Read-only, and the thing
        // that makes the removal below reviewable rather than a leap of faith.
        ("GET", ["volumes"]) => true,
        // One volume, named in full by whoever is looking at it.
        //
        // The line this does not cross is `/volumes/prune`, still absent below:
        // a prune decides for itself what counts as unused, at the moment it
        // runs, and takes everything it decided in one go - which is how an
        // operator ends up having deleted the data of an app that merely
        // happened to be stopped. Naming one volume cannot do that by accident,
        // it can be audited, and the daemon still refuses while a container
        // holds it.
        //
        // No query string: `?force=` is the only thing that could be passed
        // here, and forcing is exactly the judgment this route refuses to make.
        ("DELETE", ["volumes", name]) => valid_volume_name(name) && !path.contains('?'),
        // Which networks exist. Read-only, so a network a removed application
        // left behind can be named on screen rather than found by hand.
        ("GET", ["networks"]) => true,
        // One private network, named in full. Only Polaris's own prefix, so no
        // network an operator made is reachable, and no query string. The daemon
        // refuses while a container is still on it, which is the backstop.
        ("DELETE", ["networks", name]) => {
            crate::networks::is_private_network(name) && !path.contains('?')
        }
        // What one image says of itself: what a container was given is told from
        // what its image already had by comparing the two. Read-only, and only by
        // content id, so there is no name to walk anywhere with.
        ("GET", ["images", id, "json"]) => valid_image_id(id) && !path.contains('?'),
        // One kept release image, once it has fallen out of the window a service
        // can be rolled back through. Only under the release repository Polaris
        // pins its own releases into, so nothing an operator pulled or built by
        // hand can be reached by this route. No query string: `force` would take
        // an image out from under a container that still runs it.
        ("DELETE", ["images", "polaris-release", reference]) => {
            valid_release_reference(reference) && !path.contains('?')
        }
        // One of Polaris's own published images, by `name:tag`, once an update has
        // replaced it. Only the owner namespace Polaris publishes under, a
        // `polaris-` name and a plain tag; no query string, so nothing is forced
        // out from under a container. The dashboard only asks for releases it
        // has already worked out are neither running nor the rollback target.
        ("DELETE", ["images", "ghcr.io", "fjrg2007", reference]) => {
            valid_own_image_reference(reference) && !path.contains('?')
        }
        _ => false,
    };
    if !allowed {
        return Err("operation not permitted by the docker proxy allowlist");
    }
    if path.len() > 512 {
        return Err("path too long");
    }
    Ok(AllowedRequest { method, path })
}

/// Docker container ids and names: start alphanumeric, then `[A-Za-z0-9_.-]`.
/// This is stricter than Docker itself but covers every real id/name and keeps
/// a path segment free of separators or traversal.
fn valid_container_id(id: &str) -> bool {
    let mut chars = id.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    id.len() <= 128 && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
}

/// An image's content id: `sha256:` and 64 lowercase hex digits.
fn valid_image_id(id: &str) -> bool {
    id.strip_prefix("sha256:").is_some_and(|digest| {
        digest.len() == 64
            && digest
                .chars()
                .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
    })
}

/// A Docker volume name, by the daemon's own rule: alphanumeric first, then
/// alphanumerics and `_.-`. Deliberately stricter than the id check above in one
/// way - no path separators and no dots on their own - so a name can never walk
/// out of the `/volumes/` route it is a segment of.
fn valid_volume_name(name: &str) -> bool {
    let mut chars = name.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    name.len() <= 255
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
}

/// One of Polaris's own images as `polaris-<name>:<tag>`: a lower-case name with
/// the `polaris-` prefix and a tag in Docker's own charset, starting alphanumeric.
pub(crate) fn valid_own_image_reference(reference: &str) -> bool {
    let Some((name, tag)) = reference.split_once(':') else {
        return false;
    };
    let Some(rest) = name.strip_prefix("polaris-") else {
        return false;
    };
    let mut tag_chars = tag.chars();
    match tag_chars.next() {
        Some(c) if c.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    !rest.is_empty()
        && name.len() <= 100
        && rest
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && tag.len() <= 128
        && tag_chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
}

/// A kept release image's `<name>:<tag>` under the release repository: a lower-case
/// service name and the twelve hex characters derived from the deployment. The same
/// shape the dashboard produces (`isReleaseImage`), and nothing looser.
pub(crate) fn valid_release_reference(reference: &str) -> bool {
    let Some((name, tag)) = reference.split_once(':') else {
        return false;
    };
    let mut chars = name.chars();
    match chars.next() {
        Some(c) if c.is_ascii_lowercase() || c.is_ascii_digit() => {}
        _ => return false,
    }
    name.len() <= 100
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && tag.len() == 12
        && tag
            .chars()
            .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
}

/// Forward one already-validated request to the Docker socket and return the
/// response status and body. One request per connection (`Connection: close`),
/// so the body is read to EOF. Unix-only: the socket is a Unix domain socket.
#[cfg(unix)]
pub fn forward(socket: &Path, request: &AllowedRequest) -> io::Result<(u16, Vec<u8>)> {
    // No request body is ever forwarded: the allowlisted endpoints take none.
    socket_request(socket, request.method, request.path, None)
}

/// Perform one buffered HTTP round-trip against the Docker Unix socket, with an
/// optional JSON body, and return the parsed status and decoded body. Shared by
/// the allowlisted proxy and the deploy exec-create/resize calls, which are the
/// only callers that talk to the socket directly. Unix-only.
#[cfg(unix)]
pub(crate) fn socket_request(
    socket: &Path,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> io::Result<(u16, Vec<u8>)> {
    socket_request_within(socket, method, path, body, DOCKER_TIMEOUT)
}

/// The same, waiting as long as `wait` for an answer: saving a machine takes
/// minutes where everything else takes moments.
#[cfg(unix)]
pub(crate) fn socket_request_within(
    socket: &Path,
    method: &str,
    path: &str,
    body: Option<&str>,
    wait: Duration,
) -> io::Result<(u16, Vec<u8>)> {
    use std::io::{Read, Write};
    use std::os::unix::net::UnixStream;

    let mut stream = UnixStream::connect(socket)?;
    stream.set_read_timeout(Some(wait))?;
    stream.set_write_timeout(Some(DOCKER_TIMEOUT))?;

    let mut head = format!("{method} {path} HTTP/1.1\r\nHost: docker\r\nConnection: close\r\nAccept: application/json\r\n");
    if let Some(payload) = body {
        head.push_str("Content-Type: application/json\r\n");
        head.push_str(&format!("Content-Length: {}\r\n", payload.len()));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    if let Some(payload) = body {
        stream.write_all(payload.as_bytes())?;
    }
    stream.flush()?;

    let mut raw = Vec::new();
    stream.take(MAX_DOCKER_RESPONSE).read_to_end(&mut raw)?;
    parse_response(&raw)
}

#[cfg(not(unix))]
pub fn forward(_socket: &Path, _request: &AllowedRequest) -> io::Result<(u16, Vec<u8>)> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "docker proxy is only supported on unix hosts",
    ))
}

/// Parse a buffered HTTP/1.1 response into its status code and decoded body,
/// decoding chunked transfer-encoding when present. Treated as untrusted input:
/// a malformed response yields an error rather than a panic. Called by the unix
/// `forward` and the tests; unused on the non-unix bin build.
#[cfg_attr(not(unix), allow(dead_code))]
fn parse_response(raw: &[u8]) -> io::Result<(u16, Vec<u8>)> {
    let split = find_headers_end(raw)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "no header terminator"))?;
    let head = String::from_utf8_lossy(&raw[..split]);
    let mut lines = head.split("\r\n");

    let status_line = lines.next().unwrap_or("");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "no status code"))?;

    let mut chunked = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("transfer-encoding")
                && v.to_ascii_lowercase().contains("chunked")
            {
                chunked = true;
            }
        }
    }

    let body = &raw[split + 4..];
    let body = if chunked {
        decode_chunked(body)
    } else {
        body.to_vec()
    };
    Ok((status, body))
}

/// Offset of the `\r\n\r\n` that ends the header block, if present.
fn find_headers_end(raw: &[u8]) -> Option<usize> {
    raw.windows(4).position(|w| w == b"\r\n\r\n")
}

/// Decode HTTP chunked transfer-encoding into the raw body bytes. Stops at the
/// terminating zero-size chunk or when the input is exhausted/malformed.
fn decode_chunked(input: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut offset = 0;
    while offset < input.len() {
        let line_end = match find_crlf(&input[offset..]) {
            Some(pos) => offset + pos,
            None => break,
        };
        let size_str = String::from_utf8_lossy(&input[offset..line_end]);
        let size = match usize::from_str_radix(size_str.trim(), 16) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        let start = line_end + 2;
        let end = start + size;
        if end > input.len() {
            break;
        }
        out.extend_from_slice(&input[start..end]);
        offset = end + 2; // skip the chunk's trailing CRLF
    }
    out
}

fn find_crlf(input: &[u8]) -> Option<usize> {
    input.windows(2).position(|w| w == b"\r\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_accepts_expected_operations() {
        assert!(validate("GET", "/_ping").is_ok());
        assert!(validate("GET", "/info").is_ok());
        assert!(validate("GET", "/version").is_ok());
        assert!(validate("GET", "/containers/json?all=1").is_ok());
        assert!(validate("GET", "/containers/abc123/json").is_ok());
        assert!(validate("GET", "/containers/abc123/stats?stream=false").is_ok());
        assert!(validate("POST", "/containers/abc123/start").is_ok());
        assert!(validate("POST", "/containers/web.1/stop").is_ok());
        assert!(validate("POST", "/containers/a-b_c/restart").is_ok());
        assert!(validate("DELETE", "/containers/abc123?force=1&v=0").is_ok());
        assert!(validate("GET", "/system/df").is_ok());
        assert!(validate("POST", "/build/prune").is_ok());
        assert!(validate("POST", "/images/prune?filters=%7B%7D").is_ok());
    }

    #[test]
    fn an_image_is_read_by_its_content_id_only() {
        let id = "a1".repeat(32);
        assert!(validate("GET", &format!("/images/sha256:{id}/json")).is_ok());
        assert!(validate("GET", &format!("/images/sha256:{id}/json?x=1")).is_err());
        assert!(validate("GET", &format!("/images/sha256:{id}/history")).is_err());
        assert!(validate("DELETE", &format!("/images/sha256:{id}")).is_err());
        assert!(validate("GET", "/images/nginx/json").is_err());
        assert!(validate("GET", "/images/sha256:abc/json").is_err());
    }

    #[test]
    fn only_a_private_network_can_be_removed() {
        assert!(validate("GET", "/networks").is_ok());
        assert!(validate("DELETE", "/networks/polaris-net-e0123456789").is_ok());
        assert!(validate("DELETE", "/networks/polaris-net-e0123456789?force=1").is_err());
        assert!(validate("DELETE", "/networks/polaris-proxy").is_err());
        assert!(validate("DELETE", "/networks/bridge").is_err());
        assert!(validate("POST", "/networks/prune").is_err());
        assert!(validate("POST", "/networks/create").is_err());
    }

    #[test]
    fn a_volume_goes_one_at_a_time_or_not_at_all() {
        // Listing them, and removing one that was named in full - which is what
        // a screen showing an operator what is on their disk needs.
        assert!(validate("GET", "/volumes").is_ok());
        assert!(validate("DELETE", "/volumes/polaris-abc_data.1").is_ok());

        // What stays out. Build cache and dangling images come back on the next
        // build or pull; a volume does not come back at all, so nothing here may
        // decide by itself which ones are spare.
        assert!(validate("POST", "/volumes/prune").is_err());
        assert!(validate("POST", "/system/prune").is_err());
        // Removing one named volume is allowed; deciding for yourself which ones
        // are unused and taking them all is not.
        assert!(validate("DELETE", "/volumes").is_err());
        // Forcing is the judgment this route refuses to make.
        assert!(validate("DELETE", "/volumes/data?force=1").is_err());
        assert!(validate("DELETE", "/volumes/-leading-dash").is_err());
        assert!(validate("DELETE", "/volumes/..").is_err());
    }

    #[test]
    fn only_a_kept_release_image_can_be_removed() {
        assert!(validate(
            "DELETE",
            "/images/polaris-release/shop-web-1a2b:0123456789ab"
        )
        .is_ok());

        // Anything else by that verb: an operator's own images, a look-alike, a
        // tag that is not a release's, a forced removal, a way out of the route.
        assert!(validate("DELETE", "/images/nginx:latest").is_err());
        assert!(validate("DELETE", "/images/polaris-release/web:latest").is_err());
        assert!(validate("DELETE", "/images/polaris-release/Web:0123456789ab").is_err());
        assert!(validate("DELETE", "/images/polaris-release/web:0123456789ab?force=1").is_err());
        assert!(validate("DELETE", "/images/polaris-release/../web:0123456789ab").is_err());
        assert!(validate("DELETE", "/images/evil/polaris-release/web:0123456789ab").is_err());
        assert!(validate("DELETE", "/images/polaris-release/-web:0123456789ab").is_err());
    }

    #[test]
    fn only_a_polaris_image_of_ours_can_be_removed_by_reference() {
        assert!(validate(
            "DELETE",
            "/images/ghcr.io/fjrg2007/polaris-dashboard:3f9c2ab"
        )
        .is_ok());
        assert!(validate(
            "DELETE",
            "/images/ghcr.io/fjrg2007/polaris-hostd-3f9c2ab:latest"
        )
        .is_ok());
        assert!(validate("DELETE", "/images/ghcr.io/fjrg2007/polaris-dashboard").is_err());
        assert!(validate("DELETE", "/images/ghcr.io/fjrg2007/nginx:latest").is_err());
        assert!(validate("DELETE", "/images/ghcr.io/other/polaris-dashboard:3f9c2ab").is_err());
        assert!(validate(
            "DELETE",
            "/images/ghcr.io/fjrg2007/polaris-dashboard:a?force=1"
        )
        .is_err());
        assert!(validate("DELETE", "/images/ghcr.io/fjrg2007/polaris-Dash:a").is_err());
        assert!(validate("DELETE", "/images/ghcr.io/fjrg2007/polaris-dashboard:-a").is_err());
        assert!(validate("DELETE", "/images/ghcr.io/fjrg2007/../polaris-dashboard:a").is_err());
    }

    #[test]
    fn allowlist_refuses_everything_else() {
        // Dangerous or simply out-of-scope docker operations.
        assert!(validate("POST", "/containers/create").is_err());
        assert!(validate("POST", "/containers/abc/exec").is_err());
        assert!(validate("GET", "/images/json").is_err());
        assert!(validate("POST", "/images/create?fromImage=x").is_err());
        assert!(validate("GET", "/containers/abc/logs").is_err());
        // Removal is allowed for one container, never for the whole collection
        // or for anything else the DELETE verb reaches.
        assert!(validate("DELETE", "/containers").is_err());
        assert!(validate("DELETE", "/containers/abc/json").is_err());
        assert!(validate("DELETE", "/images/nginx").is_err());
        // Method must match the route.
        assert!(validate("GET", "/containers/abc/start").is_err());
        assert!(validate("POST", "/info").is_err());
    }

    #[test]
    fn allowlist_blocks_smuggling_and_traversal() {
        // CRLF and spaces are refused outright (header injection into the socket).
        assert!(validate("GET", "/info\r\nX: y").is_err());
        assert!(validate("GET", "/containers/json all=1").is_err());
        // Traversal / separators in the id segment.
        assert!(validate("POST", "/containers/../secret/start").is_err());
        assert!(validate("GET", "/containers//stats").is_err());
        assert!(validate("POST", "/containers/a b/start").is_err());
        // Relative path is refused.
        assert!(validate("GET", "info").is_err());
    }

    #[test]
    fn parse_response_plain_body() {
        let raw =
            b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}";
        let (status, body) = parse_response(raw).unwrap();
        assert_eq!(status, 200);
        assert_eq!(body, b"{}");
    }

    #[test]
    fn parse_response_chunked_body() {
        let raw = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n[{}]\r\n0\r\n\r\n";
        let (status, body) = parse_response(raw).unwrap();
        assert_eq!(status, 200);
        assert_eq!(body, b"[{}]");
    }

    #[test]
    fn parse_response_rejects_malformed() {
        assert!(parse_response(b"garbage-without-terminator").is_err());
        assert!(parse_response(b"HTTP/1.1\r\n\r\n").is_err());
    }
}
