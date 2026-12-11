use serde_json::json;
use warp_multi_agent_api as api;

use super::*;
use api::client_action::Action;
use api::message::Message as Kind;
use api::response_event::Type as EventType;

fn query_request(query: &str, tasks: Vec<api::Task>, tools: &[api::ToolType]) -> api::Request {
    use api::request::input::user_inputs::{UserInput, user_input::Input};
    api::Request {
        task_context: Some(api::request::TaskContext { tasks }),
        input: Some(api::request::Input {
            context: None,
            r#type: Some(api::request::input::Type::UserInputs(
                api::request::input::UserInputs {
                    inputs: vec![UserInput {
                        input: Some(Input::UserQuery(api::request::input::UserQuery {
                            query: query.to_owned(),
                            ..Default::default()
                        })),
                    }],
                },
            )),
        }),
        settings: Some(api::request::Settings {
            supported_tools: tools.iter().map(|tool| *tool as i32).collect(),
            ..Default::default()
        }),
        ..Default::default()
    }
}

fn all_actions(events: &[api::ResponseEvent]) -> Vec<Action> {
    events
        .iter()
        .filter_map(|event| match event.r#type.as_ref() {
            Some(EventType::ClientActions(actions)) => Some(actions.actions.clone()),
            _ => None,
        })
        .flatten()
        .filter_map(|action| action.action)
        .collect()
}

