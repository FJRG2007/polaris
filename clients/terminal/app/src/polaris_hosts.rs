//! Every Polaris this terminal is signed in to, and which one it is using.
//!
//! A person can run several Polaris instances (home, work, a friend's) the way
//! Tailscale keeps several accounts: each host has its own key, one is active,
//! and switching does not sign out of the others. Everything lives in the OS
//! keychain through secure storage, never in settings or a plain file: the list
//! under [`HOSTS_KEY`] and each host's key under its own entry.
//!
//! This module is the store alone, over [`SecureStorage`], so it can be tested
//! without an app. [`crate::polaris_account`] is what the rest of the terminal
//! calls.

use ptermui_extras::secure_storage::SecureStorage;
use serde::{Deserialize, Serialize};

/// The list of hosts and which one is active.
pub const HOSTS_KEY: &str = "PolarisHosts";
/// Prefix of a host's key entry. The id is hex, so the entry is a safe file
/// name on Windows, where each entry is a file.
const HOST_KEY_PREFIX: &str = "PolarisTerminalKey-";

/// The single-host entries of terminals released before several hosts were
/// possible. Read once, moved into the list, then removed.
pub const LEGACY_INSTANCE_KEY: &str = "PolarisInstanceOrigin";
pub const LEGACY_TERMINAL_KEY: &str = "PolarisTerminalKey";
pub const LEGACY_RECORD_KEY: &str = "PolarisInstanceRecord";

/// Longest name a person may give a host.
pub const MAX_LABEL_CHARS: usize = 40;

/// One host, without its key.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Host {
    pub id: String,
    pub origin: String,
    /// The name the person gave it, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// What `GET /api/instance` said about it, as stored JSON.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance: Option<serde_json::Value>,
}

impl Host {
    /// The label, or the address without its scheme.
    pub fn display_name(&self) -> String {
        match &self.label {
            Some(label) => label.clone(),
            None => origin_without_scheme(&self.origin).to_owned(),
        }
    }
}

/// The stored list.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hosts {
    #[serde(default)]
    pub active: Option<String>,
    #[serde(default)]
    pub hosts: Vec<Host>,
}

impl Hosts {
    pub fn get(&self, id: &str) -> Option<&Host> {
        self.hosts.iter().find(|host| host.id == id)
    }

    pub fn active_host(&self) -> Option<&Host> {
        self.active.as_deref().and_then(|id| self.get(id))
    }
}

pub fn origin_without_scheme(origin: &str) -> &str {
    origin
        .strip_prefix("https://")
        .or_else(|| origin.strip_prefix("http://"))
        .unwrap_or(origin)
}

fn key_entry(id: &str) -> String {
    format!("{HOST_KEY_PREFIX}{id}")
}

fn new_id() -> String {
    hex::encode(uuid::Uuid::new_v4().as_bytes())
}

fn is_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn read_trimmed(storage: &dyn SecureStorage, key: &str) -> Option<String> {
    let value = storage.read_value(key).ok()?;
    let value = value.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

fn save(storage: &dyn SecureStorage, hosts: &Hosts) -> anyhow::Result<()> {
    let json = serde_json::to_string(hosts)?;
    storage.write_value_with_owner_only_fallback(HOSTS_KEY, &json)?;
    Ok(())
}

/// The stored hosts. A terminal that kept one account the old way has it moved
/// into the list here, the first time anything asks. A list that cannot be read
/// is an empty one, never a reason to keep the old entries alive.
pub fn load(storage: &dyn SecureStorage) -> Hosts {
    if let Some(json) = read_trimmed(storage, HOSTS_KEY) {
        let mut hosts: Hosts = serde_json::from_str(&json).unwrap_or_default();
        hosts.hosts.retain(|host| is_id(&host.id));
        if hosts.active_host().is_none() {
            hosts.active = hosts.hosts.first().map(|host| host.id.clone());
        }
        return hosts;
    }
    migrate_legacy(storage).unwrap_or_default()
}

fn migrate_legacy(storage: &dyn SecureStorage) -> Option<Hosts> {
    let origin = read_trimmed(storage, LEGACY_INSTANCE_KEY)?;
    let key = read_trimmed(storage, LEGACY_TERMINAL_KEY)?;
    let instance = read_trimmed(storage, LEGACY_RECORD_KEY)
        .and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok());
    let id = new_id();
    let hosts = Hosts {
        active: Some(id.clone()),
        hosts: vec![Host {
            id: id.clone(),
            origin: origin.trim_end_matches('/').to_owned(),
            label: None,
            instance,
        }],
    };
    // The key goes first, the list second, and the old entries last: whichever
    // step fails, the account is still readable one way or the other.
    if storage
        .write_value_with_owner_only_fallback(&key_entry(&id), &key)
        .is_err()
        || save(storage, &hosts).is_err()
    {
        log::warn!("Could not move the Polaris account into the hosts list");
        return None;
    }
    for entry in [LEGACY_TERMINAL_KEY, LEGACY_INSTANCE_KEY, LEGACY_RECORD_KEY] {
        let _ = storage.remove_value(entry);
    }
    Some(hosts)
}

