use super::*;

#[test]
fn reads_the_account_and_the_build() {
    let body = r#"{"user":{"id":"u1","name":"Ada Lovelace","email":"ada@example.com","username":"ada"},
        "key":{"id":"k","scopes":[]},"instance":{"version":"95655e5"}}"#;
    let (profile, version) = read_me(body).unwrap();
    assert_eq!(profile.display_name(), Some("Ada Lovelace"));
    assert_eq!(profile.email.as_deref(), Some("ada@example.com"));
    assert_eq!(version.as_deref(), Some("95655e5"));
}

#[test]
fn a_host_without_the_build_field_still_names_the_account() {
    let body = r#"{"user":{"name":null,"email":"ada@example.com","username":null},"key":{}}"#;
    let (profile, version) = read_me(body).unwrap();
    assert_eq!(profile.display_name(), Some("ada@example.com"));
    assert_eq!(version, None);
}

#[test]
fn control_characters_and_odd_versions_are_dropped() {
    let body = r#"{"user":{"name":"Ada\u001b[31m"},"instance":{"version":"1.0; rm -rf"}}"#;
    let (profile, version) = read_me(body).unwrap();
    assert_eq!(profile.name.as_deref(), Some("Ada[31m"));
    assert_eq!(version, None);
    assert!(read_me("not json").is_none());
}

#[test]
fn only_image_types_become_an_avatar() {
    let png = avatar_data_uri(Some("image/png"), &[0x89, b'P', b'N', b'G']).unwrap();
    assert!(png.starts_with("data:image/png;base64,"));
    assert!(avatar_data_uri(Some("image/svg+xml"), b"<svg/>").is_none());
    assert!(avatar_data_uri(Some("text/html"), b"<p>").is_none());
    assert!(avatar_data_uri(None, b"x").is_none());
    assert!(avatar_data_uri(Some("image/png"), &[]).is_none());
}
