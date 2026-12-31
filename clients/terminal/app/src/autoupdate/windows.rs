use std::fs::File;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use std::{fs, io};

use anyhow::{Result, anyhow, bail};
use channel_versions::VersionInfo;
use command::blocking::Command;
use lazy_static::lazy_static;
use parking_lot::Mutex;
use pterm_core::channel::{Channel, ChannelState};
use ptermui::AppContext;
use tempfile::TempPath;

use super::{DownloadReady, release_assets_directory_url};
use crate::server::telemetry::TelemetryEvent;
use crate::util::windows::install_dir;

lazy_static! {
    /// The path to the temporary file that stores the installer for the new update.
    static ref INSTALLER_PATH: Arc<Mutex<Option<TempPath>>> = Default::default();
}

/// Download the Inno Setup install wizard, the same one users run on the first Polaris Terminal install, and
/// place it into the "data dir".
pub(super) async fn download_update_and_cleanup(
    version_info: &VersionInfo,
    _update_id: &str,
    client: &http_client::Client,
) -> Result<DownloadReady> {
    const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);

    let installer_file_name = installer_file_name()?;
    let expected_sha256 = super::github::expected_installer_sha256(&version_info.version);
    let url = format!(
        "{}/{}",
        release_assets_directory_url(ChannelState::channel(), &version_info.version),
        installer_file_name
    );

    // Create a temporary file that we'll write the download into.
    let mut already_exists = false;
    let mut new_installer = tempfile::Builder::new()
        .rand_bytes(0)
        .suffix(&format!("{}-{}", version_info.version, installer_file_name))
        .make(|path| {
            // Treat a 0-byte file as missing, and one that is not the published
            // installer too: a download cut short on an earlier run would
            // otherwise be handed to the installer on every update after.
            let non_empty = path.metadata().map(|m| m.len() > 0).unwrap_or(false);
            already_exists = non_empty
                && fs::read(path).is_ok_and(|bytes| {
                    super::github::installer_matches(&bytes, expected_sha256.as_deref())
                });
            if already_exists {
                File::open(path)
            } else {
                File::create(path)
            }
        })?;

    if !already_exists {
        log::info!("Downloading {url} to {}...", new_installer.path().display());

        let response = client
            .get(&url)
            .timeout(DOWNLOAD_TIMEOUT)
            .send()
            .await?
            .error_for_status()?;
        let bytes = response.bytes().await?;
        if !super::github::installer_matches(&bytes, expected_sha256.as_deref()) {
            bail!(
                "the installer downloaded from {url} is not the one published ({} bytes, expected SHA-256 {})",
                bytes.len(),
                expected_sha256.as_deref().unwrap_or_default()
            );
        }
        new_installer.as_file_mut().write_all(&bytes)?;
    }

    let installer_path = new_installer.into_temp_path();
    // Kept for the next launch, in case this run ends without applying it.
    if let Some(sha256) = expected_sha256.as_deref()
        && let Err(e) = super::pending::record(
            &pterm_core::paths::state_dir(),
            &version_info.version,
            &installer_path,
            sha256,
        )
    {
        log::warn!("Could not remember the downloaded update: {e:#}");
    }
    *INSTALLER_PATH.lock() = Some(installer_path);

    Ok(DownloadReady::Yes)
}

const UPDATE_LOG_FILENAME: &str = "pterm_update.log";

fn autoupdate_log_file() -> Result<PathBuf> {
    pterm_logging::log_directory().map(|dir| dir.join(UPDATE_LOG_FILENAME))
}

fn parse_exit_code_after_marker(contents_lowercase: &[u8], failed_marker: &[u8]) -> Option<i32> {
    const EXIT_CODE_MARKER: &[u8] = b"exit code: ";

    let failed_pos = memchr::memmem::find(contents_lowercase, failed_marker)?;
    let after_failed = &contents_lowercase[failed_pos..];
    let marker_pos = memchr::memmem::find(after_failed, EXIT_CODE_MARKER)?;
    let after_marker = &after_failed[marker_pos + EXIT_CODE_MARKER.len()..];
    let sign_len = if after_marker.first() == Some(&b'-') {
        1
    } else {
        0
    };
    let digit_len = after_marker[sign_len..]
        .iter()
        .take_while(|b| b.is_ascii_digit())
        .count();
    if digit_len == 0 {
        return None;
    }
    std::str::from_utf8(&after_marker[..sign_len + digit_len])
        .ok()?
        .parse()
        .ok()
}

