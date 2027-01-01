//! Polaris host daemon (`polaris-hostd`).
//!
//! A small, privileged daemon that serves the Polaris hostd HTTP API v1 over a
//! Unix domain socket (with an optional TCP fallback). The dashboard container
//! talks to it to broker host-level operations it cannot perform from inside
//! its sandbox: reading and writing host files, and mounting network shares.
//! Its mere presence is what flips the dashboard from the sandboxed edition to
//! the "full" edition - one image, two behaviors.
//!
//! Design constraints (see the module docs for detail): no HTTP framework, std
//! only plus serde, static-musl friendly, and every input treated as hostile
//! because this process runs effectively as root.

mod addresses;
mod config;
mod deploy;
mod deploy_dirs;
mod dish;
mod disk_health;
mod docker;
mod gpu;
mod guard;
mod handlers;
mod host_security;
mod http;
mod legs;
mod networks;
mod packages;
mod security;
mod server;
mod service_files;
mod session_machine;
mod subnets;
mod ups;

use std::io::Read;
use std::sync::Arc;

use crate::config::Config;
use crate::handlers::AppState;

fn main() {
    let config = Config::from_env();

    // On a server that is not Polaris's own only the overload guard runs, from
    // this same image: no socket is opened and nothing listens.
    if let Some(command) = std::env::args().nth(1) {
        std::process::exit(run_command(&command, &config));
    }

    // A fresh 256-bit bearer token per run: written to the token file for the
    // dashboard to read, required on every request. Rotating on start means a
    // leaked token dies with the daemon.
    let token = security::generate_token();
    if let Err(e) = server::write_token_file(&config.token_file, &token) {
        eprintln!(
            "failed to write token file {}: {e}",
            config.token_file.display()
        );
        std::process::exit(1);
    }

    // Ensure the deploy and volume roots exist. Deploys resolve project paths with
    // `resolve_within`, which canonicalizes the root and therefore fails if it is
    // missing - so without this, every `compose up` returns a 502 ("could not
    // start docker compose"). Best-effort: a failure here surfaces on first use.
    for dir in [&config.deploy_root, &config.volume_root] {
        if let Err(e) = std::fs::create_dir_all(dir) {
            eprintln!("polaris-hostd: could not create {}: {e}", dir.display());
        }
    }

    // Build contexts and uploads staged by a daemon that was stopped midway. Nothing
    // is staged yet in this one, and each has a name of its own, so none is reused.
    for staging in ["_build", "_fs"] {
        let _ = std::fs::remove_dir_all(config.deploy_root.join(staging));
    }

    // Ensure the shared proxy network deployed apps attach to exists. Their compose
    // references it as an external network, so `compose up` fails ("network
    // polaris-proxy declared as external, but could not be found") if it is absent.
    // Idempotent - a second create just reports it already exists, which we ignore.
    let _ = std::process::Command::new("docker")
        .args(["network", "create", "polaris-proxy"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();

    eprintln!(
        "polaris-hostd {} starting (mount_root={}, deploy_root={})",
        env!("CARGO_PKG_VERSION"),
        config.mount_root.display(),
        config.deploy_root.display(),
    );

    let legs_file = config.legs_file();
    std::thread::spawn(move || legs::restore(&legs_file));

    let (guard_dir, engine) = (config.guard_dir.clone(), config.docker_socket.clone());
    std::thread::spawn(move || guard::run(&guard_dir, &engine));

    let state = Arc::new(AppState::new(config, token));
    if let Err(e) = server::run(state) {
        eprintln!("polaris-hostd failed to start: {e}");
        std::process::exit(1);
    }
}

/// `guard` watches the machine until stopped; `guard-status` prints what it last
/// saw and did; `guard-policy` replaces its policy with the one on stdin.
fn run_command(command: &str, config: &Config) -> i32 {
    match command {
        "guard" => {
            guard::run(&config.guard_dir, &config.docker_socket);
            1
        }
        "guard-status" => match guard::read_status(&config.guard_dir) {
            Some(status) => {
                println!("{status}");
                0
            }
            None => 1,
        },
        "guard-policy" => {
            let mut raw = Vec::new();
            // Far more than the longest policy accepted.
            let read = std::io::stdin().take(1024 * 1024).read_to_end(&mut raw);
            let kept = read
                .map_err(|e| e.to_string())
                .and_then(|_| guard::parse_policy(&raw).map_err(ToString::to_string))
                .and_then(|policy| {
                    guard::write_policy(&config.guard_dir, &policy).map_err(|e| e.to_string())
                });
            match kept {
                Ok(()) => 0,
                Err(reason) => {
                    eprintln!("polaris-hostd: {reason}");
                    1
                }
            }
        }
        _ => {
            eprintln!("polaris-hostd: unknown command");
            2
        }
    }
}
