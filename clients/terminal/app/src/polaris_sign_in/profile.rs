//! Who a host says its key belongs to, and whether it answers at all.
//!
//! `GET /api/v1/me` names the account and the build the host runs;
//! `GET /api/v1/me/avatar` is its photo. A host older than either answers 404,
//! which is a reachable host with less to show, never an error: the terminal
//! faces Polaris instances of every age.

use std::time::Duration;

use base64::Engine as _;
use serde::Deserialize;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// A photo larger than this is drawn as initials instead. The host keeps
/// avatars under 2 MB; this leaves room for a PNG rendition.
const MAX_AVATAR_BYTES: usize = 4 * 1024 * 1024;
const AVATAR_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/// The account a host's key acts as.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Profile {
    pub name: Option<String>,
    pub email: Option<String>,
    pub username: Option<String>,
}

impl Profile {
    /// The name to show: the person's name, else the user name, else the email.
    pub fn display_name(&self) -> Option<&str> {
        [&self.name, &self.username, &self.email]
            .into_iter()
            .flatten()
            .map(String::as_str)
            .find(|value| !value.trim().is_empty())
    }
}

/// What the terminal last learned about one host.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HostStatus {
    /// Not asked yet, or the answer has not come back.
    Checking,
    /// The host did not answer.
    Unreachable,
    /// The host answered but no longer accepts the key: revoked on its
    /// Sessions screen, or expired. Signing in again fixes it.
    SignedOut,
    /// Signed in. `profile` is `None` on a host too old to say who.
    SignedIn {
        profile: Option<Profile>,
        version: Option<String>,
        /// The photo as a `data:` URI, ready for the avatar.
        avatar: Option<String>,
    },
}

#[derive(Deserialize)]
struct MeAnswer {
    user: MeUser,
    #[serde(default)]
    instance: Option<MeInstance>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MeUser {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    username: Option<String>,
}

#[derive(Deserialize)]
struct MeInstance {
    #[serde(default)]
    version: Option<String>,
}

fn clean(value: Option<String>, longest: usize) -> Option<String> {
    let value: String = value?
        .chars()
        .filter(|char| !char.is_control())
        .take(longest)
        .collect();
    let value = value.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

/// Reads `GET /api/v1/me`. Anything malformed is `None`, never a panic: the
/// body comes from a server.
pub fn read_me(body: &str) -> Option<(Profile, Option<String>)> {
    let answer: MeAnswer = serde_json::from_str(body).ok()?;
    let profile = Profile {
        name: clean(answer.user.name, 120),
        email: clean(answer.user.email, 254),
        username: clean(answer.user.username, 64),
    };
    let version =
        clean(answer.instance.and_then(|instance| instance.version), 40).filter(|version| {
            version
                .chars()
                .all(|char| char.is_ascii_alphanumeric() || ".-+_".contains(char))
        });
    Some((profile, version))
}

/// The photo as a `data:` URI, or `None` for a type or size the avatar will
/// not draw.
pub fn avatar_data_uri(content_type: Option<&str>, bytes: &[u8]) -> Option<String> {
    let mime = content_type?.split(';').next()?.trim().to_ascii_lowercase();
    if !AVATAR_TYPES.contains(&mime.as_str()) || bytes.is_empty() || bytes.len() > MAX_AVATAR_BYTES
    {
        return None;
    }
    let payload = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{mime};base64,{payload}"))
}

/// Asks a host who its key belongs to, and for the photo when `with_avatar`.
pub async fn fetch(origin: String, key: String, with_avatar: bool) -> HostStatus {
    let client = http_client::Client::new();
    let response = client
        .get(format!("{origin}/api/v1/me"))
        .header("user-agent", super::user_agent())
        .bearer_auth(&key)
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await;
    let Ok(response) = response else {
        return HostStatus::Unreachable;
    };
    let (profile, version) = match response.status().as_u16() {
        401 => return HostStatus::SignedOut,
        200 => match response.text().await.ok().as_deref().and_then(read_me) {
            Some((profile, version)) => (Some(profile), version),
            None => (None, None),
        },
        // An older host: reachable, the key still works for what it serves.
        404 => (None, None),
        _ => return HostStatus::Unreachable,
    };
    let avatar = if with_avatar {
        fetch_avatar(&client, &origin, &key).await
    } else {
        None
    };
    HostStatus::SignedIn {
        profile,
        version,
        avatar,
    }
}

async fn fetch_avatar(client: &http_client::Client, origin: &str, key: &str) -> Option<String> {
    let response = client
        .get(format!("{origin}/api/v1/me/avatar"))
        .header("user-agent", super::user_agent())
        .header("accept", "image/png, image/jpeg")
        .bearer_auth(key)
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await
        .ok()?;
    if response.status().as_u16() != 200 {
        return None;
    }
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let bytes = response.bytes().await.ok()?;
    avatar_data_uri(content_type.as_deref(), &bytes)
}

#[cfg(test)]
#[path = "profile_tests.rs"]
mod tests;
