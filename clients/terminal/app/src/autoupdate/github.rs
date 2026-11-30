//! Checking GitHub releases for a newer Polaris Terminal.
//!
//! Upstream's update pipeline serves its own release channels and refuses the
//! `oss` channel outright ("these channels don't ship release artifacts"), which
//! is the one Polaris Terminal ships on. Polaris Terminal publishes to GitHub releases instead, so this
//! asks GitHub what the latest tag is.
//!
//! The Polaris repository releases more than the terminal (the desktop app, the
//! extension and others, each under its own tag prefix), so its "latest release"
//! is usually not a terminal one, and the terminal's are not marked latest at
//! all. Terminal releases are the `terminal-v*` tags: this lists those, orders
//! them, and reads the release of the newest that carries this platform's
//! installer - a newer one without it is kept, with the reason, for the
//! settings page to show.
//!
//! The release found here is downloaded by each platform's updater from
//! [`release_assets_directory_url`](super::release_assets_directory_url), and
//! checked against the SHA-256 digest GitHub publishes for the installer.

use std::cmp::Ordering;
use std::time::Duration;

use ::channel_versions::VersionInfo;
use anyhow::{Context, Result};
use parking_lot::Mutex;
use serde::Deserialize;
use sha2::{Digest, Sha256};

/// Where releases are published. Also what the user is sent to.
pub const RELEASES_URL: &str = "https://github.com/FJRG2007/polaris/releases";

/// Every terminal release tag starts with this; the rest is what the build
/// reports as its version (`GIT_RELEASE_TAG`), `v0.YYYY.MM.DD.HH.MM.oss_NN`.
pub const TAG_PREFIX: &str = "terminal-";

/// The tags that are terminal releases, and nothing else the repository tags.
const TERMINAL_TAGS_API: &str =
    "https://api.github.com/repos/FJRG2007/polaris/git/matching-refs/tags/terminal-v";

/// One release, by its tag.
const RELEASE_BY_TAG_API: &str = "https://api.github.com/repos/FJRG2007/polaris/releases/tags";

/// How many of the newest tags are tried when the newest has no usable
/// release (a draft whose installers are still building, one whose build
/// failed and was left a draft, or one published without this platform's
/// installer). Kept small: each costs a request against an unauthenticated
/// rate limit, and a check normally stops at the first or second.
const RELEASES_TRIED: usize = 5;

/// The tag a release was published under, for the version a build of it
/// reports. The two differ by [`TAG_PREFIX`]: the build never sees it, and every
/// GitHub address of the release has it - a download built from the version
/// alone answered 404 for every release ever published, which is why no
/// install could update itself.
pub fn release_tag(version: &str) -> String {
    if version.starts_with(TAG_PREFIX) {
        version.to_owned()
    } else {
        format!("{TAG_PREFIX}{version}")
    }
}

/// The page for one release, which is where someone told to get a specific
/// version needs to land. The index lists every release Polaris Terminal has ever had, and
/// leaving them to pick the right one out of it is the kind of last step that
/// gets skipped.
pub fn release_url(tag: &str) -> String {
    // A tag carrying anything path-like would build a URL for a page that does
    // not exist, and a 404 is worse than the index it came from.
    if tag.is_empty() || tag.contains(['/', '?', '#', ' ']) {
        return RELEASES_URL.to_owned();
    }
    format!("{RELEASES_URL}/tag/{}", release_tag(tag))
}

/// Kept short: this runs on a poll, and a hung request must not accumulate.
const FETCH_TIMEOUT: Duration = Duration::from_secs(10);

