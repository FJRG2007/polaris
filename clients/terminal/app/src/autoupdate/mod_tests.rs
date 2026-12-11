use chrono::{Local, TimeZone};
use pterm_core::execution_mode::{AppExecutionMode, ExecutionMode};
use ptermui::{App, ModelHandle, ReadModel, UpdateModel};

use super::*;
use crate::auth::{AuthManager, AuthStateProvider};
use crate::server::server_api::ServerApiProvider;
use crate::server::telemetry::context_provider::AppTelemetryContextProvider;

// `ChannelState::set_app_version` writes one process-wide value, and the test
// harness runs tests on parallel threads, so every test that sets it and then
// reads it back through `should_update` is `serial(app_version)`. Without that,
// `test_should_update` setting it to `None` or to the target version made the
// download tests fail on almost every parallel run.

fn initialize_app(app: &mut App) -> ModelHandle<AutoupdateState> {
    let server_api_provider = app.add_singleton_model(|_| ServerApiProvider::new_for_test());
    app.add_singleton_model(|_| AuthStateProvider::new_for_test());
    app.add_singleton_model(AppTelemetryContextProvider::new_context_provider);
    app.add_singleton_model(AuthManager::new_for_test);

    let server_api = app.read_model(&server_api_provider, |server_api_provider, _| {
        server_api_provider.get()
    });

    app.add_model(|_| AutoupdateState::new(server_api))
}

#[test]
fn test_queueing_behavior() {
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::App, false, ctx));
        let autoupdate_state = initialize_app(&mut app);

        app.update_model(&autoupdate_state, |autoupdate, ctx| {
            // Simulate post-onboarding state so the polling_started gate doesn't interfere.
            autoupdate.polling_started = true;
            assert_eq!(autoupdate.get_next_request(ctx), None);
            autoupdate.request_queue.push_back(RequestType::DailyCheck);
            assert_eq!(autoupdate.request_queue.len(), 1);

            autoupdate.stage = AutoupdateStage::DownloadingUpdate;
            assert_eq!(autoupdate.get_next_request(ctx), None);
            assert_eq!(autoupdate.request_queue.len(), 1);

            autoupdate.stage = AutoupdateStage::NoUpdateAvailable;
            assert_eq!(
                autoupdate.get_next_request(ctx),
                Some(RequestType::DailyCheck)
            );
            assert_eq!(autoupdate.request_queue.len(), 0);

            autoupdate.request_queue.push_back(RequestType::Poll);
            autoupdate.request_queue.push_back(RequestType::DailyCheck);
            autoupdate.request_queue.push_back(RequestType::ManualCheck);
            assert_eq!(autoupdate.request_queue.len(), 3);
            assert_eq!(autoupdate.get_next_request(ctx), Some(RequestType::Poll));
            autoupdate.stage = AutoupdateStage::CheckingForUpdate;
            assert_eq!(autoupdate.get_next_request(ctx), None);
            assert_eq!(autoupdate.request_queue.len(), 2);
            autoupdate.stage = AutoupdateStage::NoUpdateAvailable;
            assert_eq!(
                autoupdate.get_next_request(ctx),
                Some(RequestType::DailyCheck)
            );
            assert_eq!(
                autoupdate.get_next_request(ctx),
                Some(RequestType::ManualCheck)
            );
            assert_eq!(autoupdate.request_queue.len(), 0);
        });
    });
}

