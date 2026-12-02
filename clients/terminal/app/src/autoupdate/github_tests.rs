use super::*;

/// The regression this file exists for. `ChannelState::app_version` returns
/// `GIT_RELEASE_TAG` verbatim, and `AutoupdateState::should_update` decides
/// "already up to date" by comparing that string to this one with `==`. Trimming
/// the `v` here made the two disagree for a build of the very tag being offered,
/// and every check reported an update the fork has no way to install.
#[test]
fn a_release_reports_the_tag_verbatim() {
    assert_eq!(version_from_tag("v0.1.0").version, "v0.1.0");
}

/// Nothing is stripped, trimmed or reordered on the way through, whatever the
/// tag looks like - including the shape upstream's version server uses, which
/// is the only one `ParsedVersion` can parse.
#[test]
fn no_part_of_a_tag_is_rewritten() {
    for tag in [
        "v0.1.0",
        "v1.2.3-rc.1",
        "v0.2023.05.15.08.04.stable_01",
        "0.1.0",
    ] {
        assert_eq!(version_from_tag(tag).version, tag);
    }
}

/// The tab bar shows the "Update Polaris Terminal" pill only for an update at or before
/// `last_prominent_update`; left empty, a downloaded update was reachable from
/// the avatar menu alone.
#[test]
fn every_release_is_announced_prominently() {
    let tag = "v0.2026.09.10.13.50.oss_00";
    assert_eq!(
        version_from_tag(tag).last_prominent_update.as_deref(),
        Some(tag)
    );
}

/// The regression the ordering exists for: an installed build ahead of the
/// published release used to be offered that older release forever, because
/// `ParsedVersion` cannot read a semver tag and the caller reads a parse failure
/// as "not ahead".
#[test]
fn a_newer_installed_build_is_ahead_of_an_older_release() {
    assert_eq!(
        compare_release_tags("v0.2.0", "v0.1.0"),
        Some(Ordering::Greater)
    );
    assert_eq!(
        compare_release_tags("v0.1.0", "v0.2.0"),
        Some(Ordering::Less)
    );
    assert_eq!(
        compare_release_tags("v0.1.0", "v0.1.0"),
        Some(Ordering::Equal)
    );
}

/// Every component counts, the `v` is optional on either side, missing trailing
/// components are zero, and build metadata is excluded from precedence.
#[test]
fn tags_are_ordered_component_by_component() {
    for (left, right, expected) in [
        ("v1.0.0", "v0.9.9", Ordering::Greater),
        ("v0.10.0", "v0.9.0", Ordering::Greater),
        ("v0.1.10", "v0.1.9", Ordering::Greater),
        ("v0.2", "v0.2.0", Ordering::Equal),
        ("0.1.0", "v0.1.0", Ordering::Equal),
        ("v0.1.0+build.5", "v0.1.0", Ordering::Equal),
    ] {
        assert_eq!(compare_release_tags(left, right), Some(expected));
    }
}

/// A prerelease comes before the release it leads to, and prerelease
/// identifiers order numerically before alphanumerically.
#[test]
fn a_prerelease_precedes_its_release() {
    for (left, right, expected) in [
        ("v0.1.0-rc.1", "v0.1.0", Ordering::Less),
        ("v0.1.0-rc.1", "v0.1.0-rc.2", Ordering::Less),
        ("v0.1.0-rc.2", "v0.1.0-rc.10", Ordering::Less),
        ("v0.1.0-alpha", "v0.1.0-alpha.1", Ordering::Less),
        ("v0.1.0-1", "v0.1.0-alpha", Ordering::Less),
        ("v0.1.0-rc.1", "v0.0.9", Ordering::Greater),
    ] {
        assert_eq!(compare_release_tags(left, right), Some(expected));
    }
}