/// The version a release tag reports as: the tag, verbatim, less the
/// [`TAG_PREFIX`] the build never sees (the release workflow passes the version
/// after it as `GIT_RELEASE_TAG`).
///
/// `ChannelState::app_version` hands back `GIT_RELEASE_TAG` exactly as the build
/// passed it - `v0.1.0`, `v` and all - and `should_update` compares the two with
/// `==`. Normalising one side and not the other made every check disagree with a
/// build of that very tag, and the result was a permanent notice offering an
/// update this fork does not install. Ordering the two when they differ is
/// [`compare_release_tags`].
///
/// Every release is also its own `last_prominent_update`. Upstream's channel
/// server sets that field on the releases it wants announced, and it is what
/// shows the "Update Polaris Terminal" pill in the tab bar; without it a downloaded update
/// only earns a red dot on the avatar and an entry in its menu. GitHub has no
/// such field, so nothing was ever prominent, and a ready update was easy to
/// miss next to Warp showing the button for the same kind of release.
fn version_from_tag(tag: &str) -> VersionInfo {
    let tag = tag.strip_prefix(TAG_PREFIX).unwrap_or(tag);
    let mut version = VersionInfo::new(tag.to_owned());
    version.last_prominent_update = Some(tag.to_owned());
    version
}

/// Orders two release tags, or `None` if either is not a version this
/// understands.
///
/// `ParsedVersion` cannot stand in for this. Its regex accepts only the dated
/// `v0.YYYY.MM.DD.HH.MM.channel_NN` shape, which releases now carry but the
/// `v0.1.x` tags published before them do not - and an install on one of those
/// still has to order itself against a dated release. A tag it cannot parse
/// makes `is_current_version_ahead_of_latest_version` return an error that the
/// caller reads as "not ahead", so every tag that merely differed from the
/// installed one was treated as newer, and a build ahead of the published
/// release - one tagged locally, or one whose release was later yanked - was
/// offered a downgrade on every poll, permanently.
pub fn compare_release_tags(left: &str, right: &str) -> Option<Ordering> {
    Some(ReleaseTag::parse(left)?.cmp(&ReleaseTag::parse(right)?))
}

/// A tag of either shape this fork has published: the dated
/// `v0.2026.09.08.21.45.oss_00`, or the earlier `v0.1.0` with an optional
/// prerelease suffix and build metadata.
#[derive(Debug, PartialEq, Eq)]
struct ReleaseTag {
    /// The dot-separated numeric components, in order.
    core: Vec<u64>,
    /// The `-rc.1` suffix, split on its dots. Empty for a final release.
    prerelease: Vec<PrereleaseIdentifier>,
}

/// Semver orders a numeric prerelease identifier below an alphanumeric one, and
/// numeric ones among themselves numerically - which the derived ordering gives,
/// in this variant order.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
enum PrereleaseIdentifier {
    Numeric(u64),
    Alphanumeric(String),
}

impl ReleaseTag {
    fn parse(tag: &str) -> Option<Self> {
        // The prefix says which product a tag belongs to, not which release
        // is newer. Build metadata is excluded from precedence by the semver
        // spec.
        let tag = tag.strip_prefix(TAG_PREFIX).unwrap_or(tag);
        let tag = tag.strip_prefix('v').unwrap_or(tag);
        let tag = tag.split('+').next().unwrap_or(tag);
        let (core, prerelease) = match tag.split_once('-') {
            Some((core, prerelease)) => (core, Some(prerelease)),
            None => (tag, None),
        };

        // Two shapes reach this. A dated tag ends in the channel and a counter
        // for the minute it was cut in; a semver one does not. The counter
        // becomes the last numeric component, and the channel is dropped, which
        // affects precedence no more than build metadata does - it names where a
        // release was published, not which release is newer.
        let (core, counter) = match core.rsplit_once('.') {
            Some((leading, last)) => match last.split_once('_') {
                Some((channel, counter))
                    if !channel.is_empty()
                        && channel.chars().all(|c| c.is_ascii_lowercase())
                        && !counter.is_empty()
                        && counter.chars().all(|c| c.is_ascii_digit()) =>
                {
                    (leading, Some(counter))
                }
                _ => (core, None),
            },
            None => (core, None),
        };

        let mut core = core
            .split('.')
            .map(|component| component.parse::<u64>().ok())
            .collect::<Option<Vec<_>>>()?;
        if let Some(counter) = counter {
            core.push(counter.parse().ok()?);
        }

        let prerelease = match prerelease {
            Some(prerelease) => prerelease
                .split('.')
                .map(|identifier| {
                    if identifier.is_empty() {
                        None
                    } else if let Ok(number) = identifier.parse::<u64>() {
                        Some(PrereleaseIdentifier::Numeric(number))
                    } else {
                        Some(PrereleaseIdentifier::Alphanumeric(identifier.to_owned()))
                    }
                })
                .collect::<Option<Vec<_>>>()?,
            None => Vec::new(),
        };

        Some(Self { core, prerelease })
    }
}