#[test]
fn test_queue_behavior_sdk_mode() {
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::Sdk, false, ctx));
        let autoupdate_state = initialize_app(&mut app);

        app.update_model(&autoupdate_state, |autoupdate, ctx| {
            // Set polling_started so the onboarding gate doesn't mask SDK-mode filtering logic.
            autoupdate.polling_started = true;
            assert_eq!(autoupdate.get_next_request(ctx), None);
            autoupdate.request_queue.push_back(RequestType::DailyCheck);
            assert_eq!(autoupdate.request_queue.len(), 1);

            // The daily check should be ignored in SDK mode.
            assert_eq!(autoupdate.get_next_request(ctx), None);

            // Polling should be ignored in SDK mode.
            autoupdate.request_queue.push_back(RequestType::Poll);
            assert_eq!(autoupdate.request_queue.len(), 1);
            assert_eq!(autoupdate.get_next_request(ctx), None);

            // Manual checks should not be ignored in SDK mode.
            autoupdate.request_queue.push_back(RequestType::ManualCheck);
            assert_eq!(autoupdate.request_queue.len(), 1);
            assert_eq!(
                autoupdate.get_next_request(ctx),
                Some(RequestType::ManualCheck)
            );

            // If there are ignored requests, the queue skips to the next non-ignored request.
            autoupdate.request_queue.push_back(RequestType::Poll);
            autoupdate.request_queue.push_back(RequestType::Poll);
            autoupdate.request_queue.push_back(RequestType::DailyCheck);
            autoupdate.request_queue.push_back(RequestType::ManualCheck);
            assert_eq!(autoupdate.request_queue.len(), 4);
            assert_eq!(
                autoupdate.get_next_request(ctx),
                Some(RequestType::ManualCheck)
            );
            assert_eq!(autoupdate.request_queue.len(), 0);
        });
    });
}

/// In SDK (CLI) mode, `poll_for_update` must not cause any actual update check to run.
/// Poll and DailyCheck requests are discarded by `get_next_request` so that the autoupdate
/// state machine stays at `NoUpdateAvailable`. This ensures the CLI never kicks off a
/// background update-check loop.
#[test]
fn test_cli_sdk_mode_prevents_autoupdate_polling() {
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::Sdk, false, ctx));
        let autoupdate_state = initialize_app(&mut app);

        app.update_model(&autoupdate_state, |autoupdate, ctx| {
            // Set polling_started so the onboarding gate doesn't interfere with
            // SDK-mode filtering, which is what this test exercises.
            autoupdate.polling_started = true;
            // Simulate what the autoupdate poll loop would do: call poll_for_update.
            // In SDK mode, the Poll request enqueued by poll_for_update must be discarded
            // immediately without initiating a check (stage stays NoUpdateAvailable).
            autoupdate.poll_for_update(ctx);
            assert!(
                matches!(autoupdate.stage, AutoupdateStage::NoUpdateAvailable),
                "Stage must not advance to CheckingForUpdate in SDK mode"
            );
            assert_eq!(
                autoupdate.request_queue.len(),
                0,
                "Poll request must be discarded, not left in the queue"
            );

            // DailyCheck requests must also be discarded.
            autoupdate.request_queue.push_back(RequestType::DailyCheck);
            autoupdate.try_execute_request(ctx);
            assert!(
                matches!(autoupdate.stage, AutoupdateStage::NoUpdateAvailable),
                "DailyCheck must not trigger a check in SDK mode"
            );
            assert_eq!(autoupdate.request_queue.len(), 0);
        });
    });
}

/// Some user interactions like focusing/activating the app may trigger an update check
/// if the daily check hasn't been performed today. The daily check runs regardless of
/// login state so the server can track retention for anonymous users.
#[test]
fn test_user_usage_triggered_daily_check() {
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::App, false, ctx));
        let autoupdate_state = initialize_app(&mut app);
        let some_date = NaiveDate::from_ymd_opt(1991, 8, 22).unwrap();

        app.update_model(&autoupdate_state, |autoupdate, _| {
            assert!(
                autoupdate.should_make_daily_request(RequestType::DailyCheck, &some_date, true),
                "do daily check regardless of login state"
            );

            // same date with arbitrary time
            set_last_successful_daily_update_check(autoupdate, 1991, 8, 22, 4, 24, 19);
            assert!(
                !autoupdate.should_make_daily_request(RequestType::DailyCheck, &some_date, true),
                "don't do daily check again on same day"
            );
            assert!(
                autoupdate.should_make_daily_request(
                    RequestType::DailyCheck,
                    &NaiveDate::from_ymd_opt(1991, 8, 23).unwrap(),
                    false
                ),
                "do daily check on next day"
            );
        });
    });
}

