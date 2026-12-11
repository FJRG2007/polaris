mod collector;
mod context;
pub mod context_provider;
mod events;
mod macros;
pub mod rudder_message;
pub mod secret_redaction;

use std::fs::File;
#[cfg(not(target_family = "wasm"))]
use std::fs::OpenOptions;
use std::future::Future;
use std::path::{Path, PathBuf};

use anyhow::Result;
pub use collector::*;
pub use context::telemetry_context;
pub use events::*;
use futures::FutureExt;
use pterm_errors::report_error;
use ptermui::telemetry::Event;

use crate::ChannelState;
use crate::auth::UserUid;
use crate::features::FeatureFlag;
use crate::server::telemetry_ext::TelemetryExt;
use crate::settings::PrivacySettingsSnapshot;

/// Filename for file where telemetry events are written on app quit.
const RUDDER_TELEMETRY_EVENTS_FILE_NAME: &str = "rudder_telemetry_events.json";

/// Filepath where the Rudder events should be written on app quit.
fn rudder_event_file_path() -> PathBuf {
    pterm_core::paths::secure_state_dir()
        .unwrap_or_else(pterm_core::paths::state_dir)
        .join(RUDDER_TELEMETRY_EVENTS_FILE_NAME)
}

/// Removes all telemetry events from the app telemetry event queue.
pub fn clear_event_queue() {
    let _ = ptermui::telemetry::flush_events();
}

pub struct TelemetryApi;

impl Default for TelemetryApi {
    fn default() -> Self {
        Self::new()
    }
}

impl TelemetryApi {
    pub fn new() -> Self {
        Self
    }

    // Empties the global telemetry queue. Polaris Terminal sends events to no
    // analytics service: they reach, at most, the local log file that
    // `SendTelemetryToFile` turns on. Returns the number of events flushed.
    pub async fn flush_events(&self, settings_snapshot: PrivacySettingsSnapshot) -> Result<usize> {
        let events = ptermui::telemetry::flush_events();
        let event_count = events.len();

        #[cfg(not(target_family = "wasm"))]
        if FeatureFlag::SendTelemetryToFile.is_enabled()
            && !settings_snapshot.should_disable_telemetry()
        {
            self.persist_events_to_telemetry_log_file(events)?;
        }
        #[cfg(target_family = "wasm")]
        let _ = (events, settings_snapshot);

        Ok(event_count)
    }

    /// Deletes events an earlier build wrote to `path` on quit, to send on the
    /// next launch. Nothing sends them any more, so they are not kept.
    pub async fn flush_persisted_events_to_rudder(
        &self,
        path: &Path,
        _settings_snapshot: PrivacySettingsSnapshot,
    ) -> Result<()> {
        if path.exists() {
            std::fs::remove_file(path)?;
        }
        Ok(())
    }

    /// Writes the last `max_event_count` events into disk. This is useful for persisting events
    /// where we can't make a network call to Rudder (such as when the app quits). To flush these
    /// events to Rudder, call `flush_events_to_rudder_from_disk`.
    pub fn flush_and_persist_events(
        &self,
        max_event_count: usize,
        settings_snapshot: PrivacySettingsSnapshot,
    ) -> Result<()> {
        self.flush_and_persist_events_at_path(
            max_event_count,
            settings_snapshot,
            rudder_event_file_path(),
        )
    }

    fn flush_and_persist_events_at_path(
        &self,
        max_event_count: usize,
        settings_snapshot: PrivacySettingsSnapshot,
        path: impl AsRef<Path>,
    ) -> Result<()> {
        if settings_snapshot.should_disable_telemetry() {
            log::info!("Not writing queued events to disk because telemetry is disabled.");
            return Result::Ok(());
        }
        log::info!("Writing queued events to disk because telemetry is enabled.");

        let file = File::create(path)?;

        let events = ptermui::telemetry::flush_events();
        if events.len() > max_event_count {
            report_error!("More telemetry events in queue than the limit to persist")
        }

        self.persist_events_at_path(&file, max_event_count, events)?;

        Ok(())
    }

    fn persist_events_at_path(
        &self,
        file: &File,
        max_event_count: usize,
        events: Vec<Event>,
    ) -> Result<()> {
        let rudder_events_to_persist: Vec<_> = events
            .into_iter()
            .rev()
            .take(max_event_count)
            .map(TelemetryExt::to_rudder_batch_message)
            .filter_map(|message| (!message.contains_ugc).then_some(message.message))
            .collect();
        serde_json::to_writer(file, &rudder_events_to_persist)?;
        Ok(())
    }

    #[cfg(not(target_family = "wasm"))]
    fn persist_events_to_telemetry_log_file(&self, events: Vec<Event>) -> Result<()> {
        let log_directory = pterm_logging::log_directory()?;
        let telemetry_file_path = log_directory.join(&*ChannelState::telemetry_file_name());

        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&telemetry_file_path)?;

        self.persist_events_at_path(&file, events.len(), events)
    }

    /// Records a `TelemetryEvent`: in the local log file when `SendTelemetryToFile`
    /// is on, nowhere else.
    pub async fn send_telemetry_event(
        &self,
        user_id: Option<UserUid>,
        anonymous_id: String,
        event: impl pterm_core::telemetry::TelemetryEvent,
        settings_snapshot: PrivacySettingsSnapshot,
    ) -> Result<()> {
        let event = ptermui::telemetry::create_event(
            user_id.map(|uid| uid.as_string()),
            anonymous_id,
            event.name().into(),
            event.payload(),
            event.contains_ugc(),
            ptermui::time::get_current_time(),
        );

        self.send_telemetry_event_internal(event, settings_snapshot)
            .await
    }

    /// Internal implementation for sending telemetry events. This reduces code size, since
    // we:
    // 1. Return a boxed future, so calling `async` functions don't need to inline this one.
    // 2. Don't have to monomorphize for each telemetry event implementation.
    fn send_telemetry_event_internal(
        &self,
        event: Event,
        settings_snapshot: PrivacySettingsSnapshot,
    ) -> impl Future<Output = Result<()>> + '_ {
        let work = async move {
            if settings_snapshot.should_disable_telemetry() {
                log::info!("Not sending telemetry event because telemetry is disabled.");
                return Result::Ok(());
            }

            #[cfg(not(target_family = "wasm"))]
            if FeatureFlag::SendTelemetryToFile.is_enabled() {
                self.persist_events_to_telemetry_log_file(vec![event])?;
            }

            #[cfg(target_family = "wasm")]
            let _ = event;
            Result::Ok(())
        };

        // On WASM the work future is non-Send (the executor is single-threaded); on
        // all other platforms it must be Send to run on the background executor.
        cfg_if::cfg_if! {
            if #[cfg(target_family = "wasm")] {
                work.boxed_local()
            } else {
                work.boxed()
            }
        }
    }
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
