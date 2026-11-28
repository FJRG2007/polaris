use super::*;

#[test]
fn install_line_uses_the_instance_origin() {
    assert_eq!(
        install_command("https://polaris.example.com/", Platform::Unix).as_deref(),
        Some("curl -fsSL 'https://polaris.example.com/cli/install.sh' | sh")
    );
    assert_eq!(
        install_command("https://polaris.example.com:8443", Platform::Windows).as_deref(),
        Some("irm 'https://polaris.example.com:8443/cli/install.ps1' | iex")
    );
}

#[test]
fn install_line_drops_a_path_and_refuses_anything_but_a_plain_origin() {
    assert_eq!(
        install_command("https://polaris.example.com/some/page", Platform::Unix).as_deref(),
        Some("curl -fsSL 'https://polaris.example.com/cli/install.sh' | sh")
    );
    for origin in [
        "",
        "polaris.example.com",
        "file:///etc/passwd",
        "https://user:secret@polaris.example.com",
        "https://polaris.example.com/?x=1",
        "https://polaris.example.com/#x",
        "javascript:alert(1)",
    ] {
        assert_eq!(install_command(origin, Platform::Unix), None, "{origin}");
    }
}

#[test]
fn install_line_never_carries_shell_syntax() {
    let line = install_command("https://exa'mple.com", Platform::Unix);
    assert!(line.is_none_or(|line| line.matches('\'').count() == 2));
}

#[test]
fn finds_the_launchers_the_installers_write() {
    let dir = tempfile::tempdir().unwrap();
    let dirs = vec![dir.path().to_path_buf()];
    assert!(!is_installed_in(&dirs, Platform::Unix));
    assert!(!is_installed_in(&dirs, Platform::Windows));

    std::fs::write(dir.path().join("plr"), "").unwrap();
    assert!(is_installed_in(&dirs, Platform::Unix));
    assert!(!is_installed_in(&dirs, Platform::Windows));

    std::fs::write(dir.path().join("polaris.cmd"), "").unwrap();
    assert!(is_installed_in(&dirs, Platform::Windows));
}

#[test]
fn a_folder_named_like_the_command_is_not_the_command() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("polaris")).unwrap();
    assert!(!is_installed_in(
        &[dir.path().to_path_buf()],
        Platform::Unix
    ));
}

#[test]
fn install_row_is_live_only_when_signed_in_and_missing() {
    let signed_out = install_row(false, None, Platform::Unix);
    assert_eq!(signed_out.label, "Install");
    assert_eq!(signed_out.command, None);
    assert!(signed_out.description.contains("Sign in"));

    let signed_in = install_row(
        false,
        Some("https://polaris.example.com"),
        Platform::Windows,
    );
    assert_eq!(
        signed_in.command.as_deref(),
        Some("irm 'https://polaris.example.com/cli/install.ps1' | iex")
    );

    let unusable = install_row(false, Some("file:///etc/passwd"), Platform::Unix);
    assert_eq!(unusable.command, None);
    assert!(!unusable.description.contains("Sign in to Polaris above"));

    let installed = install_row(true, Some("https://polaris.example.com"), Platform::Unix);
    assert_eq!(installed.label, "Installed");
    assert_eq!(installed.command, None);
}
