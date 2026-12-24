//! The terminal's agent on Polar.
//!
//! Rook's built-in agent sent every turn to a vendor server that ran the model
//! and decided the tool calls. Here the turn is answered by the signed-in
//! Polaris instance's `/api/v1/chat/completions` with the terminal's own key,
//! and translated into the same multi-agent events, so the terminal's
//! conversation, approvals and tool execution stay as they are. The loop is the
//! terminal's: it runs the tool calls of one turn and sends their results as
//! the next request, which comes back here.

mod chat;
mod custom;
mod models;
mod turn;

pub use chat::{body, model, render_result, tools};
pub use custom::{CustomRoute, UNSUPPORTED_SCHEMA, custom_route};
pub use models::{Model, list_models, parse_models};
pub use turn::{Turn, failed, tool};

use futures::StreamExt as _;
use futures::stream::BoxStream;
use reqwest_eventsource::{Event, EventSource};
use warp_multi_agent_api as api;

/// The instance and key a turn is sent with.
#[derive(Clone)]
pub struct Endpoint {
    /// `https://host[:port]`, no trailing slash.
    pub origin: String,
    pub key: String,
}

impl std::fmt::Debug for Endpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Endpoint")
            .field("origin", &self.origin)
            .field("key", &"<redacted>")
            .finish()
    }
}

pub type Events = BoxStream<'static, api::ResponseEvent>;

/// The sentence shown when the terminal is not signed in.
pub const SIGNED_OUT: &str = "Sign in to Polaris in Settings > Account to use the assistant.";

fn is_passive(request: &api::Request) -> bool {
    matches!(
        request
            .input
            .as_ref()
            .and_then(|input| input.r#type.as_ref()),
        Some(api::request::input::Type::GeneratePassiveSuggestions(_))
    )
}

/// What the person reads when the instance answers a turn with an error status.
pub fn status_words(status: u16) -> String {
    match status {
        401 => {
            "Polaris did not accept this terminal's sign-in. Sign in again in Settings > Account."
                .to_owned()
        }
        403 => "Your Polaris account has no access to Polar. If an administrator allows it, sign in again in Settings > Account."
            .to_owned(),
        404 => "This Polaris does not offer the assistant yet. Update it from Settings on Polaris."
            .to_owned(),
        429 => "Too many requests for now. Try again in a minute.".to_owned(),
        _ => format!("Polaris could not answer (HTTP {status}). Try again."),
    }
}

/// Answers one multi-agent request. Never fails to open: a problem is the
/// stream's last event, a `Finished` with the sentence to show.
pub fn run(client: reqwest::Client, endpoint: Option<Endpoint>, request: api::Request) -> Events {
    // Prompt suggestions are not offered on Polar: finish with nothing to suggest.
    if is_passive(&request) {
        let done = api::response_event::stream_finished::Reason::Done(Default::default());
        let finished = api::ResponseEvent {
            r#type: Some(api::response_event::Type::Finished(
                api::response_event::StreamFinished {
                    reason: Some(done),
                    ..Default::default()
                },
            )),
        };
        return futures::stream::iter([finished]).boxed();
    }
    let (turn, opening, mut body) = Turn::start(&request);
    // A model on the person's own endpoint goes there; every other one to Polar.
    let (url, key) = match custom_route(&request) {
        Err(words) => {
            return futures::stream::iter(opening.into_iter().chain([failed(words)])).boxed();
        }
        Ok(Some(route)) => {
            body["model"] = serde_json::Value::String(route.slug);
            (route.url, route.key)
        }
        Ok(None) => {
            let Some(endpoint) = endpoint else {
                return futures::stream::iter(opening.into_iter().chain([failed(SIGNED_OUT)]))
                    .boxed();
            };
            let url = format!(
                "{}/api/v1/chat/completions",
                endpoint.origin.trim_end_matches('/')
            );
            (url, endpoint.key)
        }
    };
    let builder = client.post(url).bearer_auth(&key).json(&body);
    let source = match EventSource::new(builder) {
        Ok(source) => source,
        Err(_) => {
            return futures::stream::iter(
                opening
                    .into_iter()
                    .chain([failed("The request could not be built.")]),
            )
            .boxed();
        }
    };

    let state = (source, Some(turn), false);
    let answer = futures::stream::unfold(state, |(mut source, mut turn, done)| async move {
        if done {
            return None;
        }
        loop {
            let current = turn.as_mut()?;
            match source.next().await {
                Some(Ok(Event::Open)) => continue,
                Some(Ok(Event::Message(message))) => {
                    if message.data.trim() == "[DONE]" {
                        source.close();
                        let events = turn.take().map(Turn::finish).unwrap_or_default();
                        return Some((events, (source, None, true)));
                    }
                    let Ok(chunk) = serde_json::from_str::<serde_json::Value>(&message.data) else {
                        continue;
                    };
                    match current.chunk(&chunk) {
                        Ok(events) if events.is_empty() => continue,
                        Ok(events) => return Some((events, (source, turn, false))),
                        Err(words) => {
                            source.close();
                            return Some((vec![failed(words)], (source, None, true)));
                        }
                    }
                }
                Some(Err(reqwest_eventsource::Error::StreamEnded)) | None => {
                    // A stream that ends without `[DONE]` still delivered what it sent.
                    source.close();
                    let events = turn.take().map(Turn::finish).unwrap_or_default();
                    return Some((events, (source, None, true)));
                }
                Some(Err(reqwest_eventsource::Error::InvalidStatusCode(status, _))) => {
                    source.close();
                    return Some((
                        vec![failed(status_words(status.as_u16()))],
                        (source, None, true),
                    ));
                }
                Some(Err(_)) => {
                    source.close();
                    return Some((
                        vec![failed(
                            "Polaris could not be reached. Check the connection and try again.",
                        )],
                        (source, None, true),
                    ));
                }
            }
        }
    })
    .flat_map(futures::stream::iter);

    futures::stream::iter(opening).chain(answer).boxed()
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
