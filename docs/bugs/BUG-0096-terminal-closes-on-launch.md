# BUG-0096: Polaris Terminal closes right after it opens

- Area: Terminal
- Status: Fixed, watching
- File: clients/terminal/app/src/settings_view/pane_manager.rs (`settings_view`), clients/terminal/crates/http_server/src/lib.rs
- Date: 2026-11-29

## What happened

On Windows, Polaris Terminal opened a window and closed it within a second.
The log ended with `panicked at 'Window should have corresponding settings
view': app\src\settings_view\pane_manager.rs:30`. Just before it, the local
HTTP server failed to bind `127.0.0.1:9282` (os error 10048) because Rook,
another fork of the same upstream, already held it.

## Cause

1. The first-frame callback (`app/src/lib.rs`) refreshes the graphics
   backend dropdown in every window's settings view. Upstream runs it only for
   signed-in users; this fork runs it on every launch. A window still on
   sign-in or onboarding has no workspace, so no settings view was registered,
   and `SettingsPaneManager::settings_view()` panicked.
2. The local server kept upstream's ports (9277-9282, one per channel), which
   every other fork of upstream uses too.

## Fix

1. `settings_view()` returns an `Option`. The first-frame refresh skips
   windows without one; a settings pane asked for before its workspace
   registered a view builds and registers one.
2. The server's range starts at 9377, and a taken port falls back to the next
   free one (then any port), recording the port it bound so callers follow it.

## Test

- `settings_view::pane_manager::tests::window_without_a_settings_view_answers_none`
- `http_server` tests: a taken port falls back, a free one is used as is, the
  range stays clear of upstream's.