/// Parses the taskkill exit code from an Inno Setup log containing a
/// "force-kill failed for" line. Returns `None` if no such line is found or
/// the exit code cannot be parsed.
fn parse_forcekill_exit_code(contents_lowercase: &[u8]) -> Option<i32> {
    const FAILED_MARKER: &[u8] = b"force-kill failed for";
    parse_exit_code_after_marker(contents_lowercase, FAILED_MARKER)
}

/// Parses the PowerShell exit code from an Inno Setup log containing a
/// "minidump-server cleanup failed" line. Returns `None` if no such line is
/// found or the exit code cannot be parsed.
fn parse_minidump_cleanup_exit_code(contents_lowercase: &[u8]) -> Option<i32> {
    const FAILED_MARKER: &[u8] = b"minidump-server cleanup failed";
    parse_exit_code_after_marker(contents_lowercase, FAILED_MARKER)
}

/// Checks the autoupdate log file from a previous update attempt.
/// Sends telemetry for specific known issues, and sends a Sentry event if errors are found.
/// The log file is renamed after processing to avoid duplicate reports on subsequent launches.
pub(super) fn check_and_report_update_errors(ctx: &mut AppContext) {
    let log_path = match autoupdate_log_file() {
        Ok(path) => path,
        Err(e) => {
            log::warn!("Failed to determine autoupdate log file path: {e:#}");
            return;
        }
    };

    // Inno Setup logs use the system's active codepage (often Windows-1252), not UTF-8.
    // We read as raw bytes to avoid silently skipping non-UTF-8 log files.
    let contents = match fs::read(&log_path) {
        Ok(contents) => contents,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            log::info!("No autoupdate logs found");
            return;
        }
        Err(e) => {
            log::warn!("Failed to read autoupdate log file: {e:#}");
            return;
        }
    };

    let contents_lowercase = contents.to_ascii_lowercase();

    let has_unable_to_close = memchr::memmem::find(
        &contents_lowercase,
        b"setup was unable to automatically close all applications",
    )
    .is_some();
    if has_unable_to_close {
        crate::send_telemetry_sync_from_app_ctx!(
            TelemetryEvent::AutoupdateUnableToCloseApplications,
            ctx
        );
    }

    let has_file_in_use = memchr::memmem::find(
        &contents_lowercase,
        b"the process cannot access the file because it is being used by another process",
    )
    .is_some();
    if has_file_in_use {
        crate::send_telemetry_sync_from_app_ctx!(TelemetryEvent::AutoupdateFileInUse, ctx);
    }

    // Fired when the mutex polling loop timed out and a force-kill was attempted.
    let has_mutex_timeout = memchr::memmem::find(
        &contents_lowercase,
        b"polaris-terminal mutex still held after timeout",
    )
    .is_some();
    if has_mutex_timeout {
        crate::send_telemetry_sync_from_app_ctx!(TelemetryEvent::AutoupdateMutexTimeout, ctx);
    }

    // Fired when taskkill returned non-zero after the mutex timeout.
    // Exit code 128 means "no matching process found" — the process was already
    // gone when taskkill ran — so suppress that harmless race condition.
    if let Some(exit_code) = parse_forcekill_exit_code(&contents_lowercase)
        && exit_code != 128
    {
        crate::send_telemetry_sync_from_app_ctx!(
            TelemetryEvent::AutoupdateForcekillFailed { exit_code },
            ctx
        );
    }

    // Fired when the PowerShell cleanup of the orphaned minidump server process
    // returned a non-zero exit code.
    if let Some(exit_code) = parse_minidump_cleanup_exit_code(&contents_lowercase) {
        crate::send_telemetry_sync_from_app_ctx!(
            TelemetryEvent::AutoupdateMinidumpCleanupFailed { exit_code },
            ctx
        );
    }

    #[cfg(feature = "crash_reporting")]
    {
        use sentry::protocol::{Attachment, AttachmentType};

        // Patterns for known benign errors that should not trigger Sentry reporting.
        const IGNOREABLE_ERRORS: &[&[u8]] = &[
            // User running out of disk space is not an error we need concern ourselves with.
            // This message occurs after "An error occurred while trying to copy a file:"
            b"there is not enough space on the disk",
            // Recent Inno Setup versions try to enable a security feature which is unavailable on
            // Windows 10 versions prior to 22H2 and this call fails. The failure is benign.
            b"setprocessmitigationpolicy failed with error code 87",
            // Bundled skill files whose names contain "error" appear in "Dest filename:" log lines
            // and produce false positives.
            b"error-codes.md",
            b"error-recovery.md",
        ];

        let mut error_count = memchr::memmem::find_iter(&contents_lowercase, b"error").count();

        for pattern in IGNOREABLE_ERRORS {
            let ignoreable_count = memchr::memmem::find_iter(&contents_lowercase, pattern).count();
            error_count = error_count.saturating_sub(ignoreable_count);
        }

        if error_count > 0 {
            log::warn!("Autoupdate log file contains errors; reporting to Sentry");

            let attachment = Attachment {
                buffer: contents,
                filename: UPDATE_LOG_FILENAME.to_string(),
                ty: Some(AttachmentType::Attachment),
                ..Default::default()
            };
            sentry::with_scope(
                |scope| {
                    scope.add_attachment(attachment);
                },
                || sentry::capture_message("Windows auto-update error", sentry::Level::Error),
            );
        }
    }

    // Rename the log file to avoid duplicate reports on subsequent launches.
    // We keep the file around so the user can still view it or attach it to a GitHub issue.
    let reported_path = log_path.with_extension("log.reported");
    if let Err(e) = fs::rename(&log_path, &reported_path) {
        log::warn!("Failed to rename autoupdate log file after reporting: {e:#}");
    }
}

