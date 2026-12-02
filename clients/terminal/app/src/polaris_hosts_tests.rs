use std::cell::RefCell;
use std::collections::HashMap;

use ptermui_extras::secure_storage::{Error, SecureStorage};

use super::*;

/// A keychain in memory, which can be told to refuse writes.
#[derive(Default)]
struct Keychain {
    values: RefCell<HashMap<String, String>>,
    refuse_writes: bool,
}

impl SecureStorage for Keychain {
    fn write_value(&self, key: &str, value: &str) -> Result<(), Error> {
        if self.refuse_writes {
            return Err(Error::Unknown(anyhow::anyhow!("locked")));
        }
        self.values
            .borrow_mut()
            .insert(key.to_owned(), value.to_owned());
        Ok(())
    }

    fn read_value(&self, key: &str) -> Result<String, Error> {
        self.values
            .borrow()
            .get(key)
            .cloned()
            .ok_or(Error::NotFound)
    }

    fn remove_value(&self, key: &str) -> Result<(), Error> {
        self.values.borrow_mut().remove(key);
        Ok(())
    }
}

impl Keychain {
    fn with_legacy_account() -> Self {
        let keychain = Self::default();
        keychain
            .write_value(LEGACY_INSTANCE_KEY, "https://home.example.com/")
            .unwrap();
        keychain
            .write_value(LEGACY_TERMINAL_KEY, "plr_home")
            .unwrap();
        keychain
    }

    /// The entries whose value holds `secret`.
    fn entries_holding(&self, secret: &str) -> Vec<String> {
        self.values
            .borrow()
            .iter()
            .filter(|(_, value)| value.contains(secret))
            .map(|(entry, _)| entry.clone())
            .collect()
    }
}

#[test]
fn an_account_kept_the_old_way_becomes_the_active_host() {
    let keychain = Keychain::with_legacy_account();
    let (host, key) = active(&keychain).expect("still signed in after the upgrade");
    assert_eq!(host.origin, "https://home.example.com");
    assert_eq!(key, "plr_home");
    assert!(keychain.read_value(LEGACY_TERMINAL_KEY).is_err());
    assert_eq!(load(&keychain).hosts.len(), 1);
}

#[test]
fn a_keychain_that_refuses_the_move_leaves_the_account_signed_in() {
    let mut keychain = Keychain::with_legacy_account();
    keychain.refuse_writes = true;
    let (host, key) = active(&keychain).expect("the old entries still sign it in");
    assert_eq!(host.origin, "https://home.example.com");
    assert_eq!(key, "plr_home");
}

#[test]
fn adding_a_second_host_keeps_the_first_signed_in() {
    let keychain = Keychain::default();
    let home = add(&keychain, "https://home.example.com", "plr_home", None).unwrap();
    let work = add(&keychain, "https://work.example.com/", "plr_work", None).unwrap();
    let hosts = load(&keychain);
    assert_eq!(hosts.hosts.len(), 2);
    assert_eq!(hosts.active.as_deref(), Some(work.as_str()));
    assert_eq!(key_for(&keychain, &home).as_deref(), Some("plr_home"));
    assert_eq!(active(&keychain).unwrap().1, "plr_work");
}

#[test]
fn signing_in_again_to_the_same_address_replaces_its_key() {
    let keychain = Keychain::default();
    let first = add(&keychain, "https://home.example.com", "plr_old", None).unwrap();
    rename(&keychain, &first, "Home").unwrap();
    let again = add(&keychain, "https://home.example.com", "plr_new", None).unwrap();
    assert_eq!(first, again);
    let hosts = load(&keychain);
    assert_eq!(hosts.hosts.len(), 1);
    assert_eq!(hosts.hosts[0].label.as_deref(), Some("Home"));
    assert_eq!(key_for(&keychain, &first).as_deref(), Some("plr_new"));
}

#[test]
fn switching_changes_which_key_is_used() {
    let keychain = Keychain::default();
    let home = add(&keychain, "https://home.example.com", "plr_home", None).unwrap();
    add(&keychain, "https://work.example.com", "plr_work", None).unwrap();
    assert!(switch(&keychain, &home).unwrap());
    let (host, key) = active(&keychain).unwrap();
    assert_eq!(host.id, home);
    assert_eq!(key, "plr_home");
    assert!(!switch(&keychain, "0123456789abcdef0123456789abcdef").unwrap());
    assert_eq!(active(&keychain).unwrap().0.id, home);
}

