//! An update that was downloaded but not installed, kept across restarts.
//!
//! The installer used to be run only by "Update and relaunch", and the download
//! was remembered only in memory, so anyone who never clicked it stayed on the
//! version they first installed. The next ordinary launch installs it instead,
//! before any session exists to interrupt, and
//! quitting installs it without reopening the app.

use std::cmp::Ordering;
use std::path::{Path, PathBuf};
use std::{fs, io};

use serde::{Deserialize, Serialize};

use super::github;

const FILE_NAME: &str = "pending_update.json";

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct PendingUpdate {
    pub version: String,
    pub installer: PathBuf,
    /// The digest GitHub published. Nothing is installed unattended without it.
    pub sha256: String,
    /// A launch already ran this installer, so a refused elevation prompt or a
    /// failed install is not repeated on every start after it.
    #[serde(default)]
    pub attempted: bool,
}

fn read(dir: &Path) -> Option<PendingUpdate> {
    serde_json::from_slice(&fs::read(dir.join(FILE_NAME)).ok()?).ok()
}

fn write(dir: &Path, pending: &PendingUpdate) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let temporary = dir.join(format!("{FILE_NAME}.tmp"));
    fs::write(&temporary, serde_json::to_vec(pending)?)?;
    fs::rename(temporary, dir.join(FILE_NAME))
}

fn forget(dir: &Path) {
    // Nothing to remove is the ordinary case.
    let _ = fs::remove_file(dir.join(FILE_NAME));
}

/// Remembers a verified download. Downloading the same version again keeps
/// whether it was already tried.
pub fn record(dir: &Path, version: &str, installer: &Path, sha256: &str) -> io::Result<()> {
    let attempted = read(dir).is_some_and(|old| old.version == version && old.attempted);
    write(
        dir,
        &PendingUpdate {
            version: version.to_owned(),
            installer: installer.to_path_buf(),
            sha256: sha256.to_owned(),
            attempted,
        },
    )
}

/// The update this launch should install, marked as tried before it is handed
/// out. `None` when there is none, it is not newer than `current`, it was
/// already tried, or the file is no longer the one that was published.
pub fn take_for_launch(dir: &Path, current: &str) -> Option<PendingUpdate> {
    take(dir, current, false)
}

/// The update to install as the app quits. A failed attempt is retried here,
/// where it delays and interrupts nothing.
pub fn take_for_quit(dir: &Path, current: &str) -> Option<PendingUpdate> {
    take(dir, current, true)
}

fn take(dir: &Path, current: &str, retry: bool) -> Option<PendingUpdate> {
    let mut pending = read(dir)?;
    if github::compare_release_tags(&pending.version, current) != Some(Ordering::Greater) {
        forget(dir);
        return None;
    }
    if pending.attempted && !retry {
        return None;
    }
    let published = fs::read(&pending.installer)
        .is_ok_and(|bytes| github::installer_matches(&bytes, Some(&pending.sha256)));
    if !published {
        forget(dir);
        return None;
    }
    pending.attempted = true;
    // Unable to remember the attempt means unable to stop repeating it.
    write(dir, &pending).ok()?;
    Some(pending)
}

#[cfg(test)]
#[path = "pending_tests.rs"]
mod tests;
