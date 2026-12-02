//! The Polaris account this terminal is signed in to: the instance's origin and
//! the `terminal` API key that instance handed over (docs/terminal-integration.md,
//! "Auth and sign-in"). Both live in the OS keychain through secure storage,
//! never in settings or on disk in the clear. Several hosts can be kept
//! ([`crate::polaris_hosts`]); everything here acts on the active one.

use ptermui::{AppContext, SingletonEntity as _};
use ptermui_extras::secure_storage::AppContextExt as _;

use crate::auth::AuthStateProvider;
use crate::polaris_hosts;

/// A signed-in account: where the instance is and the key it issued.
#[derive(Clone, PartialEq, Eq)]
pub struct PolarisAccount {
    pub origin: String,
    pub key: String,
    /// The instance's own description, which lets the terminal reach it on
    /// another address it proves is the same Polaris. `None` for an account
    /// signed in before the terminal kept it, or an instance that publishes none.
    pub instance: Option<polaris_instance::InstanceRecord>,
}

impl std::fmt::Debug for PolarisAccount {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PolarisAccount")
            .field("origin", &self.origin)
            .field("key", &"<redacted>")
            .finish()
    }
}

/// The active host's account, or `None` when this terminal is not signed in
/// to any Polaris.
pub fn stored(ctx: &AppContext) -> Option<PolarisAccount> {
    let (host, key) = polaris_hosts::active(ctx.secure_storage())?;
    Some(PolarisAccount {
        origin: host.origin,
        key,
        instance: host
            .instance
            .as_ref()
            .and_then(polaris_instance::read_instance),
    })
}

/// Saves the account after a sign-in, as a new host or as a new key for a host
/// already listed, and makes it the active one. The key is a secret, so a
/// platform that falls back to a file keeps that file readable by this user only.
pub fn store(account: &PolarisAccount, ctx: &AppContext) -> anyhow::Result<()> {
    polaris_hosts::add(
        ctx.secure_storage(),
        &account.origin,
        &account.key,
        account.instance.as_ref().map(|record| record.to_json()),
    )?;
    mark_signed_in(true, ctx);
    Ok(())
}

/// Forgets the active host after a sign-out, and returns its account so the
/// caller can end the key on that Polaris. Another host, if any, becomes active.
pub fn clear(ctx: &AppContext) -> Option<PolarisAccount> {
    let storage = ctx.secure_storage();
    let account = stored(ctx);
    match polaris_hosts::load(storage).active {
        Some(id) => {
            if let Err(error) = polaris_hosts::remove(storage, &id) {
                log::debug!("Could not remove the Polaris host: {error:#}");
            }
        }
        // Signed in the old way, with a keychain that would not take the move.
        None => {
            for key in [
                polaris_hosts::LEGACY_TERMINAL_KEY,
                polaris_hosts::LEGACY_INSTANCE_KEY,
                polaris_hosts::LEGACY_RECORD_KEY,
            ] {
                let _ = storage.remove_value(key);
            }
        }
    }
    mark_signed_in(stored(ctx).is_some(), ctx);
    account
}

/// Tells the auth state whether this terminal holds a Polaris account, which
/// is what every sign-up surface checks ([`pterm_server_auth::auth_state::AuthState::should_offer_sign_up`]).
/// Absent only where the app was started without it (tests, headless modes).
pub fn mark_signed_in(signed_in: bool, ctx: &AppContext) {
    if ctx.has_singleton_model::<AuthStateProvider>() {
        AuthStateProvider::as_ref(ctx)
            .get()
            .set_signed_in_to_polaris(signed_in);
    }
}

/// The relay address for an instance origin: `https` becomes `wss`, `http` `ws`.
pub fn relay_url(origin: &str) -> Option<String> {
    let origin = origin.trim_end_matches('/');
    let rest = if let Some(rest) = origin.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = origin.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        return None;
    };
    Some(format!("{rest}{}?role=instance", polaris_relay::RELAY_PATH))
}

#[cfg(test)]
#[path = "polaris_account_tests.rs"]
mod tests;