#[test]
fn test_polling_triggered_daily_check() {
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::App, false, ctx));
        let autoupdate_state = initialize_app(&mut app);
        let some_date = NaiveDate::from_ymd_opt(1991, 8, 22).unwrap();

        app.update_model(&autoupdate_state, |autoupdate, _| {
            assert!(
                !autoupdate.should_make_daily_request(RequestType::Poll, &some_date, false),
                "don't do daily check on poll without focus"
            );

            assert!(
                autoupdate.should_make_daily_request(RequestType::Poll, &some_date, true),
                "do daily check on poll with focus"
            );

            // same date with arbitrary time
            set_last_successful_daily_update_check(autoupdate, 1991, 8, 22, 23, 57, 22);
            assert!(
                !autoupdate.should_make_daily_request(RequestType::Poll, &some_date, true),
                "don't do daily check on same day"
            );
            assert!(
                autoupdate.should_make_daily_request(
                    RequestType::Poll,
                    &NaiveDate::from_ymd_opt(1991, 8, 23).unwrap(),
                    true
                ),
                "do daily check on next day"
            );
        });
    });
}

#[test]
fn test_manually_triggered_daily_check() {
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::App, false, ctx));
        let autoupdate_state = initialize_app(&mut app);
        let some_date = NaiveDate::from_ymd_opt(1991, 8, 22).unwrap();

        app.update_model(&autoupdate_state, |autoupdate, _| {
            assert!(
                autoupdate.should_make_daily_request(RequestType::ManualCheck, &some_date, true),
                "do daily check regardless of login state"
            );

            // same date with arbitrary time
            set_last_successful_daily_update_check(autoupdate, 1991, 8, 22, 1, 31, 53);
            assert!(
                !autoupdate.should_make_daily_request(RequestType::ManualCheck, &some_date, true),
                "don't do daily check on same day"
            );
            assert!(
                autoupdate.should_make_daily_request(
                    RequestType::ManualCheck,
                    &NaiveDate::from_ymd_opt(1991, 8, 23).unwrap(),
                    true
                ),
                "do daily check on next day"
            );
        });
    });
}

/// Helper function to assign a DateTime in EST
fn set_last_successful_daily_update_check(
    autoupdate_state: &mut AutoupdateState,
    year: i32,
    month: u32,
    day: u32,
    hour: u32,
    min: u32,
    sec: u32,
) {
    let local = Local
        .from_local_datetime(
            &NaiveDate::from_ymd_opt(year, month, day)
                .unwrap()
                .and_hms_opt(hour, min, sec)
                .unwrap(),
        )
        .unwrap();
    autoupdate_state.last_successful_daily_update_check = Some(local.with_timezone(local.offset()));
}

fn make_version_info(version_string: impl Into<String>, is_rollback: bool) -> VersionInfo {
    VersionInfo {
        version: version_string.into(),
        update_by: None,
        soft_cutoff: None,
        last_prominent_update: None,
        is_rollback: Some(is_rollback),
        version_for_new_users: None,
        cli_version: None,
        tui_version: None,
    }
}