/// The installer the last download left on disk, if any.
pub(super) fn downloaded_installer() -> Option<PathBuf> {
    INSTALLER_PATH
        .lock()
        .as_ref()
        .map(|path| path.to_path_buf())
}

/// How long the installer has to show that it is installing before the version
/// that started it is put back. Most of it is the UAC prompt a per-machine
/// install raises, which waits for the person in front of it.
const INSTALLER_START_TIMEOUT: Duration = Duration::from_secs(120);

/// How often the starting installer is looked at.
const INSTALLER_START_POLL: Duration = Duration::from_millis(250);

pub(super) fn relaunch() -> Result<()> {
    let Some(installer_path) = downloaded_installer() else {
        bail!("No installer path");
    };
    run_installer(&installer_path)
}

/// Runs a downloaded installer over this install. It reopens Polaris Terminal
/// when it is done, so the caller exits.
pub(super) fn run_installer(installer_path: &Path) -> Result<()> {
    let install_dir = install_dir()?;
    let scope = install_scope(&install_dir);
    let started_marker = started_marker_path();
    // A marker left by an earlier attempt would read as this one having started.
    let _ = fs::remove_file(&started_marker);
    let args = installer_args(&install_dir, scope, &started_marker);
    log::info!(
        "Starting the installer for install scope {scope:?}: {} {}",
        installer_path.display(),
        args.join(" ")
    );

    // The Inno Setup install wizard runs without user input, except for the UAC
    // prompt a per-machine install raises. It re-launches Polaris Terminal after
    // installing the update files.
    let mut installer = Command::new(installer_path).args(&args).spawn()?;

    // This process is shutting down either way. If the installer never gets as
    // far as installing - the UAC prompt was declined, Setup could not run or
    // refused the directory - nothing would ever start Polaris Terminal again,
    // so the version already installed is started instead of leaving the
    // person with nothing on screen.
    match wait_for_installer_start(&mut installer, &started_marker) {
        InstallerStart::Started => Ok(()),
        not_started => {
            if not_started == InstallerStart::TimedOut {
                // Best effort: an installer that carried on after the version it
                // was meant to replace has been reopened would find it running.
                let _ = installer.kill();
            }
            reopen_installed_version(&install_dir);
            bail!(
                "the installer did not start installing ({not_started:?}); reopened the installed version"
            )
        }
    }
}

/// The arguments for an update installed as the app quits, or `None` when it
/// cannot be done unseen: a per-machine install raises a UAC prompt, so it is
/// left to the next launch.
pub(super) fn quit_installer_args(
    install_dir: &Path,
    scope: Option<InstallScope>,
    started_marker: &Path,
) -> Option<Vec<String>> {
    if scope == Some(InstallScope::Machine) {
        return None;
    }
    let mut args = installer_args(install_dir, scope, started_marker);
    // The person closed the app, so Setup must not open it again.
    args.push("/norelaunch=1".to_owned());
    Some(args)
}

