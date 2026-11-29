//! The Polaris command-line tool (`plr`, also `polaris`) as the terminal sees
//! it: whether this computer has it, and the line that installs it from the
//! signed-in instance (docs/terminal-integration.md, "CLI integration").

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The names the CLI's installers put on `PATH`.
const COMMAND_NAMES: [&str; 2] = ["plr", "polaris"];

/// How the install line has to be run: Windows needs PowerShell, every other
/// platform any POSIX shell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Platform {
    Windows,
    Unix,
}

impl Platform {
    pub fn current() -> Self {
        if cfg!(windows) {
            Platform::Windows
        } else {
            Platform::Unix
        }
    }

    /// The shell a new tab has to start for the install line, or `None` for
    /// the user's default one.
    pub fn install_shell(self) -> Option<&'static str> {
        match self {
            Platform::Windows => Some("powershell"),
            Platform::Unix => None,
        }
    }
}

/// The instance's own install line for `origin`, e.g.
/// `curl -fsSL 'https://polaris.example.com/cli/install.sh' | sh`.
///
/// `origin` comes from secure storage, so it is parsed again and only an
/// `http`/`https` origin with no credentials, query or fragment is accepted;
/// what goes into the line is the origin the parser printed, which holds no
/// quote or space a shell could act on.
pub fn install_command(origin: &str, platform: Platform) -> Option<String> {
    let url = url::Url::parse(origin.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let origin = url.origin().ascii_serialization();
    if origin.contains(['\'', '"', ' ', '`', '$', ';', '&', '|']) {
        return None;
    }
    Some(match platform {
        Platform::Windows => format!("irm '{origin}/cli/install.ps1' | iex"),
        Platform::Unix => format!("curl -fsSL '{origin}/cli/install.sh' | sh"),
    })
}

/// What the Polaris CLI row in Settings > Account shows: the button label, the
/// line under it and, when the button is live, the install line it runs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstallRow {
    pub label: &'static str,
    pub description: &'static str,
    pub command: Option<String>,
}

/// The row for a computer that does (`installed`) or does not have the CLI,
/// signed in to `origin` or not.
pub fn install_row(installed: bool, origin: Option<&str>, platform: Platform) -> InstallRow {
    if installed {
        return InstallRow {
            label: "Installed",
            description: "Run plr in any terminal to reach your Polaris.",
            command: None,
        };
    }
    match origin.and_then(|origin| install_command(origin, platform)) {
        Some(command) => InstallRow {
            label: "Install",
            description: "Installs plr from your Polaris in a new tab. It needs Node 20 or newer, and says so if it is missing.",
            command: Some(command),
        },
        None if origin.is_some() => InstallRow {
            label: "Install",
            description: "This Polaris address is not one plr can be installed from. Sign in again with the address you open Polaris at.",
            command: None,
        },
        None => InstallRow {
            label: "Install",
            description: "Sign in to Polaris above to install plr from it.",
            command: None,
        },
    }
}

/// Whether `plr` or `polaris` is on this process's `PATH`, or in the folder
/// the installer uses (a terminal started before the install does not see the
/// `PATH` entry the installer added).
pub fn is_installed() -> bool {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    dirs.extend(install_dir());
    is_installed_in(&dirs, Platform::current())
}

/// The folder `install.sh` / `install.ps1` put the launchers in.
fn install_dir() -> Option<PathBuf> {
    match Platform::current() {
        Platform::Windows => std::env::var_os("LOCALAPPDATA")
            .map(|dir| PathBuf::from(dir).join("Programs").join("polaris-cli")),
        Platform::Unix => dirs::home_dir().map(|home| home.join(".local").join("bin")),
    }
}

pub(crate) fn is_installed_in(dirs: &[PathBuf], platform: Platform) -> bool {
    dirs.iter().any(|dir| {
        COMMAND_NAMES.iter().any(|name| {
            candidates(dir, name, platform)
                .iter()
                .any(|path| path.is_file())
        })
    })
}

fn candidates(dir: &Path, name: &str, platform: Platform) -> Vec<PathBuf> {
    match platform {
        Platform::Windows => ["cmd", "exe", "ps1"]
            .iter()
            .map(|extension| {
                let mut file = OsString::from(name);
                file.push(".");
                file.push(extension);
                dir.join(file)
            })
            .collect(),
        Platform::Unix => vec![dir.join(name)],
    }
}

#[cfg(test)]
#[path = "polaris_cli_tests.rs"]
mod tests;