#[test]
fn rename_trims_caps_and_clears() {
    let keychain = Keychain::default();
    let id = add(&keychain, "https://home.example.com", "plr_home", None).unwrap();
    rename(&keychain, &id, "  Home\n lab  ").unwrap();
    assert_eq!(load(&keychain).hosts[0].display_name(), "Home lab");
    rename(&keychain, &id, &"x".repeat(100)).unwrap();
    assert_eq!(
        load(&keychain).hosts[0].label.as_ref().unwrap().len(),
        MAX_LABEL_CHARS
    );
    rename(&keychain, &id, "   ").unwrap();
    assert_eq!(load(&keychain).hosts[0].display_name(), "home.example.com");
}

#[test]
fn removing_the_active_host_falls_back_to_the_next_one() {
    let keychain = Keychain::default();
    let home = add(&keychain, "https://home.example.com", "plr_home", None).unwrap();
    let work = add(&keychain, "https://work.example.com", "plr_work", None).unwrap();
    let (removed, key) = remove(&keychain, &work).unwrap().unwrap();
    assert_eq!(removed.origin, "https://work.example.com");
    assert_eq!(key, "plr_work");
    assert!(key_for(&keychain, &work).is_none());
    assert_eq!(active(&keychain).unwrap().0.id, home);
    remove(&keychain, &home).unwrap();
    assert!(active(&keychain).is_none());
}

#[test]
fn keys_are_never_written_into_the_hosts_list() {
    let keychain = Keychain::default();
    add(&keychain, "https://home.example.com", "plr_secret", None).unwrap();
    let list = keychain.read_value(HOSTS_KEY).unwrap();
    assert!(!list.contains("plr_secret"));
    let holding = keychain.entries_holding("plr_secret");
    assert_eq!(holding.len(), 1);
    assert!(holding[0].starts_with(HOST_KEY_PREFIX));
}

#[test]
fn a_damaged_list_reads_as_signed_out() {
    let keychain = Keychain::default();
    keychain.write_value(HOSTS_KEY, "{not json").unwrap();
    assert!(load(&keychain).hosts.is_empty());
    assert!(active(&keychain).is_none());
}

#[test]
fn the_move_keeps_the_key_and_what_the_host_said_about_itself() {
    let keychain = Keychain::with_legacy_account();
    keychain
        .write_value(LEGACY_RECORD_KEY, r#"{"name":"Home"}"#)
        .unwrap();
    let hosts = load(&keychain);
    let host = hosts.active_host().unwrap();
    assert_eq!(host.instance, Some(serde_json::json!({ "name": "Home" })));
    assert_eq!(key_for(&keychain, &host.id).as_deref(), Some("plr_home"));
    assert_eq!(keychain.entries_holding("plr_home").len(), 1);
    for legacy in [LEGACY_INSTANCE_KEY, LEGACY_TERMINAL_KEY, LEGACY_RECORD_KEY] {
        assert!(keychain.read_value(legacy).is_err(), "{legacy} left behind");
    }
    // A second read finds the list, not a second copy of the account.
    assert_eq!(load(&keychain), hosts);
}

#[test]
fn a_refused_write_keeps_the_hosts_already_signed_in() {
    let mut keychain = Keychain::default();
    let home = add(&keychain, "https://home.example.com", "plr_home", None).unwrap();
    keychain.refuse_writes = true;
    assert!(add(&keychain, "https://work.example.com", "plr_work", None).is_err());
    assert!(rename(&keychain, &home, "Home").is_err());
    let (host, key) = active(&keychain).unwrap();
    assert_eq!(host.id, home);
    assert_eq!(key, "plr_home");
    assert_eq!(load(&keychain).hosts.len(), 1);
}

#[test]
fn unknown_hosts_are_left_alone() {
    let keychain = Keychain::default();
    add(&keychain, "https://home.example.com", "plr_home", None).unwrap();
    let missing = "0123456789abcdef0123456789abcdef";
    assert!(!rename(&keychain, missing, "x").unwrap());
    assert!(remove(&keychain, missing).unwrap().is_none());
    assert_eq!(load(&keychain).hosts.len(), 1);
}
