use super::*;

/// The relay thread panicked here on every launch: with both providers built
/// in and none installed, rustls cannot pick one by itself.
#[test]
fn the_client_config_builds_with_no_default_crypto_provider() {
    assert!(client_config().is_ok());
}
