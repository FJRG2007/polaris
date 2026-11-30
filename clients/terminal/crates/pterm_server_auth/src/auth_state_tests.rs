use super::AuthState;

#[test]
fn a_logged_out_terminal_is_offered_an_account() {
    let state = AuthState::new_logged_out_for_test();

    assert!(!state.is_signed_in_to_polaris());
    assert!(state.should_offer_sign_up());
}

#[test]
fn a_terminal_signed_in_to_polaris_is_never_offered_sign_up() {
    // This build never has the vendor's user: after a Polaris sign-in the
    // vendor's state is still logged out, which is what kept "Sign up" on screen.
    let state = AuthState::new_logged_out_for_test();
    state.set_signed_in_to_polaris(true);

    assert!(state.is_anonymous_or_logged_out());
    assert!(state.is_signed_in_to_polaris());
    assert!(!state.should_offer_sign_up());
}

#[test]
fn a_polaris_account_lifts_the_anonymous_limits() {
    let state = AuthState::new_anonymous_for_test();
    assert_eq!(state.is_anonymous_user_feature_gated(), Some(true));
    assert!(state.should_offer_sign_up());

    state.set_signed_in_to_polaris(true);

    assert_eq!(state.is_anonymous_user_feature_gated(), Some(false));
    assert_eq!(state.is_user_web_anonymous_user(), Some(false));
    assert!(!state.should_offer_sign_up());
}

#[test]
fn signing_out_of_polaris_offers_an_account_again() {
    let state = AuthState::new_logged_out_for_test();
    state.set_signed_in_to_polaris(true);
    state.set_signed_in_to_polaris(false);

    assert!(state.should_offer_sign_up());
}