/// When a download fails, `downloaded_update` must stay None so the next poll retries.
/// This is the state-machine behavior underlying a disk-space issue where,
/// without cleanup, every failed download retry would leave lots of failed artifacts behind,
/// eventually filling the user's cache directory.
#[test]
#[serial_test::serial(app_version)]
fn test_download_failure_allows_retry() {
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::App, false, ctx));
        let autoupdate_state = initialize_app(&mut app);

        app.update_model(&autoupdate_state, |autoupdate, ctx| {
            ChannelState::set_app_version(Some("v0.2023.05.15.08.04.stable_01"));
            let target_version = "v0.2023.05.15.08.04.stable_02";

            autoupdate.on_download_update_complete(
                RequestType::Poll,
                make_version_info(target_version, false),
                "failed_id".to_string(),
                Err(anyhow!("simulated download failure")),
                ctx,
            );

            // After failure: downloaded_update must remain None.
            assert!(
                autoupdate.downloaded_update.is_none(),
                "downloaded_update should not be set after a failed download"
            );
            // The version is out, whether or not this download worked: Settings
            // offers the release page instead of "Up to date" (BUG-0248).
            assert_eq!(
                autoupdate.stage,
                AutoupdateStage::UnableToUpdateToNewVersion {
                    new_version: make_version_info(target_version, false)
                },
                "a failed download must not read as up to date"
            );

            // The next should_update call must return CanDownload (allowing retry).
            let version = make_version_info(target_version, false);
            let result = autoupdate.should_update(version, "retry_id".to_string());
            assert!(
                matches!(result, UpdateReady::CanDownload { .. }),
                "Should allow retry download after failure"
            );
        });
    });
}

/// After a successful download, `downloaded_update` is set and subsequent `should_update`
/// calls return `UpdateReady::Yes` — preventing re-downloads on the next poll.
#[test]
#[serial_test::serial(app_version)]
fn test_successful_download_prevents_redownload() {
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::App, false, ctx));
        let autoupdate_state = initialize_app(&mut app);

        app.update_model(&autoupdate_state, |autoupdate, ctx| {
            ChannelState::set_app_version(Some("v0.2023.05.15.08.04.stable_01"));
            let target_version = "v0.2023.05.15.08.04.stable_02";

            autoupdate.on_download_update_complete(
                RequestType::Poll,
                make_version_info(target_version, false),
                "success_id".to_string(),
                Ok(DownloadReady::Yes),
                ctx,
            );

            // After success: downloaded_update must be set.
            let download = autoupdate
                .downloaded_update
                .as_ref()
                .expect("downloaded_update should be set after successful download");
            assert_eq!(download.version.version, target_version);
            assert_eq!(download.update_id, "success_id");
            assert!(
                matches!(autoupdate.stage, AutoupdateStage::UpdateReady { .. }),
                "Stage should be UpdateReady after successful download"
            );

            // The next should_update call must return Yes, NOT CanDownload.
            let version = make_version_info(target_version, false);
            let result = autoupdate.should_update(version, "another_id".to_string());
            match result {
                UpdateReady::Yes { update_id, .. } => {
                    assert_eq!(
                        update_id, "success_id",
                        "Should reuse the existing update_id, not trigger a new download"
                    );
                }
                other => panic!(
                    "Expected UpdateReady::Yes but got {other:?} — this would cause re-downloading!"
                ),
            }
        });
    });
}

/// After a successful download of v2, if a download of v3 fails, `downloaded_update`
/// must still point to v2. This is the state-machine invariant that enables the filesystem
/// fix: `download_new_update` captures `last_successful_update_id` from `downloaded_update`,
/// so failure cleanup preserves the old download's directory on disk.
#[test]
#[serial_test::serial(app_version)]
fn test_failed_download_preserves_previous_successful_download() {
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::App, false, ctx));
        let autoupdate_state = initialize_app(&mut app);

        app.update_model(&autoupdate_state, |autoupdate, ctx| {
            ChannelState::set_app_version(Some("v0.2023.05.15.08.04.stable_01"));
            let v2 = "v0.2023.05.15.08.04.stable_02";
            let v3 = "v0.2023.05.15.08.04.stable_03";

            // Successful download of v2.
            autoupdate.on_download_update_complete(
                RequestType::Poll,
                make_version_info(v2, false),
                "id_v2".to_string(),
                Ok(DownloadReady::Yes),
                ctx,
            );
            assert_eq!(
                autoupdate.downloaded_update.as_ref().unwrap().update_id,
                "id_v2"
            );
            assert!(matches!(
                autoupdate.stage,
                AutoupdateStage::UpdateReady { .. }
            ));

            // Failed download of v3.
            autoupdate.on_download_update_complete(
                RequestType::Poll,
                make_version_info(v3, false),
                "id_v3_fail".to_string(),
                Err(anyhow!("simulated network failure")),
                ctx,
            );

            // v2 download must be preserved.
            let download = autoupdate
                .downloaded_update
                .as_ref()
                .expect("downloaded_update should still reference the v2 download");
            assert_eq!(download.version.version, v2);
            assert_eq!(download.update_id, "id_v2");
            assert!(matches!(
                autoupdate.stage,
                AutoupdateStage::UnableToUpdateToNewVersion { .. }
            ));

            // Re-checking for v2 should return Yes (already downloaded).
            let result =
                autoupdate.should_update(make_version_info(v2, false), "check_v2".to_string());
            assert!(
                matches!(result, UpdateReady::Yes { ref update_id, .. } if update_id == "id_v2"),
                "should_update for the preserved v2 should return Yes with the original update_id"
            );

            // Checking for v3 should return CanDownload (retry).
            let result =
                autoupdate.should_update(make_version_info(v3, false), "check_v3".to_string());
            assert!(
                matches!(result, UpdateReady::CanDownload { .. }),
                "should_update for v3 should allow a retry download"
            );
        });
    });
}

