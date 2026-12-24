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
mod disk_health;
mod docker;
mod gpu;
mod handlers;
mod host_security;
mod http;
mod legs;
mod networks;
mod packages;
mod security;
mod server;
mod ups;

use std::sync::Arc;

use crate::config::Config;
use crate::handlers::AppState;

fn main() {
    let config = Config::from_env();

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

    let state = Arc::new(AppState::new(config, token));
    if let Err(e) = server::run(state) {
        eprintln!("polaris-hostd failed to start: {e}");
        std::process::exit(1);
    }
}