impl Ord for ReleaseTag {
    fn cmp(&self, other: &Self) -> Ordering {
        // A tag with fewer components is that tag with zeroes appended, so
        // `v0.2` and `v0.2.0` are the same release.
        for index in 0..self.core.len().max(other.core.len()) {
            let ours = self.core.get(index).copied().unwrap_or(0);
            let theirs = other.core.get(index).copied().unwrap_or(0);
            match ours.cmp(&theirs) {
                Ordering::Equal => {}
                ordering => return ordering,
            }
        }

        // A prerelease comes before the release it leads to.
        match (self.prerelease.is_empty(), other.prerelease.is_empty()) {
            (true, false) => Ordering::Greater,
            (false, true) => Ordering::Less,
            _ => self.prerelease.cmp(&other.prerelease),
        }
    }
}

impl PartialOrd for ReleaseTag {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// The installer this platform needs out of a release, named the way the
/// bundle scripts name it. `None` on a target nothing is built for.
pub fn installer_asset_name() -> Option<&'static str> {
    if cfg!(windows) {
        if cfg!(target_arch = "aarch64") {
            Some("PolarisTerminalSetup-arm64.exe")
        } else if cfg!(target_arch = "x86_64") {
            Some("PolarisTerminalSetup.exe")
        } else {
            None
        }
    } else if cfg!(target_os = "macos") {
        Some("PolarisTerminal.dmg")
    } else if cfg!(target_os = "linux") && cfg!(target_arch = "x86_64") {
        Some("PolarisTerminal-x86_64.AppImage")
    } else {
        None
    }
}

/// The subset of GitHub's reference payload that matters here.
#[derive(Debug, Deserialize)]
struct GitRef {
    /// `refs/tags/terminal-v...`.
    #[serde(rename = "ref")]
    name: String,
}

/// The release tags among `refs`, newest first. A tag this cannot order is
/// left out rather than guessed at.
fn newest_release_tags(refs: &[GitRef]) -> Vec<&str> {
    let mut tags: Vec<&str> = refs
        .iter()
        .filter_map(|git_ref| git_ref.name.strip_prefix("refs/tags/"))
        .filter(|tag| tag.starts_with(TAG_PREFIX) && ReleaseTag::parse(tag).is_some())
        .collect();
    tags.sort_by(|left, right| compare_release_tags(right, left).unwrap_or(Ordering::Equal));
    tags
}

/// The subset of GitHub's release payload that matters here.
#[derive(Debug, Deserialize)]
struct LatestRelease {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<ReleaseAsset>,
}

#[derive(Debug, Deserialize)]
struct ReleaseAsset {
    name: String,
    /// `sha256:<hex>`, computed by GitHub when the file was uploaded. Absent on
    /// assets uploaded before GitHub started recording it.
    #[serde(default)]
    digest: Option<String>,
}

/// The lowercase hex SHA-256 out of GitHub's `sha256:<hex>` digest, or `None`
/// for any other algorithm or a malformed value.
fn sha256_from_digest(digest: &str) -> Option<String> {
    let hex = digest.strip_prefix("sha256:")?;
    (hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit()))
        .then(|| hex.to_ascii_lowercase())
}

/// Whether `bytes` are the installer GitHub recorded, by its SHA-256. With no
/// digest to compare against there is nothing to refuse, so it passes.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub fn installer_matches(bytes: &[u8], expected_sha256: Option<&str>) -> bool {
    expected_sha256.is_none_or(|expected| hex::encode(Sha256::digest(bytes)) == expected)
}

