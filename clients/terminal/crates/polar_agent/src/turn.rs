//! One streamed Chat Completions answer as the multi-agent events the
//! terminal already applies: `Init`, the root task when the conversation is
//! new, the inputs echoed into the task, the text as it arrives, the tool
//! calls at the end, then `Finished`.

use std::collections::BTreeMap;

use serde_json::Value;
use warp_multi_agent_api as api;

use api::message::Message as Kind;
use api::message::tool_call::Tool;
use api::response_event::Type as EventType;
use api::response_event::stream_finished::Reason;

use crate::chat;

#[derive(Default)]
struct PartialCall {
    id: String,
    name: String,
    arguments: String,
}

pub struct Turn {
    task_id: String,
    request_id: String,
    text_id: Option<String>,
    reasoning_id: Option<String>,
    calls: BTreeMap<u64, PartialCall>,
}

fn event(kind: EventType) -> api::ResponseEvent {
    api::ResponseEvent { r#type: Some(kind) }
}

fn actions(actions: Vec<api::client_action::Action>) -> api::ResponseEvent {
    event(EventType::ClientActions(
        api::response_event::ClientActions {
            actions: actions
                .into_iter()
                .map(|action| api::ClientAction {
                    action: Some(action),
                })
                .collect(),
        },
    ))
}

fn add(task_id: &str, messages: Vec<api::Message>) -> api::ResponseEvent {
    actions(vec![api::client_action::Action::AddMessagesToTask(
        api::client_action::AddMessagesToTask {
            task_id: task_id.to_owned(),
            messages,
        },
    )])
}

fn append(task_id: &str, message: api::Message, path: &str) -> api::ResponseEvent {
    actions(vec![api::client_action::Action::AppendToMessageContent(
        api::client_action::AppendToMessageContent {
            task_id: task_id.to_owned(),
            message: Some(message),
            mask: Some(prost_types::FieldMask {
                paths: vec![path.to_owned()],
            }),
        },
    )])
}

/// The last event of a turn that failed, in words the terminal shows.
pub fn failed(message: impl Into<String>) -> api::ResponseEvent {
    finished(Reason::InternalError(
        api::response_event::stream_finished::InternalError {
            message: message.into(),
        },
    ))
}

fn finished(reason: Reason) -> api::ResponseEvent {
    event(EventType::Finished(api::response_event::StreamFinished {
        reason: Some(reason),
        ..Default::default()
    }))
}

impl Turn {
    /// Opens the turn. Returns the turn, the events to apply before the model
    /// answers, and the Chat Completions body to send.
    pub fn start(request: &api::Request) -> (Self, Vec<api::ResponseEvent>, Value) {
        let request_id = uuid::Uuid::new_v4().to_string();
        let conversation_id = request
            .metadata
            .as_ref()
            .map(|metadata| metadata.conversation_id.clone())
            .filter(|id| !id.is_empty())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let tasks = request
            .task_context
            .as_ref()
            .map(|context| context.tasks.as_slice())
            .unwrap_or_default();
        let root = tasks.iter().find(|task| {
            task.dependencies
                .as_ref()
                .is_none_or(|dependencies| dependencies.parent_task_id.is_empty())
        });

        let mut events = vec![event(EventType::Init(api::response_event::StreamInit {
            conversation_id,
            request_id: request_id.clone(),
            run_id: String::new(),
        }))];
        let task_id = match root {
            Some(task) => task.id.clone(),
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                events.push(actions(vec![api::client_action::Action::CreateTask(
                    api::client_action::CreateTask {
                        task: Some(api::Task {
                            id: id.clone(),
                            ..Default::default()
                        }),
                    },
                )]));
                id
            }
        };
        let history: Vec<api::Message> = root.map(|task| task.messages.clone()).unwrap_or_default();
        let new = chat::input_messages(request, &task_id, &request_id);
        let body = chat::body(request, &history, &new);
        if !new.is_empty() {
            events.push(add(&task_id, new));
        }
        let turn = Self {
            task_id,
            request_id,
            text_id: None,
            reasoning_id: None,
            calls: BTreeMap::new(),
        };
        (turn, events, body)
    }

    fn text(&mut self, delta: &str, reasoning: bool) -> api::ResponseEvent {
        let slot = if reasoning {
            &mut self.reasoning_id
        } else {
            &mut self.text_id
        };
        let kind = if reasoning {
            Kind::AgentReasoning(api::message::AgentReasoning {
                reasoning: delta.to_owned(),
                ..Default::default()
            })
        } else {
            Kind::AgentOutput(api::message::AgentOutput {
                text: delta.to_owned(),
            })
        };
        match slot {
            Some(id) => {
                let mut message = chat::message(&self.task_id, &self.request_id, kind);
                message.id = id.clone();
                append(
                    &self.task_id,
                    message,
                    if reasoning {
                        "agent_reasoning.reasoning"
                    } else {
                        "agent_output.text"
                    },
                )
            }
            None => {
                let message = chat::message(&self.task_id, &self.request_id, kind);
                *slot = Some(message.id.clone());
                add(&self.task_id, vec![message])
            }
        }
    }

    /// Applies one `chat.completion.chunk`. An error frame is `Err` with the
    /// sentence to show.
    pub fn chunk(&mut self, chunk: &Value) -> Result<Vec<api::ResponseEvent>, String> {
        if let Some(error) = chunk.get("error") {
            let message = error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Polar could not answer.");
            return Err(message.to_owned());
        }
        let mut events = Vec::new();
        let choices = chunk.get("choices").and_then(Value::as_array);
        for choice in choices.into_iter().flatten() {
            let Some(delta) = choice.get("delta") else {
                continue;
            };
            if let Some(text) = delta
                .get("reasoning_content")
                .and_then(Value::as_str)
                .filter(|t| !t.is_empty())
            {
                events.push(self.text(text, true));
            }
            if let Some(text) = delta
                .get("content")
                .and_then(Value::as_str)
                .filter(|t| !t.is_empty())
            {
                events.push(self.text(text, false));
            }
            for call in delta
                .get("tool_calls")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let index = call.get("index").and_then(Value::as_u64).unwrap_or(0);
                let partial = self.calls.entry(index).or_default();
                if let Some(id) = call.get("id").and_then(Value::as_str) {
                    partial.id = id.to_owned();
                }
                if let Some(function) = call.get("function") {
                    if let Some(name) = function.get("name").and_then(Value::as_str) {
                        partial.name.push_str(name);
                    }
                    if let Some(arguments) = function.get("arguments").and_then(Value::as_str) {
                        partial.arguments.push_str(arguments);
                    }
                }
            }
        }
        Ok(events)
    }

    /// Closes the turn: the tool calls the model asked for, then `Finished`.
    pub fn finish(self) -> Vec<api::ResponseEvent> {
        let mut messages = Vec::new();
        let mut unreadable = Vec::new();
        for partial in self.calls.into_values() {
            match tool(&partial.name, &partial.arguments) {
                Some(tool) => {
                    let id = if partial.id.is_empty() {
                        uuid::Uuid::new_v4().to_string()
                    } else {
                        partial.id
                    };
                    messages.push(chat::message(
                        &self.task_id,
                        &self.request_id,
                        Kind::ToolCall(api::message::ToolCall {
                            tool_call_id: id,
                            tool: Some(tool),
                        }),
                    ));
                }
                None => unreadable.push(partial.name),
            }
        }
        if !unreadable.is_empty() {
            messages.push(chat::message(
                &self.task_id,
                &self.request_id,
                Kind::AgentOutput(api::message::AgentOutput {
                    text: format!(
                        "\n\nThe model asked for a tool it cannot use here: {}.",
                        unreadable.join(", ")
                    ),
                }),
            ));
        }
        let mut events = Vec::new();
        if !messages.is_empty() {
            events.push(add(&self.task_id, messages));
        }
        events.push(finished(Reason::Done(
            api::response_event::stream_finished::Done {},
        )));
        events
    }
}