/// The key a host was handed, if it is still kept.
pub fn key_for(storage: &dyn SecureStorage, id: &str) -> Option<String> {
    read_trimmed(storage, &key_entry(id))
}

/// The active host and its key.
pub fn active(storage: &dyn SecureStorage) -> Option<(Host, String)> {
    let hosts = load(storage);
    if hosts.hosts.is_empty() {
        // Not migrated (the keychain refused the write): still signed in, the
        // old way, rather than signed out by an upgrade.
        let origin = read_trimmed(storage, LEGACY_INSTANCE_KEY)?;
        let key = read_trimmed(storage, LEGACY_TERMINAL_KEY)?;
        let instance = read_trimmed(storage, LEGACY_RECORD_KEY)
            .and_then(|json| serde_json::from_str(&json).ok());
        let host = Host {
            id: String::new(),
            origin: origin.trim_end_matches('/').to_owned(),
            label: None,
            instance,
        };
        return Some((host, key));
    }
    let host = hosts.active_host()?.clone();
    let key = key_for(storage, &host.id)?;
    Some((host, key))
}

/// Keeps a newly signed-in host and makes it the active one. Signing in again
/// to an address already in the list replaces that host's key and keeps its
/// name, rather than listing the same Polaris twice. Returns the host's id.
pub fn add(
    storage: &dyn SecureStorage,
    origin: &str,
    key: &str,
    instance: Option<serde_json::Value>,
) -> anyhow::Result<String> {
    let origin = origin.trim().trim_end_matches('/').to_owned();
    let mut hosts = load(storage);
    let id = match hosts.hosts.iter_mut().find(|host| host.origin == origin) {
        Some(host) => {
            host.instance = instance;
            host.id.clone()
        }
        None => {
            let id = new_id();
            hosts.hosts.push(Host {
                id: id.clone(),
                origin,
                label: None,
                instance,
            });
            id
        }
    };
    storage.write_value_with_owner_only_fallback(&key_entry(&id), key)?;
    hosts.active = Some(id.clone());
    save(storage, &hosts)?;
    Ok(id)
}

/// Makes `id` the active host. False when there is no such host or its key is
/// gone, in which case nothing changes.
pub fn switch(storage: &dyn SecureStorage, id: &str) -> anyhow::Result<bool> {
    let mut hosts = load(storage);
    if hosts.get(id).is_none() || key_for(storage, id).is_none() {
        return Ok(false);
    }
    hosts.active = Some(id.to_owned());
    save(storage, &hosts)?;
    Ok(true)
}

/// Names a host. An empty name goes back to the address. False when there is
/// no such host.
pub fn rename(storage: &dyn SecureStorage, id: &str, label: &str) -> anyhow::Result<bool> {
    let mut hosts = load(storage);
    let Some(host) = hosts.hosts.iter_mut().find(|host| host.id == id) else {
        return Ok(false);
    };
    let label: String = label
        .chars()
        .filter(|char| !char.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_LABEL_CHARS)
        .collect();
    host.label = (!label.is_empty()).then_some(label);
    save(storage, &hosts)?;
    Ok(true)
}

/// Forgets a host and its key, and returns them so the caller can tell that
/// Polaris the key is no longer in use. Removing the active host makes the
/// next one in the list active, so the terminal stays signed in somewhere when
/// it can.
pub fn remove(storage: &dyn SecureStorage, id: &str) -> anyhow::Result<Option<(Host, String)>> {
    let mut hosts = load(storage);
    let Some(index) = hosts.hosts.iter().position(|host| host.id == id) else {
        return Ok(None);
    };
    let host = hosts.hosts.remove(index);
    let key = key_for(storage, id);
    if hosts.active.as_deref() == Some(id) {
        hosts.active = hosts.hosts.first().map(|host| host.id.clone());
    }
    save(storage, &hosts)?;
    let _ = storage.remove_value(&key_entry(id));
    Ok(key.map(|key| (host, key)))
}

#[cfg(test)]
#[path = "polaris_hosts_tests.rs"]
mod tests;