/// The installer digest of the release the last check offered, by the version
/// it reports. The update travels to the downloader as a `VersionInfo`, which
/// has no field for it.
static INSTALLER_SHA256: Mutex<Option<(String, String)>> = Mutex::new(None);

/// The SHA-256 GitHub recorded for this platform's installer in the release
/// reporting `version`, if the last check found one.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub fn expected_installer_sha256(version: &str) -> Option<String> {
    INSTALLER_SHA256
        .lock()
        .as_ref()
        .filter(|(offered, _)| offered == version)
        .map(|(_, sha256)| sha256.clone())
}

/// One GET against the GitHub API, parsed as `T`.
async fn get_github_json<T: serde::de::DeserializeOwned>(
    client: &http_client::Client,
    url: &str,
) -> Result<T> {
    client
        .get(url)
        // GitHub rejects an API request with no user agent.
        .header("User-Agent", "polaris-terminal-autoupdate")
        .header("Accept", "application/vnd.github+json")
        .timeout(FETCH_TIMEOUT)
        .send()
        .await
        .context("failed to reach the GitHub API")?
        .error_for_status()
        .context("the GitHub API returned an error")?
        .json()
        .await
        .context("failed to parse the GitHub API payload")
}

/// Why a release was passed over.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SkipKind {
    /// Published, but without the installer this platform needs - its build is
    /// still running, or failed.
    NoInstaller,
    /// A draft or a prerelease: not something to offer anybody.
    NotReady,
    /// No release could be read for the tag: it is still a draft (which GitHub
    /// hides from an unauthenticated caller), not created yet, or unreachable.
    NoRelease,
}

/// A release newer than the one offered, and why it was passed over.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Skipped {
    /// The tag, `terminal-v...`.
    pub tag: String,
    pub kind: SkipKind,
}

/// The release to offer, and the newest one passed over for it, if any.
#[derive(Clone, Debug)]
pub struct ReleaseCheck {
    pub version: VersionInfo,
    /// A newer release that is not usable on this platform yet. Present so the
    /// settings page can say why it is staying on an older version instead of
    /// claiming it is up to date.
    pub held_back: Option<Skipped>,
    /// The SHA-256 of this platform's installer in the release offered, as
    /// GitHub recorded it, for the download to be checked against.
    pub installer_sha256: Option<String>,
}

/// None of the newest releases can be installed here. Typed so that what the
/// settings page says can name the version and the reason.
#[derive(Debug)]
pub struct NoUsableRelease {
    pub skipped: Vec<Skipped>,
}

impl std::fmt::Display for NoUsableRelease {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "no usable terminal release among")?;
        for skipped in &self.skipped {
            write!(f, " {} ({:?})", skipped.tag, skipped.kind)?;
        }
        Ok(())
    }
}

impl std::error::Error for NoUsableRelease {}

/// Why `release` cannot be offered to this platform, if it cannot.
fn unusable_release(release: &LatestRelease, asset: &str) -> Option<SkipKind> {
    // Offering someone a draft or a prerelease is worse than offering nothing.
    if release.draft || release.prerelease {
        return Some(SkipKind::NotReady);
    }
    // A release can be public before every installer is on it: the release
    // workflow now publishes only once all of them are, but releases cut
    // before that were published by whichever platform finished first, and
    // one can still be published by hand. Offering it here would download a
    // file that is not there - and a platform whose build failed outright would
    // be offered it forever.
    if !release
        .assets
        .iter()
        .any(|published| published.name == asset)
    {
        return Some(SkipKind::NoInstaller);
    }
    None
}

