use super::profile::Profile;
use super::*;
use crate::polaris_hosts::Host;

#[test]
fn an_address_reduces_to_its_origin() {
    assert_eq!(
        normalize_address("  polaris.example.com ").as_deref(),
        Ok("https://polaris.example.com")
    );
    assert_eq!(
        normalize_address("https://polaris.example.com/home?x=1").as_deref(),
        Ok("https://polaris.example.com")
    );
    assert_eq!(
        normalize_address("http://192.168.1.10:3000/").as_deref(),
        Ok("http://192.168.1.10:3000")
    );
    assert_eq!(
        normalize_address("https://polaris.example.com:443").as_deref(),
        Ok("https://polaris.example.com")
    );
}

#[test]
fn an_address_that_is_not_a_polaris_page_is_refused() {
    assert!(normalize_address("").is_err());
    assert!(normalize_address("   ").is_err());
    assert!(normalize_address("ftp://polaris.example.com").is_err());
    assert!(normalize_address("https://user:pass@polaris.example.com").is_err());
    assert!(normalize_address("https://").is_err());
}

#[test]
fn the_approval_page_stays_on_the_instance() {
    assert_eq!(
        approve_url(
            "https://polaris.example.com",
            "/account/terminal?code=BCDF-GHJK"
        )
        .as_deref(),
        Some("https://polaris.example.com/account/terminal?code=BCDF-GHJK")
    );
    assert_eq!(
        approve_url("https://polaris.example.com", "https://evil.example"),
        None
    );
    assert_eq!(
        approve_url("https://polaris.example.com", "//evil.example/x"),
        None
    );
    assert_eq!(
        approve_url("https://polaris.example.com", r"/\evil.example"),
        None
    );
    assert_eq!(approve_url("https://polaris.example.com", "account"), None);
}

#[test]
fn the_poll_interval_is_bounded() {
    assert_eq!(poll_interval(None), DEFAULT_POLL);
    assert_eq!(poll_interval(Some(10)), DEFAULT_POLL);
    assert_eq!(poll_interval(Some(5_000)), Duration::from_secs(5));
    assert_eq!(poll_interval(Some(10_000_000)), LONGEST_POLL);
}

#[test]
fn a_claim_answer_reads_as_its_status() {
    let read = |json: &str| read_claim(serde_json::from_str(json).unwrap());
    assert_eq!(read(r#"{"status":"pending"}"#), Claimed::Pending);
    assert_eq!(read(r#"{"status":"denied"}"#), Claimed::Denied);
    assert_eq!(read(r#"{"status":"expired"}"#), Claimed::Expired);
    assert_eq!(
        read(r#"{"status":"approved","token":"plr_x","keyId":"k","scopes":[],"account":{}}"#),
        Claimed::Approved("plr_x".to_owned())
    );
    assert_eq!(read(r#"{"status":"approved"}"#), Claimed::Failed);
    assert_eq!(
        read(r#"{"status":"approved","token":" "}"#),
        Claimed::Failed
    );
    assert_eq!(read(r#"{"status":"something-new"}"#), Claimed::Failed);
}

#[test]
fn the_device_name_fits_the_instance_limit() {
    let name = device_name();
    assert!(!name.is_empty());
    assert!(name.chars().count() <= 80);
    assert!(!name.chars().any(char::is_control));
}

fn two_hosts() -> Hosts {
    Hosts {
        active: Some("a".repeat(32)),
        hosts: vec![
            Host {
                id: "a".repeat(32),
                origin: "https://home.example.com".to_owned(),
                label: Some("Home".to_owned()),
                instance: None,
            },
            Host {
                id: "b".repeat(32),
                origin: "https://work.example.com".to_owned(),
                label: None,
                instance: None,
            },
        ],
    }
}

fn signed_in_as(name: &str) -> HostStatus {
    HostStatus::SignedIn {
        profile: Some(Profile {
            name: Some(name.to_owned()),
            email: Some("ada@example.com".to_owned()),
            username: None,
        }),
        version: Some("95655e5".to_owned()),
        avatar: Some("data:image/png;base64,AA==".to_owned()),
    }
}

#[test]
fn the_avatar_menu_names_the_person_the_host_and_the_other_hosts() {
    let chrome = account_chrome(&two_hosts(), |_| signed_in_as("Ada Lovelace")).unwrap();
    assert_eq!(chrome.name, "Ada Lovelace");
    assert_eq!(chrome.email.as_deref(), Some("ada@example.com"));
    assert_eq!(chrome.host_name, "Home");
    assert_eq!(chrome.manage_url(), "https://home.example.com/account");
    assert!(chrome.avatar.is_some());
    assert_eq!(chrome.problem, None);
    assert_eq!(
        chrome.other_hosts,
        vec![("b".repeat(32), "work.example.com".to_owned())]
    );
}

#[test]
fn an_unreachable_or_revoked_host_still_shows_whose_it_is() {
    let chrome = account_chrome(&two_hosts(), |_| HostStatus::Unreachable).unwrap();
    assert_eq!(chrome.name, "Home");
    assert!(chrome.avatar.is_none());
    assert!(chrome.problem.is_some());
    let chrome = account_chrome(&two_hosts(), |_| HostStatus::SignedOut).unwrap();
    assert!(chrome.problem.unwrap().contains("Sign in"));
}

#[test]
fn signed_in_nowhere_has_no_account_chrome() {
    assert!(account_chrome(&Hosts::default(), |_| HostStatus::Checking).is_none());
}

#[test]
fn the_hosts_list_says_who_and_which_version() {
    assert_eq!(
        host_summary(&signed_in_as("Ada")),
        "Signed in as Ada - version 95655e5"
    );
    assert_eq!(
        host_summary(&HostStatus::SignedIn {
            profile: None,
            version: None,
            avatar: None
        }),
        "Signed in"
    );
    assert_eq!(host_summary(&HostStatus::Unreachable), "Not answering");
}

#[test]
fn a_late_answer_without_a_photo_keeps_the_one_already_shown() {
    let fresh = HostStatus::SignedIn {
        profile: None,
        version: None,
        avatar: None,
    };
    let kept = Some("data:image/png;base64,AA==".to_owned());
    assert!(matches!(
        keep_avatar(fresh.clone(), kept.clone(), true),
        HostStatus::SignedIn {
            avatar: Some(_),
            ..
        }
    ));
    assert!(matches!(
        keep_avatar(HostStatus::Unreachable, kept, true),
        HostStatus::Unreachable
    ));
}

#[test]
fn the_code_is_shown_in_two_groups() {
    assert_eq!(super::grouped_code("BCDFGHJK"), "BCDF-GHJK");
    assert_eq!(super::grouped_code("BCDF-GHJK"), "BCDF-GHJK");
    assert_eq!(super::grouped_code("abc"), "abc");
}
