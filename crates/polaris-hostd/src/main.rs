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
mod build_room;
mod config;
mod copies;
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
mod subnets;
mod timetable;
mod ups;

use std::io::Read;
use std::path::Path;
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

/// Where a server's edge watches for its configuration, as the guard sees it.
const EDGE_DIR: &str = "/dynamic";

/// `guard` watches the machine until stopped; `guard-status` prints what it last
/// saw and did; `guard-policy` replaces its policy with the one on stdin. It also runs
/// the services' scheduled commands: `timetable` replaces what is due with what is on
/// stdin, `timetable-read` prints the runs kept, and `timetable-done` lets go of some.
/// And it keeps the number of copies of each service: `copies` replaces which ones and
/// within what range, `copies-read` prints how many there are and what changed, and
/// `copies-done` lets go of the changes up to one.
fn run_command(command: &str, config: &Config) -> i32 {
    match command {
        "guard" => {
            #[cfg(unix)]
            {
                let (dir, engine) = (config.guard_dir.clone(), config.docker_socket.clone());
                std::thread::spawn(move || timetable::run(&dir, &engine));
                let (dir, engine) = (config.guard_dir.clone(), config.docker_socket.clone());
                std::thread::spawn(move || copies::run(&dir, &engine, Path::new(EDGE_DIR)));
            }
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
        "guard-policy" => take_input(1024 * 1024, |raw| {
            let policy = guard::parse_policy(raw)?;
            guard::write_policy(&config.guard_dir, &policy).map_err(|e| e.to_string())
        }),
        "timetable" => take_input(64 * 1024 * 1024, |raw| {
            let table = timetable::parse(raw)?;
            timetable::write(&config.guard_dir, &table).map_err(|e| e.to_string())
        }),
        "timetable-read" => {
            println!("{}", timetable::collect(&config.guard_dir));
            0
        }
        "timetable-done" => take_input(1024 * 1024, |raw| {
            Ok(timetable::collected(&config.guard_dir, raw)?)
        }),
        "copies" => take_input(16 * 1024 * 1024, |raw| {
            let table = copies::parse(raw)?;
            copies::write(&config.guard_dir, &table).map_err(|e| e.to_string())
        }),
        "copies-read" => {
            let edge = Path::new(EDGE_DIR);
            println!("{}", copies::collect(&config.guard_dir, edge));
            0
        }
        "copies-done" => take_input(1024, |raw| Ok(copies::collected(&config.guard_dir, raw)?)),
        _ => {
            eprintln!("polaris-hostd: unknown command");
            2
        }
    }
}

/// Hand what is on stdin to `take`, and say why when it is refused. `most` is far more
/// than the longest input accepted; one cut there is not valid any more.
fn take_input(most: u64, take: impl FnOnce(&[u8]) -> Result<(), String>) -> i32 {
    let mut raw = Vec::new();
    let read = std::io::stdin().take(most).read_to_end(&mut raw);
    match read.map_err(|e| e.to_string()).and_then(|_| take(&raw)) {
        Ok(()) => 0,
        Err(reason) => {
            eprintln!("polaris-hostd: {reason}");
            1
        }
    }
}
