use std::fs;
use std::path::PathBuf;

use sha2::{Digest, Sha256};

use super::{record, take_for_launch, take_for_quit};

const OLD: &str = "v0.2026.01.01.00.00.oss_00";
const NEW: &str = "v0.2026.02.01.00.00.oss_00";

fn downloaded(dir: &tempfile::TempDir) -> (PathBuf, String) {
    let installer = dir.path().join("Setup.exe");
    fs::write(&installer, b"installer").unwrap();
    (installer, hex::encode(Sha256::digest(b"installer")))
}

#[test]
fn a_newer_download_is_installed_by_one_launch_only() {
    let dir = tempfile::tempdir().unwrap();
    let (installer, sha256) = downloaded(&dir);
    record(dir.path(), NEW, &installer, &sha256).unwrap();

    let pending = take_for_launch(dir.path(), OLD).expect("the update is applied");
    assert_eq!(pending.installer, installer);

    // Downloading it again must not bring the elevation prompt back.
    record(dir.path(), NEW, &installer, &sha256).unwrap();
    assert_eq!(take_for_launch(dir.path(), OLD), None);
}

#[test]
fn nothing_is_installed_over_the_same_or_a_newer_version() {
    let dir = tempfile::tempdir().unwrap();
    let (installer, sha256) = downloaded(&dir);

    record(dir.path(), OLD, &installer, &sha256).unwrap();
    assert_eq!(take_for_launch(dir.path(), OLD), None);

    record(dir.path(), OLD, &installer, &sha256).unwrap();
    assert_eq!(take_for_launch(dir.path(), NEW), None);
}

#[test]
fn a_changed_or_missing_installer_is_never_run() {
    let dir = tempfile::tempdir().unwrap();
    let (installer, sha256) = downloaded(&dir);
    record(dir.path(), NEW, &installer, &sha256).unwrap();
    fs::write(&installer, b"something else").unwrap();
    assert_eq!(take_for_launch(dir.path(), OLD), None);

    record(dir.path(), NEW, &dir.path().join("gone.exe"), &sha256).unwrap();
    assert_eq!(take_for_launch(dir.path(), OLD), None);
}

#[test]
fn no_record_installs_nothing() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(take_for_launch(dir.path(), OLD), None);
}

#[test]
fn quitting_retries_an_attempt_that_did_not_take() {
    let dir = tempfile::tempdir().unwrap();
    let (installer, sha256) = downloaded(&dir);
    record(dir.path(), NEW, &installer, &sha256).unwrap();

    assert!(take_for_launch(dir.path(), OLD).is_some());
    assert!(take_for_quit(dir.path(), OLD).is_some());
    assert_eq!(take_for_quit(dir.path(), NEW), None);
}
