//! The operations a Code session's machine takes beyond start and stop: pause,
//! unpause, resize, save as an image and remove a saved image.
//!
//! They arrive through the same `{ method, path }` envelope as the engine
//! proxy, but none is forwarded as written: this module parses the request,
//! checks the container is a Code session's (its label, read from the engine),
//! and builds every request body itself. A saved image never carries the
//! session's environment: each variable the start added is blanked, and the
//! base image's own values are put back, before the engine is asked to commit.

use serde_json::{json, Value};

/// The label every Code session container carries.
const SESSION_LABEL: &str = "polaris.agent-session";

/// The one repository a saved machine is written to, and removed from.
pub const SAVED_REPOSITORY: &str = "polaris-session-saved";

const MIN_MEMORY: u64 = 256 * 1024 * 1024;
const MAX_MEMORY: u64 = 1024 * 1024 * 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum Operation {
    Pause(String),
    Unpause(String),
    /// Thousandths of a core and bytes of memory.
    Resize {
        container: String,
        millicpus: u64,
        memory: u64,
    },
    Save {
        container: String,
        tag: String,
    },
    RemoveSaved(String),
}

fn valid_id(id: &str) -> bool {
    id.len() <= 128
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
}

fn valid_tag(tag: &str) -> bool {
    tag.len() == 32
        && tag
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

/// `key=value` pairs, refusing a repeated or unknown key.
fn query<'a>(raw: &'a str, keys: [&str; 2]) -> Option<[&'a str; 2]> {
    let mut found: [Option<&str>; 2] = [None, None];
    for pair in raw.split('&') {
        let (key, value) = pair.split_once('=')?;
        let index = keys.iter().position(|k| *k == key)?;
        if found[index].replace(value).is_some() {
            return None;
        }
    }
    Some([found[0]?, found[1]?])
}

/// The machine operation a request names, or `None` when it is not one of them
/// (the ordinary allowlist decides it then).
pub fn parse(method: &str, path: &str) -> Option<Operation> {
    if !path.bytes().all(|b| (0x21..=0x7e).contains(&b)) || path.len() > 512 {
        return None;
    }
    let (route, raw) = path.split_once('?').unwrap_or((path, ""));
    let segments: Vec<&str> = route.strip_prefix('/')?.split('/').collect();
    match (method, segments.as_slice()) {
        ("POST", ["containers", id, "pause"]) if valid_id(id) && raw.is_empty() => {
            Some(Operation::Pause((*id).to_string()))
        }
        ("POST", ["containers", id, "unpause"]) if valid_id(id) && raw.is_empty() => {
            Some(Operation::Unpause((*id).to_string()))
        }
        ("POST", ["containers", id, "update"]) if valid_id(id) => {
            let [cpus, memory] = query(raw, ["millicpus", "memory"])?;
            let millicpus: u64 = cpus.parse().ok()?;
            let memory: u64 = memory.parse().ok()?;
            ((50..=256_000).contains(&millicpus) && (MIN_MEMORY..=MAX_MEMORY).contains(&memory))
                .then(|| Operation::Resize {
                    container: (*id).to_string(),
                    millicpus,
                    memory,
                })
        }
        ("POST", ["commit"]) => {
            let [container, tag] = query(raw, ["container", "tag"])?;
            (valid_id(container) && valid_tag(tag)).then(|| Operation::Save {
                container: container.to_string(),
                tag: tag.to_string(),
            })
        }
        ("DELETE", ["images", SAVED_REPOSITORY, tag]) if valid_tag(tag) && raw.is_empty() => {
            Some(Operation::RemoveSaved((*tag).to_string()))
        }
        _ => None,
    }
}

/// Whether an inspected container is a Code session's.
pub fn is_session(inspect: &Value) -> bool {
    inspect["Config"]["Labels"][SESSION_LABEL]
        .as_str()
        .is_some_and(|value| !value.is_empty())
}