/// The dated tags releases carry, which have to order against each other and
/// against the `v0.1.x` tags an older install is still running - the case the
/// fallback exists for, since `ParsedVersion` refuses the semver side.
#[test]
fn a_dated_release_orders_against_anything_else_published() {
    let dated = "v0.2026.09.08.21.45.oss_00";
    for (left, right, expected) in [
        ("v0.1.2", dated, Ordering::Less),
        (dated, "v0.1.2", Ordering::Greater),
        (dated, dated, Ordering::Equal),
        // Two cut in the same minute are told apart by the counter.
        (dated, "v0.2026.09.08.21.45.oss_01", Ordering::Less),
        // A later minute wins whatever the counter says.
        (
            "v0.2026.09.08.21.45.oss_01",
            "v0.2026.09.09.10.00.oss_00",
            Ordering::Less,
        ),
        // The channel names where a release was published, not which one is
        // newer, so it weighs no more than build metadata does.
        ("v0.2023.05.15.08.04.stable_01", dated, Ordering::Less),
    ] {
        assert_eq!(compare_release_tags(left, right), Some(expected));
    }
}

/// Anything this does not understand orders as nothing rather than guessing.
#[test]
fn an_unrecognised_tag_has_no_ordering() {
    for tag in ["nightly", "v", "", "v0.1.0-"] {
        assert_eq!(compare_release_tags(tag, "v0.1.0"), None);
        assert_eq!(compare_release_tags("v0.1.0", tag), None);
    }
}

/// The button offering a new version has to land on that version, not on a
/// list of every release the fork has ever cut.
#[test]
fn a_release_url_points_at_the_version_it_names() {
    // A reported version carries no prefix; the tag it names does.
    for tag in [
        "v0.2026.09.08.21.45.oss_00",
        "terminal-v0.2026.09.08.21.45.oss_00",
    ] {
        assert_eq!(
            release_url(tag),
            "https://github.com/FJRG2007/polaris/releases/tag/terminal-v0.2026.09.08.21.45.oss_00"
        );
    }
}

/// The build calls itself by the version after the prefix (`GIT_RELEASE_TAG`),
/// and `should_update` compares the two with `==`, so the reported version
/// must not keep it - or every check would offer the build it is running.
#[test]
fn a_terminal_tag_reports_the_version_the_build_carries() {
    let version = version_from_tag("terminal-v0.2026.11.24.10.00.oss_00");
    assert_eq!(version.version, "v0.2026.11.24.10.00.oss_00");
    assert_eq!(
        version.last_prominent_update.as_deref(),
        Some("v0.2026.11.24.10.00.oss_00")
    );
}

/// The prefix names the product, so a tag orders the same with or without it.
#[test]
fn the_terminal_prefix_does_not_affect_ordering() {
    for (left, right, expected) in [
        (
            "terminal-v0.2026.11.24.10.00.oss_00",
            "v0.2026.11.24.10.00.oss_00",
            Ordering::Equal,
        ),
        (
            "terminal-v0.2026.11.24.10.00.oss_01",
            "v0.2026.11.24.10.00.oss_00",
            Ordering::Greater,
        ),
        (
            "v0.1.2",
            "terminal-v0.2026.11.24.10.00.oss_00",
            Ordering::Less,
        ),
    ] {
        assert_eq!(compare_release_tags(left, right), Some(expected));
    }
}

/// Only `terminal-v*` tags are releases of this app, newest first, and one
/// that cannot be ordered is skipped rather than guessed at.
#[test]
fn release_tags_are_the_terminal_ones_newest_first() {
    let refs: Vec<GitRef> = [
        "refs/tags/terminal-v0.2026.11.24.10.00.oss_00",
        "refs/tags/desktop-v0.1.81",
        "refs/tags/terminal-v0.2026.12.01.09.30.oss_00",
        "refs/tags/terminal-vnightly",
        "refs/tags/terminal-v0.2026.11.24.10.00.oss_01",
        "refs/heads/terminal-v0.2027.01.01.00.00.oss_00",
    ]
    .into_iter()
    .map(|name| GitRef {
        name: name.to_owned(),
    })
    .collect();
    assert_eq!(
        newest_release_tags(&refs),
        [
            "terminal-v0.2026.12.01.09.30.oss_00",
            "terminal-v0.2026.11.24.10.00.oss_01",
            "terminal-v0.2026.11.24.10.00.oss_00",
        ]
    );
}