/// Starts the downloaded installer for a process that is quitting. Setup waits
/// for this process to exit before it replaces any file.
#[cfg_attr(not(feature = "release_bundle"), allow(dead_code))]
pub(super) fn install_after_quit(current: &str) -> Result<()> {
    let install_dir = install_dir()?;
    let scope = install_scope(&install_dir);
    let Some(args) = quit_installer_args(&install_dir, scope, &started_marker_path()) else {
        return Ok(());
    };
    let Some(pending) = super::pending::take_for_quit(&pterm_core::paths::state_dir(), current)
    else {
        return Ok(());
    };
    log::info!(
        "Installing the downloaded update to {} on quit",
        pending.version
    );
    Command::new(&pending.installer).args(&args).spawn()?;
    Ok(())
}

/// How a spawned installer's first moments went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InstallerStart {
    /// Setup reached the install step and wrote the marker it was given.
    Started,
    /// The installer exited without reaching it, with this code if it had one.
    Exited(Option<i32>),
    /// Neither happened within [`INSTALLER_START_TIMEOUT`].
    TimedOut,
}

fn wait_for_installer_start(installer: &mut std::process::Child, marker: &Path) -> InstallerStart {
    let deadline = instant::Instant::now() + INSTALLER_START_TIMEOUT;
    loop {
        if marker.exists() {
            return InstallerStart::Started;
        }
        match installer.try_wait() {
            // An installer that started and then finished between two looks has
            // done its job, so the marker is read once more before calling it a
            // failure.
            Ok(Some(status)) if marker.exists() => {
                log::info!("The installer finished ({status})");
                return InstallerStart::Started;
            }
            Ok(Some(status)) => return InstallerStart::Exited(status.code()),
            Ok(None) => {}
            Err(e) => {
                log::warn!("Could not read the installer's state: {e:#}");
                return InstallerStart::Exited(None);
            }
        }
        if instant::Instant::now() >= deadline {
            return InstallerStart::TimedOut;
        }
        std::thread::sleep(INSTALLER_START_POLL);
    }
}

/// Starts the version that is installed now, for an update that did not get as
/// far as replacing it.
fn reopen_installed_version(install_dir: &Path) {
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(e) => {
            log::warn!("Could not find the installed executable to reopen: {e:#}");
            return;
        }
    };
    // This process still holds the single-instance mutex. The flag keeps the
    // new one from handing its launch to this one, which is about to exit.
    let reopened = Command::new(&exe)
        .arg(pterm_cli::finish_update_flag())
        .current_dir(install_dir)
        .spawn();
    if let Err(e) = reopened {
        log::warn!("Could not reopen {}: {e:#}", exe.display());
    }
}

/// The file Setup writes once it reaches the install step of a background
/// update (`/startedmarker=` in the [Code] section of windows-installer.iss).
fn started_marker_path() -> PathBuf {
    std::env::temp_dir().join("pterm_update.started")
}

/// Whose install an update replaces. A per-machine install lives in Program
/// Files and is registered under HKLM, so only an elevated Setup can write it; a
/// per-user one belongs to the current user.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum InstallScope {
    Machine,
    User,
}

/// The `AppId` the installer is built with (`polaris-terminal-terminal-{#ReleaseChannel}`
/// in windows-installer.iss, `-DReleaseChannel=$CHANNEL` in bundle.ps1), which
/// names its uninstall key.
pub(super) fn installer_app_id(channel: Channel) -> String {
    let release_channel = match channel {
        Channel::Stable => "stable",
        Channel::Preview => "preview",
        Channel::Dev => "dev",
        Channel::Integration => "integration",
        Channel::Local => "local",
        Channel::Oss => "oss",
    };
    format!("polaris-terminal-terminal-{release_channel}")
}

/// Whether two Windows directory paths name the same directory, ignoring case
/// and a trailing separator (Inno records `InstallLocation` with one).
fn same_dir(left: &str, right: &str) -> bool {
    let normalize = |path: &str| {
        path.trim_end_matches(['\\', '/'])
            .replace('/', "\\")
            .to_lowercase()
    };
    normalize(left) == normalize(right)
}

/// Which registration owns `install_dir`, given the install directory each
/// hive's uninstall key records. `None` when neither names it, which leaves the
/// choice to Setup, which looks for the previous install itself.
pub(super) fn scope_for(
    install_dir: &Path,
    machine_location: Option<&str>,
    user_location: Option<&str>,
) -> Option<InstallScope> {
    let install_dir = install_dir.to_string_lossy();
    if machine_location.is_some_and(|location| same_dir(location, &install_dir)) {
        Some(InstallScope::Machine)
    } else if user_location.is_some_and(|location| same_dir(location, &install_dir)) {
        Some(InstallScope::User)
    } else {
        None
    }
}