/// The update the engine is sent. Swap is held at the memory again, which is
/// what a container started with a memory limit has; without it the engine
/// refuses to raise the memory past the old swap limit.
pub fn resize_body(millicpus: u64, memory: u64) -> Value {
    json!({
        "NanoCpus": millicpus * 1_000_000,
        "Memory": memory,
        "MemorySwap": memory.saturating_mul(2),
    })
}

fn strings(value: &Value) -> Vec<&str> {
    value
        .as_array()
        .map(|list| list.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default()
}

fn name_of(entry: &str) -> &str {
    entry.split_once('=').map_or(entry, |(name, _)| name)
}

/// The environment the saved image is given: every variable of the running
/// container is overridden, with the base image's value where it had one and
/// with nothing otherwise. The engine keeps a container's variable only where
/// the commit does not name it, so this leaves none of the session's behind.
pub fn scrubbed_env(container: &[&str], image: &[&str]) -> Vec<String> {
    container
        .iter()
        .map(|entry| {
            let name = name_of(entry);
            match image.iter().find(|base| name_of(base) == name) {
                Some(base) => (*base).to_string(),
                None => format!("{name}="),
            }
        })
        .collect()
}

/// The body of the commit: the scrubbed environment, and nothing of the boot
/// script or the session's labels.
pub fn save_body(container: &Value, image: &Value) -> Value {
    let env = scrubbed_env(
        &strings(&container["Config"]["Env"]),
        &strings(&image["Config"]["Env"]),
    );
    json!({
        "Env": env,
        "Cmd": ["sleep", "infinity"],
        "Entrypoint": [],
        "Labels": { SESSION_LABEL: "", "polaris.saved-machine": "true" },
    })
}

#[cfg(unix)]
pub fn run(socket: &std::path::Path, operation: &Operation) -> std::io::Result<(u16, Vec<u8>)> {
    use crate::docker::{socket_request, socket_request_within};

    let refused = || Ok((403, b"not a Code session's machine".to_vec()));
    let inspect = |id: &str| -> std::io::Result<(u16, Vec<u8>)> {
        socket_request(socket, "GET", &format!("/containers/{id}/json"), None)
    };
    let parsed = |body: &[u8]| serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);

    match operation {
        Operation::RemoveSaved(tag) => socket_request(
            socket,
            "DELETE",
            &format!("/images/{SAVED_REPOSITORY}:{tag}"),
            None,
        ),
        Operation::Pause(id) | Operation::Unpause(id) => {
            let (status, body) = inspect(id)?;
            if status != 200 {
                return Ok((status, body));
            }
            if !is_session(&parsed(&body)) {
                return refused();
            }
            let verb = match operation {
                Operation::Pause(_) => "pause",
                _ => "unpause",
            };
            socket_request(socket, "POST", &format!("/containers/{id}/{verb}"), None)
        }
        Operation::Resize {
            container,
            millicpus,
            memory,
        } => {
            let (status, body) = inspect(container)?;
            if status != 200 {
                return Ok((status, body));
            }
            if !is_session(&parsed(&body)) {
                return refused();
            }
            socket_request(
                socket,
                "POST",
                &format!("/containers/{container}/update"),
                Some(&resize_body(*millicpus, *memory).to_string()),
            )
        }
        Operation::Save { container, tag } => {
            let (status, body) = inspect(container)?;
            if status != 200 {
                return Ok((status, body));
            }
            let described = parsed(&body);
            if !is_session(&described) {
                return refused();
            }
            let base = described["Image"].as_str().unwrap_or_default();
            if base.is_empty() || !base.chars().all(|c| c.is_ascii_alphanumeric() || c == ':') {
                return Ok((500, b"the machine's image could not be read".to_vec()));
            }
            // Without the base image's variables the scrub would blank PATH.
            let (status, image) =
                socket_request(socket, "GET", &format!("/images/{base}/json"), None)?;
            if status != 200 {
                return Ok((status, image));
            }
            let (status, body) = socket_request_within(
                socket,
                "POST",
                &format!("/commit?container={container}&repo={SAVED_REPOSITORY}&tag={tag}"),
                Some(&save_body(&described, &parsed(&image)).to_string()),
                std::time::Duration::from_secs(15 * 60),
            )?;
            if status != 201 {
                return Ok((status, body));
            }
            socket_request(
                socket,
                "GET",
                &format!("/images/{SAVED_REPOSITORY}:{tag}/json"),
                None,
            )
            .map(|(status, body)| {
                let size = parsed(&body)["Size"].as_u64().unwrap_or(0);
                (status, json!({ "Size": size }).to_string().into_bytes())
            })
        }
    }
}

