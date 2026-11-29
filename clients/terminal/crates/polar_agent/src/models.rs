//! The models the signed-in instance offers this terminal's key
//! (`GET /api/v1/models`, dashboard `lib/polar/compat/models.ts`).
//!
//! That listing also carries the forms Claude Code discovers: a
//! `claude-3-freecc-no-thinking/` id for every model and an `anthropic/`
//! gateway id ahead of the plain one. The picker shows each model once, under
//! the plain `provider/model` id an OpenAI-compatible client sends.

use serde_json::Value;

use crate::Endpoint;

/// One entry for the model picker.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Model {
    pub id: String,
    pub name: String,
    /// `polaris` for the tier ids, otherwise the provider (`openai`, `anthropic`, ...).
    pub owner: String,
}

const NO_THINKING_PREFIX: &str = "claude-3-freecc-no-thinking/";

/// The picker's entries in the listing's order. Pure.
pub fn parse_models(listing: &Value) -> Vec<Model> {
    let Some(data) = listing.get("data").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut models: Vec<Model> = Vec::new();
    for item in data {
        let Some(id) = item.get("id").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if id.is_empty() || id.starts_with(NO_THINKING_PREFIX) {
            continue;
        }
        let name = item
            .get("display_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or(id)
            .to_owned();
        let owner = item
            .get("owned_by")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let model = Model {
            id: id.to_owned(),
            name,
            owner,
        };
        // The gateway id comes first under the same name; the plain id after it wins.
        match models.iter_mut().find(|known| known.name == model.name) {
            Some(known) => *known = model,
            None => models.push(model),
        }
    }
    models
}

/// Reads the instance's model listing with the terminal's key.
pub async fn list_models(
    client: &reqwest::Client,
    endpoint: &Endpoint,
) -> Result<Vec<Model>, String> {
    let url = format!("{}/api/v1/models", endpoint.origin.trim_end_matches('/'));
    let response = client
        .get(url)
        .bearer_auth(&endpoint.key)
        .send()
        .await
        .map_err(|error| format!("model list request failed: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("model list answered HTTP {}", status.as_u16()));
    }
    let listing: Value = response
        .json()
        .await
        .map_err(|error| format!("model list was not JSON: {error}"))?;
    Ok(parse_models(&listing))
}