fn strings(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn string(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// A finished tool call as the terminal's own tool, or `None` when it names
/// a tool that was not offered or its arguments are not an object.
pub fn tool(name: &str, arguments: &str) -> Option<Tool> {
    use api::message::tool_call::{self as call, apply_file_diffs as diffs};
    let args: Value = serde_json::from_str(if arguments.trim().is_empty() {
        "{}"
    } else {
        arguments
    })
    .ok()?;
    if !args.is_object() {
        return None;
    }
    let flag = |key: &str| args.get(key).and_then(Value::as_bool).unwrap_or(false);
    Some(match name {
        chat::RUN_SHELL_COMMAND => {
            let command = string(&args, "command");
            if command.trim().is_empty() {
                return None;
            }
            Tool::RunShellCommand(call::RunShellCommand {
                command,
                is_read_only: flag("is_read_only"),
                is_risky: flag("is_risky"),
                ..Default::default()
            })
        }
        chat::READ_FILES => Tool::ReadFiles(call::ReadFiles {
            files: strings(&args, "paths")
                .into_iter()
                .map(|name| call::read_files::File {
                    name,
                    line_ranges: Vec::new(),
                })
                .collect(),
        }),
        chat::GREP => Tool::Grep(call::Grep {
            queries: strings(&args, "queries"),
            path: string(&args, "path"),
        }),
        chat::FILE_GLOB => Tool::FileGlobV2(call::FileGlobV2 {
            patterns: strings(&args, "patterns"),
            search_dir: string(&args, "search_dir"),
            ..Default::default()
        }),
        chat::APPLY_FILE_DIFFS => {
            let objects = |key: &str| -> Vec<Value> {
                args.get(key)
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default()
            };
            Tool::ApplyFileDiffs(call::ApplyFileDiffs {
                summary: string(&args, "summary"),
                diffs: objects("diffs")
                    .iter()
                    .map(|d| diffs::FileDiff {
                        file_path: string(d, "file_path"),
                        search: string(d, "search"),
                        replace: string(d, "replace"),
                    })
                    .collect(),
                new_files: objects("new_files")
                    .iter()
                    .map(|f| diffs::NewFile {
                        file_path: string(f, "file_path"),
                        content: string(f, "content"),
                        allow_overwrite: false,
                    })
                    .collect(),
                deleted_files: strings(&args, "deleted_files")
                    .into_iter()
                    .map(|file_path| diffs::DeleteFile { file_path })
                    .collect(),
                ..Default::default()
            })
        }
        _ => return None,
    })
}