/// The install directory this channel's uninstall key records under `hive`,
/// in either registry view.
fn registered_location(hive: winreg::HKEY, app_id: &str) -> Option<String> {
    use winreg::RegKey;
    use winreg::enums::{KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY};

    let subkey = format!(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{app_id}_is1");
    [KEY_WOW64_64KEY, KEY_WOW64_32KEY]
        .into_iter()
        .find_map(|view| {
            let key = RegKey::predef(hive)
                .open_subkey_with_flags(&subkey, KEY_READ | view)
                .ok()?;
            key.get_value::<String, _>("Inno Setup: App Path")
                .or_else(|_| key.get_value::<String, _>("InstallLocation"))
                .ok()
        })
}

fn install_scope(install_dir: &Path) -> Option<InstallScope> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let app_id = installer_app_id(ChannelState::channel());
    scope_for(
        install_dir,
        registered_location(HKEY_LOCAL_MACHINE, &app_id).as_deref(),
        registered_location(HKEY_CURRENT_USER, &app_id).as_deref(),
    )
}

/// What the installer is run with to update the install in `install_dir`.
/// https://jrsoftware.org/ishelp/index.php?topic=setupcmdline
pub(super) fn installer_args(
    install_dir: &Path,
    scope: Option<InstallScope>,
    started_marker: &Path,
) -> Vec<String> {
    let log_arg = match autoupdate_log_file() {
        Ok(dir) => format!("/LOG={}", dir.display()),
        Err(e) => {
            log::warn!("Failed to determine location for autoupdate logs: {e:#}");
            "/LOG".to_string()
        }
    };

    let mut args = vec![
        // Skip asking the user to confirm.
        "/SP-".to_owned(),
        // No window at all, like Polaris desktop's own updates: no wizard, no
        // progress bar and no message box. The update installs in the background
        // and Polaris Terminal comes back by itself through the [Run] entry.
        "/VERYSILENT".to_owned(),
        "/SUPPRESSMSGBOXES".to_owned(),
        // Do not provide a cancel button on the progress bar page.
        "/NOCANCEL".to_owned(),
        // Indicate that restarting Windows is not necessary.
        "/NORESTART".to_owned(),
        log_arg,
        "/update=1".to_owned(),
        // Do not forcibly kill Polaris Terminal via RestartManager. The installer will wait for
        // Polaris Terminal to exit naturally by polling the single-instance mutex instead.
        "/NOCLOSEAPPLICATIONS".to_owned(),
        format!("/DIR={}", install_dir.display()),
        // Written by Setup once it reaches the install step, so this process
        // knows the update is under way before it exits.
        format!("/startedmarker={}", started_marker.display()),
    ];
    // The installer defaults to a per-user install. Run that way against a
    // per-machine install, Setup stays unelevated in front of a Program Files
    // directory it cannot write. /ALLUSERS makes Setup ask for elevation (UAC);
    // /CURRENTUSER keeps a per-user update from ever asking.
    match scope {
        Some(InstallScope::Machine) => args.push("/ALLUSERS".to_owned()),
        Some(InstallScope::User) => args.push("/CURRENTUSER".to_owned()),
        None => {}
    }
    args
}

fn installer_file_name() -> Result<String> {
    // The open-source channel takes the name from the release it is about to
    // download, so the file asked for and the file checked for are the same
    // string in one place.
    if ChannelState::channel() == Channel::Oss {
        return super::github::installer_asset_name()
            .map(str::to_owned)
            .ok_or_else(|| anyhow!("no installer is published for this platform"));
    }

    let app_name_prefix = app_name_prefix(ChannelState::channel());

    // For example, on arm64 this is PtermSetup-arm64.exe and on x64 this is
    // PtermSetup.exe.
    if cfg!(target_arch = "aarch64") {
        Ok(format!("{app_name_prefix}Setup-arm64.exe"))
    } else if cfg!(target_arch = "x86_64") {
        Ok(format!("{app_name_prefix}Setup.exe"))
    } else {
        Err(anyhow!(
            "Could not construct setup file name for unsupported architecture"
        ))
    }
}

fn app_name_prefix(channel: Channel) -> &'static str {
    match channel {
        Channel::Stable => "Polaris Terminal",
        Channel::Preview => "PolarisTerminalPreview",
        Channel::Local => "polaris-terminal-local",
        Channel::Integration => "integration",
        Channel::Dev => "PolarisTerminalDev",
        Channel::Oss => "polaris-terminal",
    }
}

#[cfg(test)]
#[path = "windows_tests.rs"]
mod tests;
