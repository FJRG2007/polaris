use ptermui::WindowId;

use super::SettingsPaneManager;

/// A window still on sign-in or onboarding has no settings view. Asking for
/// one used to panic, and the first-frame refresh asks for every window, so a
/// launch that opened into onboarding closed the app straight away.
#[test]
fn window_without_a_settings_view_answers_none() {
    let manager = SettingsPaneManager::new();
    let window_id = WindowId::from_usize(7);

    assert!(manager.settings_view(window_id).is_none());
    assert!(manager.find_pane(window_id).is_none());
}