/// Full cycle: success → failure (preserves) → retry success (replaces).
/// Verifies that after a failed download preserves an earlier success, a subsequent
/// successful download correctly replaces it.
#[test]
#[serial_test::serial(app_version)]
fn test_successful_download_after_failure_replaces_preserved_download() {
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::App, false, ctx));
        let autoupdate_state = initialize_app(&mut app);

        app.update_model(&autoupdate_state, |autoupdate, ctx| {
            ChannelState::set_app_version(Some("v0.2023.05.15.08.04.stable_01"));
            let v2 = "v0.2023.05.15.08.04.stable_02";
            let v3 = "v0.2023.05.15.08.04.stable_03";

            // Step 1: Successful download of v2.
            autoupdate.on_download_update_complete(
                RequestType::Poll,
                make_version_info(v2, false),
                "id_v2".to_string(),
                Ok(DownloadReady::Yes),
                ctx,
            );
            assert_eq!(autoupdate.downloaded_update.as_ref().unwrap().update_id, "id_v2");

            // Step 2: Failed download of v3 — v2 preserved.
            autoupdate.on_download_update_complete(
                RequestType::Poll,
                make_version_info(v3, false),
                "id_v3_fail".to_string(),
                Err(anyhow!("network error")),
                ctx,
            );
            assert_eq!(autoupdate.downloaded_update.as_ref().unwrap().update_id, "id_v2");

            // Step 3: Retry v3 succeeds — replaces v2.
            autoupdate.on_download_update_complete(
                RequestType::Poll,
                make_version_info(v3, false),
                "id_v3_success".to_string(),
                Ok(DownloadReady::Yes),
                ctx,
            );
            let download = autoupdate.downloaded_update.as_ref().unwrap();
            assert_eq!(download.version.version, v3);
            assert_eq!(download.update_id, "id_v3_success");
            assert!(matches!(autoupdate.stage, AutoupdateStage::UpdateReady { .. }));

            // v3 is now the downloaded version.
            let result = autoupdate.should_update(make_version_info(v3, false), "check".to_string());
            assert!(
                matches!(result, UpdateReady::Yes { ref update_id, .. } if update_id == "id_v3_success"),
                "should_update for v3 should return Yes with the new update_id"
            );
        });
    });
}

