# BUG-0125: Polaris Terminal still offered "Sign up" after a Polaris sign-in

- Area: Terminal
- Status: Fixed, watching
- Reported: 2026-11-29 (owner: "after signing in with Polaris the app still shows Sign up everywhere")

## Seen

After signing in to Polaris from Settings > Account, the terminal kept treating
the person as anonymous: "Sign up" in the avatar menu and Settings, "To use AI
features, please create an account", the sign-in modal for shared or team
features, and AI stayed off. Settings also showed "Compare plans" and a plan
badge although the terminal is open source and has no pricing.

## Cause

- The Polaris sign-in (`app/src/polaris_sign_in.rs`) stored the instance key in
  the keychain and restarted the relay, but never told the auth state.
- Every sign-up surface, and AI enablement, asked
  `AuthState::is_anonymous_or_logged_out()`, which only knows the vendor's own
  user. That user never exists in this build (its server is not reachable), so
  the answer was "anonymous" for everyone, signed in or not.

## Changed

- `crates/pterm_server_auth/src/auth_state.rs`: the auth state records whether
  the terminal holds a Polaris account, and `should_offer_sign_up()` is the one
  question every sign-up surface asks. The anonymous object and request limits
  never apply to a Polaris account.
- `app/src/polaris_account.rs`, `app/src/polaris_sign_in.rs`: the flag is set at
  startup from the keychain and on every sign-in and sign-out.
- The avatar menu, the gated-feature modal (`auth_manager.rs`), the AI and Drive
  settings rows, the Drive limit card and the left panel key off it; a
  vendor-cloud feature reached by a signed-in person says it is not available.
- `app/src/settings/ai.rs`: AI is on for a Polaris account, which is what the
  built-in agent runs on.
- Settings no longer shows the vendor's account card (Sign up, Compare plans,
  plan badge), the AI usage and upgrade section, or the bring-your-own-key
  upgrade note; Teams and Drive leave the sidebar with Billing and Referrals.

## Verified

- `crates/pterm_server_auth/src/auth_state_tests.rs`: signed-in Polaris ->
  `should_offer_sign_up()` false, anonymous limits lifted; signed out -> offered
  again.
- The GUI was not exercised by hand.