/// A draft, a prerelease, or a release still missing this platform's
/// installer is not offered.
#[test]
fn only_a_finished_release_is_offered() {
    let release = |draft, prerelease, assets: &[&str]| LatestRelease {
        tag_name: "terminal-v0.2026.11.24.10.00.oss_00".to_owned(),
        draft,
        prerelease,
        assets: assets
            .iter()
            .map(|name| ReleaseAsset {
                name: (*name).to_owned(),
                digest: None,
            })
            .collect(),
    };
    let asset = "PolarisTerminal.dmg";
    assert_eq!(
        unusable_release(&release(false, false, &[asset]), asset),
        None
    );
    assert!(unusable_release(&release(true, false, &[asset]), asset).is_some());
    assert!(unusable_release(&release(false, true, &[asset]), asset).is_some());
    assert!(unusable_release(&release(false, false, &["other.exe"]), asset).is_some());
}

/// A tag that would build a URL for a page that does not exist falls back to
/// the index, a list being a better answer than a 404.
#[test]
fn a_tag_that_cannot_be_a_url_falls_back_to_the_index() {
    for tag in ["", "../../etc", "v0.1.0 ", "a?b", "a#b"] {
        assert_eq!(release_url(tag), RELEASES_URL);
    }
}

/// A release the way GitHub answers for one tag, carrying `assets`.
fn published(tag: &str, assets: &[&str]) -> LatestRelease {
    LatestRelease {
        tag_name: tag.to_owned(),
        draft: false,
        prerelease: false,
        assets: assets
            .iter()
            .map(|name| ReleaseAsset {
                name: (*name).to_owned(),
                digest: None,
            })
            .collect(),
    }
}

const NEWEST: &str = "terminal-v0.2026.11.29.23.49.oss_00";
const PREVIOUS: &str = "terminal-v0.2026.11.29.11.14.oss_00";
const EXE: &str = "PolarisTerminalSetup.exe";
const DMG: &str = "PolarisTerminal.dmg";

/// BUG-0135: the newest release was public with the macOS image on it and the
/// Windows installer still building. Windows keeps the previous release and
/// says which newer one it is waiting for, instead of failing or offering a
/// download that is not there.
#[test]
fn a_newer_release_without_this_systems_installer_is_held_back() {
    let check = choose_release(
        [
            (NEWEST.to_owned(), Some(published(NEWEST, &[DMG]))),
            (PREVIOUS.to_owned(), Some(published(PREVIOUS, &[EXE, DMG]))),
        ],
        EXE,
    )
    .expect("the previous release carries the installer");
    assert_eq!(check.version.version, "v0.2026.11.29.11.14.oss_00");
    assert_eq!(
        check.held_back,
        Some(Skipped {
            tag: NEWEST.to_owned(),
            kind: SkipKind::NoInstaller,
        })
    );
    // macOS has its file on the newest, and takes it.
    let mac = choose_release([(NEWEST.to_owned(), Some(published(NEWEST, &[DMG])))], DMG)
        .expect("the newest carries the image");
    assert_eq!(mac.version.version, "v0.2026.11.29.23.49.oss_00");
    assert_eq!(mac.held_back, None);
}

/// A tag whose release is still a draft reads as no release at all to an
/// unauthenticated caller, and is passed over the same way.
#[test]
fn a_tag_with_no_readable_release_is_passed_over() {
    let check = choose_release(
        [
            (NEWEST.to_owned(), None),
            (PREVIOUS.to_owned(), Some(published(PREVIOUS, &[EXE]))),
        ],
        EXE,
    )
    .expect("the previous release is usable");
    assert_eq!(check.version.version, "v0.2026.11.29.11.14.oss_00");
    assert_eq!(
        check.held_back.map(|held| held.kind),
        Some(SkipKind::NoRelease)
    );
}

/// Nothing usable among the tags tried is an error that keeps every reason.
#[test]
fn no_usable_release_names_every_one_it_tried() {
    let error = choose_release(
        [
            (NEWEST.to_owned(), Some(published(NEWEST, &[DMG]))),
            (PREVIOUS.to_owned(), None),
        ],
        EXE,
    )
    .expect_err("neither can be installed on Windows");
    assert_eq!(error.skipped.len(), 2);
    assert_eq!(error.skipped[0].kind, SkipKind::NoInstaller);
    assert_eq!(error.skipped[1].kind, SkipKind::NoRelease);
}