#[test]
fn a_new_conversation_creates_the_root_task_and_echoes_the_query() {
    let request = query_request("list the files", vec![], &[api::ToolType::RunShellCommand]);
    let (_, events, body) = Turn::start(&request);
    assert!(matches!(events[0].r#type, Some(EventType::Init(_))));
    let actions = all_actions(&events);
    let Action::CreateTask(create) = &actions[0] else {
        panic!("expected CreateTask first")
    };
    let root = create.task.as_ref().unwrap().id.clone();
    let Action::AddMessagesToTask(added) = &actions[1] else {
        panic!("expected the echoed query")
    };
    assert_eq!(added.task_id, root);
    assert!(
        matches!(&added.messages[0].message, Some(Kind::UserQuery(q)) if q.query == "list the files")
    );

    assert_eq!(body["stream"], json!(true));
    assert_eq!(
        body["messages"][1],
        json!({ "role": "user", "content": "list the files" })
    );
    assert_eq!(body["tools"].as_array().unwrap().len(), 1);
    assert_eq!(
        body["tools"][0]["function"]["name"],
        json!("run_shell_command")
    );
}

#[test]
fn only_the_tools_the_terminal_runs_are_offered() {
    let request = query_request(
        "hi",
        vec![],
        &[
            api::ToolType::Grep,
            api::ToolType::SuggestPlan,
            api::ToolType::FileGlobV2,
        ],
    );
    let names: Vec<String> = tools(&request)
        .iter()
        .map(|tool| tool["function"]["name"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(names, ["grep", "file_glob"]);
    assert!(
        body(&query_request("hi", vec![], &[]), &[], &[])
            .get("tools")
            .is_none()
    );
}

#[test]
fn text_streams_into_one_message_and_tool_calls_land_at_the_end() {
    let request = query_request("run ls", vec![], &[api::ToolType::RunShellCommand]);
    let (mut turn, _, _) = Turn::start(&request);
    let first = turn
        .chunk(&json!({ "choices": [{ "index": 0, "delta": { "content": "Look" } }] }))
        .unwrap();
    let second = turn
        .chunk(&json!({ "choices": [{ "index": 0, "delta": { "content": "ing" } }] }))
        .unwrap();
    let Action::AddMessagesToTask(added) = &all_actions(&first)[0] else {
        panic!()
    };
    let Action::AppendToMessageContent(appended) = &all_actions(&second)[0] else {
        panic!()
    };
    assert_eq!(added.messages[0].id, appended.message.as_ref().unwrap().id);
    assert_eq!(appended.mask.as_ref().unwrap().paths, ["agent_output.text"]);

    turn.chunk(&json!({ "choices": [{ "index": 0, "delta": { "tool_calls": [
        { "index": 0, "id": "call_1", "type": "function", "function": { "name": "run_shell_command", "arguments": "{\"comm" } }
    ] } }] }))
    .unwrap();
    turn.chunk(
        &json!({ "choices": [{ "index": 0, "delta": { "tool_calls": [
        { "index": 0, "function": { "arguments": "and\":\"ls\",\"is_read_only\":true}" } }
    ] } }] }),
    )
    .unwrap();
    let end = turn.finish();
    let Action::AddMessagesToTask(calls) = &all_actions(&end)[0] else {
        panic!()
    };
    let Some(Kind::ToolCall(call)) = &calls.messages[0].message else {
        panic!()
    };
    assert_eq!(call.tool_call_id, "call_1");
    let Some(api::message::tool_call::Tool::RunShellCommand(run)) = &call.tool else {
        panic!()
    };
    assert_eq!(run.command, "ls");
    assert!(run.is_read_only);
    assert!(matches!(
        end.last().unwrap().r#type,
        Some(EventType::Finished(api::response_event::StreamFinished {
            reason: Some(api::response_event::stream_finished::Reason::Done(_)),
            ..
        }))
    ));
}

#[test]
fn an_error_frame_becomes_the_sentence_to_show() {
    let (mut turn, _, _) = Turn::start(&query_request("x", vec![], &[]));
    let error = turn.chunk(&json!({ "error": { "message": "No model is available." } }));
    assert_eq!(error.unwrap_err(), "No model is available.");
}

#[test]
fn a_tool_that_was_not_offered_or_has_bad_arguments_is_refused() {
    assert!(tool("use_computer", "{}").is_none());
    assert!(tool("run_shell_command", "not json").is_none());
    assert!(tool("run_shell_command", "{\"command\":\"  \"}").is_none());
    assert!(tool("read_files", "{\"paths\":[\"a.rs\"]}").is_some());
}

#[test]
fn history_and_results_rebuild_the_conversation_for_the_model() {
    use api::message::tool_call::{RunShellCommand, Tool};
    let task = "root";
    let msg = |kind: Kind| chat::message(task, "r0", kind);
    let finished = api::RunShellCommandResult {
        command: "ls".to_owned(),
        result: Some(api::run_shell_command_result::Result::CommandFinished(
            api::ShellCommandFinished {
                output: "a.rs".to_owned(),
                exit_code: 0,
                ..Default::default()
            },
        )),
        ..Default::default()
    };
    let history = vec![
        msg(Kind::UserQuery(api::message::UserQuery {
            query: "run ls".to_owned(),
            ..Default::default()
        })),
        msg(Kind::AgentOutput(api::message::AgentOutput {
            text: "Sure.".to_owned(),
        })),
        msg(Kind::ToolCall(api::message::ToolCall {
            tool_call_id: "c1".to_owned(),
            tool: Some(Tool::RunShellCommand(RunShellCommand {
                command: "ls".to_owned(),
                ..Default::default()
            })),
        })),
        msg(Kind::ToolCall(api::message::ToolCall {
            tool_call_id: "c2".to_owned(),
            tool: Some(Tool::RunShellCommand(RunShellCommand {
                command: "pwd".to_owned(),
                ..Default::default()
            })),
        })),
        msg(Kind::ToolCallResult(api::message::ToolCallResult {
            tool_call_id: "c1".to_owned(),
            result: Some(api::message::tool_call_result::Result::RunShellCommand(
                finished,
            )),
            ..Default::default()
        })),
    ];
    let request = query_request("thanks", vec![], &[]);
    let body = body(&request, &history, &[]);
    let messages = body["messages"].as_array().unwrap();
    assert_eq!(messages[1]["content"], json!("run ls"));
    assert_eq!(messages[2]["role"], json!("assistant"));
    assert_eq!(messages[2]["content"], json!("Sure."));
    assert_eq!(messages[2]["tool_calls"].as_array().unwrap().len(), 2);
    assert_eq!(
        messages[3],
        json!({ "role": "tool", "tool_call_id": "c1", "content": "Exit code 0\na.rs" })
    );
    // The call that never got a result is answered before the conversation ends.
    assert_eq!(
        messages[4],
        json!({ "role": "tool", "tool_call_id": "c2", "content": "Not run." })
    );
}

#[test]
fn a_continued_conversation_reuses_its_root_task() {
    let root = api::Task {
        id: "root-1".to_owned(),
        ..Default::default()
    };
    let mut request = query_request("again", vec![root], &[]);
    request.metadata = Some(api::request::Metadata {
        conversation_id: "conv-1".to_owned(),
        ..Default::default()
    });
    let (_, events, _) = Turn::start(&request);
    let Some(EventType::Init(init)) = &events[0].r#type else {
        panic!()
    };
    assert_eq!(init.conversation_id, "conv-1");
    let actions = all_actions(&events);
    assert!(
        !actions
            .iter()
            .any(|action| matches!(action, Action::CreateTask(_)))
    );
    let Action::AddMessagesToTask(added) = &actions[0] else {
        panic!()
    };
    assert_eq!(added.task_id, "root-1");
}

#[test]
fn signed_out_finishes_with_the_sign_in_sentence() {
    let events: Vec<_> = futures::executor::block_on(
        run(
            reqwest::Client::new(),
            None,
            query_request("hi", vec![], &[]),
        )
        .collect(),
    );
    let Some(EventType::Finished(finished)) = &events.last().unwrap().r#type else {
        panic!()
    };
    assert!(matches!(
        &finished.reason,
        Some(api::response_event::stream_finished::Reason::InternalError(e)) if e.message == SIGNED_OUT
    ));
}

#[test]
fn status_words_name_what_to_do() {
    assert!(status_words(401).contains("Sign in again"));
    assert!(status_words(500).contains("500"));
}

#[test]
fn model_list_shows_each_model_once_under_its_plain_id() {
    // The shape of dashboard `modelList()`: a tier id, then for a reasoning
    // model the gateway id, the no-thinking id and the plain id.
    let listing = json!({
        "object": "list",
        "data": [
            {"id": "claude-opus-5-5", "display_name": "Claude Opus 5.5", "owned_by": "polaris"},
            {"id": "anthropic/openai/gpt-x", "display_name": "GPT X (OpenAI)", "owned_by": "openai"},
            {"id": "claude-3-freecc-no-thinking/openai/gpt-x", "display_name": "GPT X (OpenAI) (no thinking)", "owned_by": "openai"},
            {"id": "openai/gpt-x", "display_name": "GPT X (OpenAI)", "owned_by": "openai"},
            {"id": "  ", "display_name": "blank"},
            {"display_name": "no id"}
        ]
    });
    let models = parse_models(&listing);
    let ids: Vec<&str> = models.iter().map(|model| model.id.as_str()).collect();
    assert_eq!(ids, ["claude-opus-5-5", "openai/gpt-x"]);
    assert_eq!(models[1].name, "GPT X (OpenAI)");
    assert_eq!(models[1].owner, "openai");
    assert!(parse_models(&json!({"error": "nope"})).is_empty());
}

fn custom_request(selected: &str, base_url: &str, schema: i32) -> api::Request {
    use api::request::settings::{CustomModelProviders, custom_model_providers as custom};
    let mut request = query_request("hi", vec![], &[]);
    let settings = request.settings.as_mut().unwrap();
    settings.model_config = Some(api::request::settings::ModelConfig {
        base: selected.to_owned(),
        ..Default::default()
    });
    settings.custom_model_providers = Some(CustomModelProviders {
        providers: vec![custom::CustomModelProvider {
            base_url: base_url.to_owned(),
            api_key: "sk-test".to_owned(),
            models: vec![custom::CustomModel {
                slug: "llama-3".to_owned(),
                config_key: "key-1".to_owned(),
                ..Default::default()
            }],
            schema,
        }],
    });
    request
}

#[test]
fn a_custom_model_goes_to_its_own_endpoint() {
    use api::request::settings::custom_model_providers::CustomEndpointSchema as Schema;
    let chat = Schema::OpenaiChatCompletions as i32;
    let route = custom_route(&custom_request(
        "key-1",
        "https://llm.example.test/v1/",
        chat,
    ))
    .unwrap()
    .unwrap();
    assert_eq!(route.url, "https://llm.example.test/v1/chat/completions");
    assert_eq!(route.key, "sk-test");
    assert_eq!(route.slug, "llama-3");
    let full = "https://llm.example.test/v1/chat/completions";
    assert_eq!(
        custom_route(&custom_request("key-1", full, chat))
            .unwrap()
            .unwrap()
            .url,
        full
    );
    // Another selection is Polar's.
    assert_eq!(
        custom_route(&custom_request("openai/gpt-x", full, chat)).unwrap(),
        None
    );
    assert_eq!(
        custom_route(&custom_request(
            "key-1",
            full,
            Schema::AnthropicMessages as i32
        )),
        Err(UNSUPPORTED_SCHEMA)
    );
}

#[test]
fn an_unsupported_custom_endpoint_says_so_even_signed_out() {
    use api::request::settings::custom_model_providers::CustomEndpointSchema as Schema;
    let request = custom_request(
        "key-1",
        "https://llm.example.test/v1",
        Schema::OpenaiResponses as i32,
    );
    let events: Vec<api::ResponseEvent> =
        futures::executor::block_on(run(reqwest::Client::new(), None, request).collect());
    let Some(EventType::Finished(finished)) = &events.last().unwrap().r#type else {
        panic!()
    };
    assert!(matches!(
        &finished.reason,
        Some(api::response_event::stream_finished::Reason::InternalError(e)) if e.message == UNSUPPORTED_SCHEMA
    ));
}
