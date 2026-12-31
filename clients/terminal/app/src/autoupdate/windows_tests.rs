use std::path::Path;

use pterm_core::channel::Channel;

use super::{
    InstallScope, installer_app_id, installer_args, parse_forcekill_exit_code,
    parse_minidump_cleanup_exit_code, quit_installer_args, scope_for,
};

fn log(line: &str) -> Vec<u8> {
    line.to_ascii_lowercase().into_bytes()
}

#[test]
fn parses_typical_failure() {
    // Typical Inno Setup log line for a real taskkill failure (e.g. access denied).
    let contents = log("force-kill failed for dev.exe (exit code: 1)");
    assert_eq!(parse_forcekill_exit_code(&contents), Some(1));
}

#[test]
fn parses_exit_code_128() {
    // Exit code 128 = "no matching process" — the harmless race condition.
    let contents = log("force-kill failed for dev.exe (exit code: 128)");
    assert_eq!(parse_forcekill_exit_code(&contents), Some(128));
}

#[test]
fn parses_exit_code_embedded_in_multiline_log() {
    // The pattern appears after several unrelated log lines.
    let contents = log(
        "[2024-01-01 00:00:00] Polaris Terminal mutex still held after timeout; force-killing remaining processes.\n\
         [2024-01-01 00:00:01] force-kill failed for polaris-terminal.exe (exit code: 5)\n\
         [2024-01-01 00:00:02] Installation complete.",
    );
    assert_eq!(parse_forcekill_exit_code(&contents), Some(5));
}

#[test]
fn returns_none_when_no_forcekill_line() {
    // Log contains no force-kill attempt at all.
    let contents = log("polaris-terminal mutex still held after timeout; proceeding.");
    assert_eq!(parse_forcekill_exit_code(&contents), None);
}

#[test]
fn returns_none_when_forcekill_marker_present_but_no_exit_code() {
    // Malformed log line — marker present but no "exit code:" substring.
    let contents = log("force-kill failed for dev.exe");
    assert_eq!(parse_forcekill_exit_code(&contents), None);
}
#[test]
fn returns_none_when_exit_code_has_no_digits() {
    // Malformed log line — marker present but no parseable integer.
    let contents = log("force-kill failed for dev.exe (exit code: -)");
    assert_eq!(parse_forcekill_exit_code(&contents), None);
}

#[test]
fn parses_signed_minidump_cleanup_exit_code() {
    // PowerShell can report signed HRESULT values for cleanup failures.
    let contents = log("minidump-server cleanup failed (exit code: -2147024891)");
    assert_eq!(
        parse_minidump_cleanup_exit_code(&contents),
        Some(-2147024891)
    );
}

#[test]
fn parses_unsigned_minidump_cleanup_exit_code() {
    let contents = log("minidump-server cleanup failed (exit code: 5)");
    assert_eq!(parse_minidump_cleanup_exit_code(&contents), Some(5));
}

#[test]
fn returns_none_for_empty_log() {
    assert_eq!(parse_forcekill_exit_code(b""), None);
    assert_eq!(parse_minidump_cleanup_exit_code(b""), None);
}

const PROGRAM_FILES_DIR: &str = r"C:\Program Files\PolarisTerminal";
const USER_DIR: &str = r"C:\Users\someone\AppData\Local\Programs\PolarisTerminal";

fn args_for(install_dir: &str, scope: Option<InstallScope>) -> Vec<String> {
    installer_args(
        Path::new(install_dir),
        scope,
        Path::new(r"C:\Temp\pterm_update.started"),
    )
}

#[test]
fn per_machine_install_asks_setup_to_elevate() {
    let args = args_for(PROGRAM_FILES_DIR, Some(InstallScope::Machine));
    assert!(args.contains(&"/ALLUSERS".to_owned()));
    assert!(!args.contains(&"/CURRENTUSER".to_owned()));
    assert!(args.contains(&format!("/DIR={PROGRAM_FILES_DIR}")));
}

