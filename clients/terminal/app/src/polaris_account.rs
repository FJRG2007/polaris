//! The Polaris account this terminal is signed in to: the instance's origin and
//! the `terminal` API key that instance handed over (docs/terminal-integration.md,
//! "Auth and sign-in"). Both live in the OS keychain through secure storage,
//! never in settings or on disk in the clear.

use ptermui::{AppContext, SingletonEntity as _};
use ptermui_extras::secure_storage::AppContextExt as _;

use crate::auth::AuthStateProvider;

/// Secure-storage key of the instance's origin, e.g. `https://polaris.example.com`.
const INSTANCE_KEY: &str = "PolarisInstanceOrigin";
/// Secure-storage key of the terminal's API key.
const TERMINAL_KEY: &str = "PolarisTerminalKey";
/// Secure-storage key of what `GET /api/instance` said about the instance
/// (id, signing key, other addresses, local CA), learned over the origin.
const RECORD_KEY: &str = "PolarisInstanceRecord";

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

/// The stored account, or `None` when this terminal is not signed in.
pub fn stored(ctx: &AppContext) -> Option<PolarisAccount> {
    let storage = ctx.secure_storage();
    let origin = storage.read_value(INSTANCE_KEY).ok()?;
    let key = storage.read_value(TERMINAL_KEY).ok()?;
    if origin.trim().is_empty() || key.trim().is_empty() {
        return None;
    }
    let instance = storage
        .read_value(RECORD_KEY)
        .ok()
        .and_then(|json| serde_json::from_str(&json).ok())
        .and_then(|json| polaris_instance::read_instance(&json));
    Some(PolarisAccount {
        origin: origin.trim().trim_end_matches('/').to_owned(),
        key: key.trim().to_owned(),
        instance,
    })
}

/// Saves the account after a sign-in. The key is a secret, so a platform that
/// falls back to a file keeps that file readable by this user only.
pub fn store(account: &PolarisAccount, ctx: &AppContext) -> anyhow::Result<()> {
    let storage = ctx.secure_storage();
    storage.write_value_with_owner_only_fallback(INSTANCE_KEY, &account.origin)?;
    storage.write_value_with_owner_only_fallback(TERMINAL_KEY, &account.key)?;
    match &account.instance {
        Some(record) => storage
            .write_value_with_owner_only_fallback(RECORD_KEY, &record.to_json().to_string())?,
        None => {
            let _ = storage.remove_value(RECORD_KEY);
        }
    }
    mark_signed_in(true, ctx);
    Ok(())
}

/// Forgets the account after a sign-out.
pub fn clear(ctx: &AppContext) {
    mark_signed_in(false, ctx);
    let storage = ctx.secure_storage();
    for key in [TERMINAL_KEY, INSTANCE_KEY, RECORD_KEY] {
        if let Err(error) = storage.remove_value(key) {
            log::debug!("Could not remove {key} from secure storage: {error}");
        }
    }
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
