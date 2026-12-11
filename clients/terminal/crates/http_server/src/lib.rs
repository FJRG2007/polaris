use std::net::{SocketAddr, TcpListener};
use std::sync::atomic::{AtomicU16, Ordering};

use pterm_core::channel::{Channel, ChannelState};
use pterm_errors::report_error;
use ptermui_core::{Entity, ModelContext, SingletonEntity};
use tower_http::trace::TraceLayer;

// Upstream (and every fork of it, Rook included) uses 9277-9282, one port per
// channel. Polaris Terminal runs beside them on the same machine, so its own
// range starts clear of theirs.
const PORT_BASE: u16 = 9377;

/// How many ports after the preferred one are tried before the OS is asked for
/// any free port. Covers the other channels of this app being open at once.
const FALLBACK_SPAN: u16 = 16;

/// The port the server actually bound, or 0 while it has not bound one.
static BOUND_PORT: AtomicU16 = AtomicU16::new(0);

/// A singleton model for the small HTTP server that is run by the Polaris Terminal client.
pub struct HttpServer {
    /// The tokio runtime that the HTTP server runs on.
    ///
    /// We use a private runtime only because we don't currently have a shared
    /// tokio runtime.
    ///
    /// TODO(vorporeal): Remove this when we have a shared tokio runtime.
    _runtime: Option<tokio::runtime::Runtime>,
}

impl HttpServer {
    pub fn new(
        routers: impl IntoIterator<Item = axum::Router>,
        _ctx: &mut ModelContext<Self>,
    ) -> Self {
        let runtime = Self::spawn_server(routers)
            .inspect_err(|err| {
                log::warn!("Failed to start local HTTP server: {err:#}");
            })
            .ok();

        Self { _runtime: runtime }
    }

    fn spawn_server(
        routers: impl IntoIterator<Item = axum::Router>,
    ) -> Result<tokio::runtime::Runtime, std::io::Error> {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_io()
            .build()?;

        let mut root = axum::Router::new();
        for router in routers {
            root = root.merge(router);
        }

        // Bind before spawning so the chosen port is known (and recorded)
        // by the time anything asks `port()`.
        let listener = bind_first_free(Self::preferred_port())?;
        let addr = listener.local_addr()?;
        listener.set_nonblocking(true)?;
        BOUND_PORT.store(addr.port(), Ordering::Relaxed);
        log::info!("Local HTTP server listening on {addr}");

        runtime.spawn(async move {
            let listener = match tokio::net::TcpListener::from_std(listener) {
                Ok(listener) => listener,
                Err(err) => {
                    log::error!("Failed to start local HTTP server on {addr}: {err:#}");
                    return;
                }
            };

            if let Err(err) = axum::serve(listener, root.layer(TraceLayer::new_for_http())).await {
                report_error!(
                    anyhow::Error::new(err).context("Local HTTP server exited with error")
                );
            }
        });

        Ok(runtime)
    }

    /// The port the local server listens on: the one it bound if it is
    /// running, otherwise the channel's preferred port.
    pub fn port() -> u16 {
        match BOUND_PORT.load(Ordering::Relaxed) {
            0 => Self::preferred_port(),
            port => port,
        }
    }

    fn preferred_port() -> u16 {
        match ChannelState::channel() {
            Channel::Stable => PORT_BASE,
            Channel::Preview => PORT_BASE + 1,
            Channel::Dev => PORT_BASE + 2,
            Channel::Local => PORT_BASE + 3,
            Channel::Integration => PORT_BASE + 4,
            Channel::Oss => PORT_BASE + 5,
        }
    }
}

/// Binds 127.0.0.1 on `preferred`, or on the first free port after it, or on
/// any port the OS hands out. Another app holding the preferred port (Warp,
/// Rook, a second channel of this one) must never leave the server off.
fn bind_first_free(preferred: u16) -> std::io::Result<TcpListener> {
    let mut last_err = None;
    for offset in 0..=FALLBACK_SPAN {
        let Some(port) = preferred.checked_add(offset) else {
            break;
        };
        match TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port))) {
            Ok(listener) => return Ok(listener),
            Err(err) => {
                if offset == 0 {
                    log::warn!(
                        "Local HTTP server port {port} is taken ({err}); trying the next ones"
                    );
                }
                last_err = Some(err);
            }
        }
    }
    TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).map_err(|err| {
        log::error!("Failed to bind local HTTP server on any port: {err:#}");
        last_err.unwrap_or(err)
    })
}

impl Entity for HttpServer {
    type Event = ();
}

impl SingletonEntity for HttpServer {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_taken_port_falls_back_to_the_next_free_one() {
        // Hold a port the way another app would, then ask for it.
        let held = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).unwrap();
        let taken = held.local_addr().unwrap().port();

        let listener = bind_first_free(taken).unwrap();
        let addr = listener.local_addr().unwrap();

        assert_ne!(addr.port(), taken);
        assert!(addr.ip().is_loopback());
        // Another process may hold the ports right after it too, in which
        // case the OS picks one; either way the server is listening.
        drop(held);
    }

    #[test]
    fn range_stays_clear_of_upstream_ports() {
        let upstream = 9277..=9282;
        assert!(!upstream.contains(&PORT_BASE));
        assert!(!upstream.contains(&(PORT_BASE + 5 + FALLBACK_SPAN)));
    }
}