#[test]
fn per_user_install_stays_unelevated() {
    let args = args_for(USER_DIR, Some(InstallScope::User));
    assert!(args.contains(&"/CURRENTUSER".to_owned()));
    assert!(!args.contains(&"/ALLUSERS".to_owned()));
    assert!(args.contains(&format!("/DIR={USER_DIR}")));
}

#[test]
fn unknown_scope_leaves_the_mode_to_setup() {
    let args = args_for(PROGRAM_FILES_DIR, None);
    assert!(
        !args
            .iter()
            .any(|arg| arg == "/ALLUSERS" || arg == "/CURRENTUSER")
    );
}

#[test]
fn every_update_runs_silently_and_reports_when_it_starts() {
    let args = args_for(USER_DIR, Some(InstallScope::User));
    for expected in [
        "/SP-",
        "/VERYSILENT",
        "/SUPPRESSMSGBOXES",
        "/NOCANCEL",
        "/NORESTART",
        "/update=1",
        "/NOCLOSEAPPLICATIONS",
    ] {
        assert!(args.contains(&expected.to_owned()), "missing {expected}");
    }
    assert!(args.contains(&r"/startedmarker=C:\Temp\pterm_update.started".to_owned()));
    // "/SILENT" still draws Setup's progress window; an update shows none.
    assert!(
        !args.contains(&"/SILENT".to_owned()),
        "an update must not show a window"
    );
}

#[test]
fn scope_comes_from_the_hive_that_registered_this_directory() {
    // Inno records InstallLocation with a trailing backslash, in whatever case
    // the directory was typed.
    let machine = Some(r"c:\program files\polaristerminal\");
    let user = Some(r"C:\Users\someone\AppData\Local\Programs\PolarisTerminal\");
    assert_eq!(
        scope_for(Path::new(PROGRAM_FILES_DIR), machine, user),
        Some(InstallScope::Machine)
    );
    assert_eq!(
        scope_for(Path::new(USER_DIR), machine, user),
        Some(InstallScope::User)
    );
    assert_eq!(
        scope_for(Path::new(PROGRAM_FILES_DIR), None, Some(PROGRAM_FILES_DIR)),
        Some(InstallScope::User)
    );
}

#[test]
fn scope_is_unknown_when_no_registration_names_the_directory() {
    // A copy run from somewhere else must not borrow another install's mode.
    assert_eq!(
        scope_for(
            Path::new(r"D:\portable\PolarisTerminal"),
            Some(PROGRAM_FILES_DIR),
            Some(USER_DIR)
        ),
        None
    );
    assert_eq!(scope_for(Path::new(PROGRAM_FILES_DIR), None, None), None);
}

#[test]
fn app_id_matches_the_installer_uninstall_key() {
    // windows-installer.iss: AppId=polaris-terminal-terminal-{#ReleaseChannel},
    // and bundle.ps1 passes "oss" for the open-source channel.
    assert_eq!(
        installer_app_id(Channel::Oss),
        "polaris-terminal-terminal-oss"
    );
    assert_eq!(
        installer_app_id(Channel::Dev),
        "polaris-terminal-terminal-dev"
    );
}

#[test]
fn an_update_on_quit_does_not_reopen_the_app_or_ask_for_elevation() {
    let marker = Path::new(r"C:\Temp\pterm_update.started");
    let args = quit_installer_args(
        Path::new(PROGRAM_FILES_DIR),
        Some(InstallScope::User),
        marker,
    )
    .expect("a per-user install updates on quit");
    assert!(args.contains(&"/norelaunch=1".to_owned()));
    assert!(args.contains(&"/VERYSILENT".to_owned()));
    assert_eq!(
        quit_installer_args(
            Path::new(PROGRAM_FILES_DIR),
            Some(InstallScope::Machine),
            marker
        ),
        None
    );
}