/// The settings page says why it stays on the installed version, naming the
/// version it is waiting for, rather than "Up to date".
#[test]
fn a_held_back_release_is_explained_in_a_sentence() {
    let check = || {
        Ok(ReleaseCheck {
            version: version_from_tag(PREVIOUS),
            held_back: Some(Skipped {
                tag: NEWEST.to_owned(),
                kind: SkipKind::NoInstaller,
            }),
            installer_sha256: None,
        })
    };
    let note = check_note(&check(), Some("v0.2026.11.29.11.14.oss_00"))
        .expect("a newer release is waiting");
    assert!(note.contains("v0.2026.11.29.23.49.oss_00"), "{note}");
    assert!(note.contains("no installer for this system yet"), "{note}");

    // The same answer seen from a build that already is the newest says nothing.
    assert_eq!(
        check_note(&check(), Some("v0.2026.11.29.23.49.oss_00")),
        None
    );

    // Nothing held back: "Up to date" is the truth.
    let clean: Result<ReleaseCheck> = Ok(ReleaseCheck {
        version: version_from_tag(NEWEST),
        held_back: None,
        installer_sha256: None,
    });
    assert_eq!(check_note(&clean, Some("v0.2026.11.29.23.49.oss_00")), None);
}

/// No usable release at all, or a check that never reached GitHub, is said
/// too - the page used to read "Up to date" after either.
#[test]
fn a_failed_check_is_explained_in_a_sentence() {
    let none: Result<ReleaseCheck> = Err(NoUsableRelease {
        skipped: vec![Skipped {
            tag: NEWEST.to_owned(),
            kind: SkipKind::NoRelease,
        }],
    }
    .into());
    let note = check_note(&none, Some("v0.2026.11.29.11.14.oss_00")).expect("explained");
    assert!(note.contains("is still being published"), "{note}");

    let unreachable: Result<ReleaseCheck> = Err(anyhow::anyhow!("failed to reach the GitHub API"));
    let note = check_note(&unreachable, Some("v0.2026.11.29.11.14.oss_00")).expect("explained");
    assert!(note.starts_with("Could not check for updates"), "{note}");
}

/// The installer's digest travels with the release offered, so the download
/// can be checked against what GitHub recorded at upload.
#[test]
fn the_offered_release_carries_its_installers_digest() {
    let sha256 = "51306aab517e4745c727e3ce37a7b1c425210506fd053a78a0a7b89c0a41667d";
    let mut release = published(NEWEST, &[DMG, EXE]);
    release.assets[0].digest =
        Some("sha256:2cd996cf9a492577ac97be80a954d23aa68af3fc3fee52d6de46f09549c4c90d".to_owned());
    release.assets[1].digest = Some(format!("sha256:{}", sha256.to_ascii_uppercase()));
    let check = choose_release([(NEWEST.to_owned(), Some(release))], EXE)
        .expect("the release carries the installer");
    assert_eq!(check.installer_sha256.as_deref(), Some(sha256));

    // An asset uploaded before GitHub recorded digests has none to check.
    let check = choose_release([(NEWEST.to_owned(), Some(published(NEWEST, &[EXE])))], EXE)
        .expect("the release carries the installer");
    assert_eq!(check.installer_sha256, None);
}

#[test]
fn only_a_sha256_digest_is_read() {
    assert_eq!(sha256_from_digest("md5:0123"), None);
    assert_eq!(sha256_from_digest("sha256:not-hex"), None);
    assert_eq!(sha256_from_digest("sha256:"), None);
}

/// A truncated or substituted installer is refused; with no digest recorded
/// there is nothing to compare, and the download is used as before.
#[test]
fn an_installer_is_checked_against_its_digest() {
    let sha256 = hex::encode(Sha256::digest(b"installer"));
    assert!(installer_matches(b"installer", Some(&sha256)));
    assert!(!installer_matches(b"install", Some(&sha256)));
    assert!(installer_matches(b"anything", None));
}

/// The tag is the version with the product prefix, never twice.
#[test]
fn a_version_names_its_release_tag() {
    assert_eq!(
        release_tag("v0.2026.11.30.11.53.oss_00"),
        "terminal-v0.2026.11.30.11.53.oss_00"
    );
    assert_eq!(
        release_tag("terminal-v0.2026.11.30.11.53.oss_00"),
        "terminal-v0.2026.11.30.11.53.oss_00"
    );
}