#[test]
#[serial_test::serial(app_version)]
fn test_should_update() {
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::App, false, ctx));
        let autoupdate_state = initialize_app(&mut app);

        app.update_model(&autoupdate_state, |autoupdate, _| {
            // Test 1: No version tag set
            ChannelState::set_app_version(None);
            let version = make_version_info(
                "v0.2023.05.15.08.04.stable_01",
                false, /* is_rollback */
            );

            let result = autoupdate.should_update(version, "update1".to_string());
            assert!(
                matches!(result, UpdateReady::No),
                "Should not update when no version tag is set"
            );

            // Test 2: Already up to date
            ChannelState::set_app_version(Some("v0.2023.05.15.08.04.stable_01"));
            let version = make_version_info(
                "v0.2023.05.15.08.04.stable_01",
                false, /* is_rollback */
            );
            let result = autoupdate.should_update(version, "update2".to_string());
            assert!(
                matches!(result, UpdateReady::No),
                "Should not update when already on the latest version"
            );

            // Test 3: Current version ahead of server version (no rollback)
            ChannelState::set_app_version(Some("v0.2023.05.15.08.04.stable_02"));
            let version = make_version_info(
                "v0.2023.05.15.08.04.stable_01",
                false, /* is_rollback */
            );
            let result = autoupdate.should_update(version, "update3".to_string());
            assert!(
                matches!(result, UpdateReady::No),
                "Should not update when current version is ahead and no rollback"
            );

            // Test 4: Current version ahead of server version (with rollback)
            ChannelState::set_app_version(Some("v0.2023.05.15.08.04.stable_02"));
            let version =
                make_version_info("v0.2023.05.15.08.04.stable_01", true /* is_rollback */);
            let result = autoupdate.should_update(version, "update4".to_string());
            assert!(
                matches!(result, UpdateReady::CanDownload { .. }),
                "Should update when current version is ahead but rollback is true"
            );

            // Test 5: New update available for download
            ChannelState::set_app_version(Some("v0.2023.05.15.08.04.stable_01"));
            let version = make_version_info(
                "v0.2023.05.15.08.04.stable_02",
                false, /* is_rollback */
            );
            let result = autoupdate.should_update(version.clone(), "updateid".to_string());
            match result {
                UpdateReady::CanDownload {
                    new_version,
                    update_id,
                } => {
                    assert_eq!(
                        new_version.version, "v0.2023.05.15.08.04.stable_02",
                        "New version should match server version"
                    );
                    assert_eq!(
                        update_id, "updateid",
                        "Update ID should match provided update ID"
                    );
                }
                _ => panic!("Expected UpdateReady::CanDownload for new update"),
            }
        });
    });
}

/// The pill in the tab bar is the only prominent "there is a new version"
/// surface, and gating it on `ready_for_update` tied it to a finished download.
/// Linux reaches `UnableToUpdateToNewVersion` whenever it cannot drive the
/// install method, and macOS when it cannot write the bundle, so on both a
/// published release produced no button at all.
#[test]
fn a_version_that_must_be_installed_by_hand_still_counts_as_available() {
    let new_version = make_version_info("v0.2023.05.15.08.04.stable_02", false);

    assert!(AutoupdateStage::UnableToUpdateToNewVersion { new_version }.new_version_available());
}

/// `new_version_available` widens `ready_for_update`; it must never narrow it,
/// since the same predicate decides whether the pill is drawn at all.
#[test]
fn every_stage_ready_to_relaunch_is_also_an_available_version() {
    let new_version = make_version_info("v0.2023.05.15.08.04.stable_02", false);

    for stage in [
        AutoupdateStage::UpdateReady {
            new_version: new_version.clone(),
            update_id: "update".to_string(),
        },
        AutoupdateStage::UpdatedPendingRestart { new_version },
    ] {
        assert!(stage.ready_for_update());
        assert!(stage.new_version_available());
    }
}

/// Nothing to announce before a version has been found, while one is being
/// fetched, or once the app is current - the pill stays hidden in all three.
#[test]
fn a_stage_with_no_new_version_announces_nothing() {
    for stage in [
        AutoupdateStage::NoUpdateAvailable,
        AutoupdateStage::CheckingForUpdate,
        AutoupdateStage::DownloadingUpdate,
    ] {
        assert!(!stage.new_version_available());
    }
}