/// The newest usable release among `lookups` (newest first, `None` where no
/// release could be read for the tag), with the newest one passed over for it.
fn choose_release<I>(lookups: I, asset: &str) -> Result<ReleaseCheck, NoUsableRelease>
where
    I: IntoIterator<Item = (String, Option<LatestRelease>)>,
{
    let mut skipped = Vec::new();
    for (tag, release) in lookups {
        let kind = match &release {
            None => SkipKind::NoRelease,
            Some(release) => match unusable_release(release, asset) {
                None => {
                    return Ok(ReleaseCheck {
                        version: version_from_tag(&release.tag_name),
                        held_back: skipped.into_iter().next(),
                        installer_sha256: release
                            .assets
                            .iter()
                            .find(|published| published.name == asset)
                            .and_then(|published| published.digest.as_deref())
                            .and_then(sha256_from_digest),
                    });
                }
                Some(kind) => kind,
            },
        };
        skipped.push(Skipped { tag, kind });
    }
    Err(NoUsableRelease { skipped })
}

/// What the settings page says after a check that offered nothing new, or
/// `None` when "Up to date" is the truth.
///
/// A newer release this platform cannot install yet used to be invisible:
/// the check kept the current version, which is right, and the page then said
/// "Up to date", which was not - so somebody who had seen the new version on
/// the Downloads page had no way to know why it never arrived.
pub fn check_note(result: &Result<ReleaseCheck>, current: Option<&str>) -> Option<String> {
    let held_back = match result {
        Ok(check) => check.held_back.as_ref(),
        Err(error) => match error.downcast_ref::<NoUsableRelease>() {
            Some(none) => none.skipped.first(),
            // Trying again changes nothing on a system no installer is built
            // for, so the sentence must not promise that it will.
            None if installer_asset_name().is_none() => {
                return Some(
                    "No installer of Polaris Terminal is published for this system, so it cannot update itself here."
                        .to_owned(),
                );
            }
            None => {
                return Some(
                    "Could not check for updates just now. Polaris Terminal will try again shortly."
                        .to_owned(),
                );
            }
        },
    }?;
    // A release passed over that is not newer than what is installed changes
    // nothing for this install.
    if let Some(current) = current
        && compare_release_tags(&held_back.tag, current) != Some(Ordering::Greater)
    {
        return None;
    }
    let version = held_back
        .tag
        .strip_prefix(TAG_PREFIX)
        .unwrap_or(&held_back.tag);
    Some(match held_back.kind {
        SkipKind::NoInstaller => format!(
            "Version {version} has no installer for this system yet. Staying on this version and checking again shortly."
        ),
        SkipKind::NotReady | SkipKind::NoRelease => format!(
            "Version {version} is still being published. Staying on this version and checking again shortly."
        ),
    })
}

/// The most recent terminal release this platform can install, as a
/// `VersionInfo` so it travels through the same reporting path as any other
/// update check, with the newer release it passed over, if any.
pub async fn fetch_latest_release_version(client: &http_client::Client) -> Result<ReleaseCheck> {
    let Some(asset) = installer_asset_name() else {
        anyhow::bail!("no installer is published for this platform");
    };

    let refs: Vec<GitRef> = get_github_json(client, TERMINAL_TAGS_API)
        .await
        .context("failed to list the terminal release tags")?;
    let tags = newest_release_tags(&refs);
    if tags.is_empty() {
        anyhow::bail!("no terminal release has been tagged yet");
    }

    let mut lookups = Vec::new();
    for tag in tags.into_iter().take(RELEASES_TRIED) {
        let release: Option<LatestRelease> =
            match get_github_json(client, &format!("{RELEASE_BY_TAG_API}/{tag}")).await {
                Ok(release) => Some(release),
                // A tag is pushed before its release is published, so the
                // newest tag having none yet is ordinary.
                Err(error) => {
                    log::info!("no release readable for {tag}: {error:#}");
                    None
                }
            };
        let usable = release
            .as_ref()
            .is_some_and(|release| unusable_release(release, asset).is_none());
        lookups.push((tag.to_owned(), release));
        if usable {
            break;
        }
    }
    let check = choose_release(lookups, asset)?;
    *INSTALLER_SHA256.lock() = check
        .installer_sha256
        .clone()
        .map(|sha256| (check.version.version.clone(), sha256));
    Ok(check)
}

#[cfg(test)]
#[path = "github_tests.rs"]
mod tests;