#[cfg(not(unix))]
pub fn run(_socket: &std::path::Path, _operation: &Operation) -> std::io::Result<(u16, Vec<u8>)> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "only supported on unix hosts",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TAG: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn parses_only_the_machine_operations() {
        assert_eq!(
            parse("POST", "/containers/polaris-agent-1/pause"),
            Some(Operation::Pause("polaris-agent-1".into()))
        );
        assert_eq!(
            parse(
                "POST",
                "/containers/a1/update?millicpus=2000&memory=4294967296"
            ),
            Some(Operation::Resize {
                container: "a1".into(),
                millicpus: 2000,
                memory: 4_294_967_296
            })
        );
        assert!(parse("POST", &format!("/commit?container=a1&tag={TAG}")).is_some());
        assert!(parse("DELETE", &format!("/images/polaris-session-saved/{TAG}")).is_some());
    }

    #[test]
    fn refuses_anything_else() {
        for (method, path) in [
            ("POST", "/containers/../pause"),
            ("POST", "/containers/a1/pause?x=1"),
            ("POST", "/containers/a1/exec"),
            (
                "POST",
                "/containers/a1/update?millicpus=0&memory=4294967296",
            ),
            ("POST", "/containers/a1/update?millicpus=1000&memory=1"),
            (
                "POST",
                "/containers/a1/update?millicpus=1000&memory=4294967296&privileged=1",
            ),
            ("POST", "/commit?container=a1&tag=latest"),
            (
                "POST",
                "/commit?container=a1&tag=0123456789abcdef0123456789abcdef&changes=x",
            ),
            ("DELETE", "/images/polaris-session-saved/latest"),
            ("DELETE", "/images/node/0123456789abcdef0123456789abcdef"),
            ("GET", "/containers/a1/json"),
        ] {
            assert_eq!(parse(method, path), None, "{method} {path}");
        }
    }

    #[test]
    fn only_a_session_container_counts() {
        assert!(is_session(
            &json!({ "Config": { "Labels": { "polaris.agent-session": "s1" } } })
        ));
        assert!(!is_session(&json!({ "Config": { "Labels": {} } })));
        assert!(!is_session(
            &json!({ "Config": { "Labels": { "polaris.agent-session": "" } } })
        ));
    }

    #[test]
    fn a_saved_machine_keeps_none_of_the_session_environment() {
        let container = json!({ "Config": { "Env": [
            "PATH=/custom:/usr/bin",
            "POLARIS_TOKEN=secret-one",
            "API_KEY=secret=two",
            "NODE_VERSION=22",
        ] } });
        let image = json!({ "Config": { "Env": ["PATH=/usr/bin", "NODE_VERSION=22"] } });
        let body = save_body(&container, &image);
        assert_eq!(
            body["Env"],
            json!([
                "PATH=/usr/bin",
                "POLARIS_TOKEN=",
                "API_KEY=",
                "NODE_VERSION=22"
            ])
        );
        assert!(!body.to_string().contains("secret"));
        assert_eq!(body["Cmd"], json!(["sleep", "infinity"]));
    }

    #[test]
    fn resize_sets_swap_with_memory() {
        assert_eq!(
            resize_body(1500, 1_073_741_824),
            json!({ "NanoCpus": 1_500_000_000u64, "Memory": 1_073_741_824u64, "MemorySwap": 2_147_483_648u64 })
        );
    }
}
