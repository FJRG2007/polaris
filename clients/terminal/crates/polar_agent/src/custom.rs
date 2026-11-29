//! A model from the person's own endpoint (Settings > AI > custom endpoints)
//! runs on the same loop as Polar: the request carries the endpoint in
//! `settings.custom_model_providers`, and the selected model's `config_key`
//! names it in `model_config.base`. The turn then goes straight to that
//! endpoint's Chat Completions with its own key; Polaris is not involved and
//! no sign-in is needed.

use warp_multi_agent_api as api;

use api::request::settings::custom_model_providers::CustomEndpointSchema;

/// Where a custom model's turn is sent.
#[derive(Clone, PartialEq, Eq)]
pub struct CustomRoute {
    pub url: String,
    pub key: String,
    /// The model name the endpoint knows it by.
    pub slug: String,
}

impl std::fmt::Debug for CustomRoute {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CustomRoute")
            .field("url", &self.url)
            .field("key", &"<redacted>")
            .field("slug", &self.slug)
            .finish()
    }
}

/// The sentence shown for an endpoint whose protocol this loop does not speak.
pub const UNSUPPORTED_SCHEMA: &str = "This endpoint's protocol is not supported by the assistant yet. Set it to OpenAI Chat Completions in Settings > AI.";

/// `Ok(None)` when the selected model is not a custom one. Pure.
pub fn custom_route(request: &api::Request) -> Result<Option<CustomRoute>, &'static str> {
    let selected = crate::chat::model(request);
    let Some(providers) = request
        .settings
        .as_ref()
        .and_then(|settings| settings.custom_model_providers.as_ref())
    else {
        return Ok(None);
    };
    for provider in &providers.providers {
        let Some(model) = provider
            .models
            .iter()
            .find(|model| !model.config_key.is_empty() && model.config_key == selected)
        else {
            continue;
        };
        if provider.schema != CustomEndpointSchema::OpenaiChatCompletions as i32 {
            return Err(UNSUPPORTED_SCHEMA);
        }
        let base = provider.base_url.trim().trim_end_matches('/');
        let url = if base.ends_with("/chat/completions") {
            base.to_owned()
        } else {
            format!("{base}/chat/completions")
        };
        return Ok(Some(CustomRoute {
            url,
            key: provider.api_key.clone(),
            slug: model.slug.clone(),
        }));
    }
    Ok(None)
}