/// BUG-0248: every terminal release is tagged `terminal-v...`, and the build
/// reports the version after that prefix. The download was built from the
/// version alone, so every install asked for
/// `.../releases/download/v0.../PolarisTerminalSetup.exe` and got a 404.
#[test]
fn the_oss_installer_is_downloaded_from_its_release_tag() {
    for version in [
        "v0.2026.11.30.11.53.oss_00",
        "terminal-v0.2026.11.30.11.53.oss_00",
    ] {
        assert_eq!(
            release_assets_directory_url(Channel::Oss, version),
            "https://github.com/FJRG2007/polaris/releases/download/terminal-v0.2026.11.30.11.53.oss_00"
        );
    }
}

/// The real update path, end to end, against the real GitHub API: the same
/// release check, the same update decision and the same Windows download the
/// app runs, from an installed version given by
/// `POLARIS_TERMINAL_HARNESS_FROM` (an older release by default). Every
/// decision is printed. Unit tests above pin each piece with a stand-in; this
/// is what showed the stand-ins agreeing with each other while the real
/// download URL answered 404.
///
/// `cargo test -p polaris-terminal --lib live_update_harness -- --ignored --nocapture`
#[test]
#[ignore = "talks to the real GitHub API and downloads an installer"]
#[serial_test::serial(app_version)]
fn live_update_harness() {
    let from: &'static str = match std::env::var("POLARIS_TERMINAL_HARNESS_FROM") {
        Ok(from) => Box::leak(from.into_boxed_str()),
        Err(_) => "v0.2026.11.30.02.00.oss_00",
    };
    App::test((), |mut app| async move {
        app.add_singleton_model(|ctx| AppExecutionMode::new(ExecutionMode::App, false, ctx));
        let autoupdate_state = initialize_app(&mut app);
        ChannelState::set_app_version(Some(from));
        eprintln!("[harness] installed version: {from}");
        eprintln!("[harness] channel: {}", ChannelState::channel());
        eprintln!(
            "[harness] installer asset: {:?}",
            github::installer_asset_name()
        );

        let client = http_client::Client::new();
        let checked = github::fetch_latest_release_version(&client)
            .await
            .expect("the release check failed");
        eprintln!(
            "[harness] release picked: {} (held back: {:?})",
            checked.version.version, checked.held_back
        );

        let decision = app.update_model(&autoupdate_state, |autoupdate, _| {
            autoupdate.should_update(checked.version.clone(), "harness".to_string())
        });
        eprintln!("[harness] decision: {decision:?}");
        let UpdateReady::CanDownload { new_version, .. } = decision else {
            panic!(
                "an install on {from} was not offered {}",
                checked.version.version
            );
        };

        let url = format!(
            "{}/{}",
            release_assets_directory_url(ChannelState::channel(), &new_version.version),
            github::installer_asset_name().expect("no installer for this platform")
        );
        eprintln!("[harness] download URL: {url}");

        #[cfg(windows)]
        {
            let downloaded =
                windows::download_update_and_cleanup(&new_version, "harness", &client).await;
            eprintln!(
                "[harness] download: {:?}",
                downloaded.as_ref().map(|_| "ok")
            );
            downloaded.expect("the download failed");
            let installer = windows::downloaded_installer().expect("no installer recorded");
            let bytes = std::fs::read(&installer).expect("the installer is not on disk");
            let expected = github::expected_installer_sha256(&new_version.version);
            eprintln!(
                "[harness] installer on disk: {} ({} bytes, sha256 {})",
                installer.display(),
                bytes.len(),
                hex::encode(<sha2::Sha256 as sha2::Digest>::digest(&bytes))
            );
            eprintln!(
                "[harness] verify: expected sha256 {expected:?}, matches {}",
                github::installer_matches(&bytes, expected.as_deref())
            );
            assert!(expected.is_some(), "the release recorded no digest");
            assert!(github::installer_matches(&bytes, expected.as_deref()));
            eprintln!(
                "[harness] install command: {} {}",
                installer.display(),
                windows::installer_args(
                    std::path::Path::new(r"C:\Program Files\PolarisTerminal"),
                    Some(windows::InstallScope::Machine),
                    std::path::Path::new(r"C:\Temp\pterm_update.started"),
                )
                .join(" ")
            );
        }
    });
}
