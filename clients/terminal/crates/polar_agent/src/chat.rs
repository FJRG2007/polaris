//! A multi-agent request as an OpenAI Chat Completions body.
//!
//! The terminal keeps the whole conversation in its tasks, so every turn is
//! rebuilt from them: the history first, then this request's new inputs. The
//! tools offered are the ones the request says the terminal can run, limited to
//! the five it runs without a server (shell, read, grep, glob, edit).

// The terminal still sends and stores the older single-input and `file_glob`
// shapes, so they are read here too.
#![allow(deprecated)]

use serde_json::{Value, json};
use warp_multi_agent_api as api;

use api::message::Message as Kind;
use api::message::tool_call::Tool;
use api::message::tool_call_result::Result as Outcome;
use api::request::input::Type as InputType;
use api::request::input::tool_call_result::Result as InputOutcome;
use api::request::input::user_inputs::user_input::Input as UserInput;

/// The five tools the terminal runs locally, by the name the model sees.
pub const RUN_SHELL_COMMAND: &str = "run_shell_command";
pub const READ_FILES: &str = "read_files";
pub const GREP: &str = "grep";
pub const FILE_GLOB: &str = "file_glob";
pub const APPLY_FILE_DIFFS: &str = "apply_file_diffs";

/// Output kept per tool result; a larger one is cut, and the model is told so.
const RESULT_LIMIT: usize = 64 * 1024;

/// The request's new inputs as the task messages they become. These are added
/// to the task (the terminal shows and keeps them) and sent to the model.
pub fn input_messages(
    request: &api::Request,
    task_id: &str,
    request_id: &str,
) -> Vec<api::Message> {
    let Some(input) = request.input.as_ref() else {
        return Vec::new();
    };
    let context = input.context.clone();
    let kinds: Vec<Kind> = match input.r#type.as_ref() {
        Some(InputType::UserInputs(inputs)) => inputs
            .inputs
            .iter()
            .filter_map(|entry| match entry.input.as_ref()? {
                UserInput::UserQuery(query) => Some(user_query(query, context.clone())),
                UserInput::ToolCallResult(result) => tool_result(result),
                UserInput::CliAgentUserQuery(query) => query
                    .user_query
                    .as_ref()
                    .map(|query| user_query(query, context.clone())),
                _ => None,
            })
            .collect(),
        Some(InputType::UserQuery(query)) => vec![user_query(query, context)],
        Some(InputType::ToolCallResult(result)) => tool_result(result).into_iter().collect(),
        _ => Vec::new(),
    };
    kinds
        .into_iter()
        .map(|kind| message(task_id, request_id, kind))
        .collect()
}

pub fn message(task_id: &str, request_id: &str, kind: Kind) -> api::Message {
    api::Message {
        id: uuid::Uuid::new_v4().to_string(),
        task_id: task_id.to_owned(),
        request_id: request_id.to_owned(),
        timestamp: Some(prost_types::Timestamp::from(std::time::SystemTime::now())),
        message: Some(kind),
        ..Default::default()
    }
}

fn user_query(query: &api::request::input::UserQuery, context: Option<api::InputContext>) -> Kind {
    Kind::UserQuery(api::message::UserQuery {
        query: query.query.clone(),
        context,
        referenced_attachments: query.referenced_attachments.clone(),
        mode: query.mode,
        intended_agent: query.intended_agent,
    })
}

/// A result the terminal sent, as the task message it is stored as. Only the
/// five local tools are offered, so only their results are carried.
fn tool_result(result: &api::request::input::ToolCallResult) -> Option<Kind> {
    let outcome = match result.result.as_ref()? {
        InputOutcome::RunShellCommand(r) => Outcome::RunShellCommand(r.clone()),
        InputOutcome::ReadFiles(r) => Outcome::ReadFiles(r.clone()),
        InputOutcome::ApplyFileDiffs(r) => Outcome::ApplyFileDiffs(r.clone()),
        InputOutcome::Grep(r) => Outcome::Grep(r.clone()),
        InputOutcome::FileGlobV2(r) => Outcome::FileGlobV2(r.clone()),
        InputOutcome::FileGlob(r) => Outcome::FileGlob(r.clone()),
        _ => return None,
    };
    Some(Kind::ToolCallResult(api::message::ToolCallResult {
        tool_call_id: result.tool_call_id.clone(),
        result: Some(outcome),
        ..Default::default()
    }))
}

/// The Chat Completions body for one turn: `history` is every message the
/// terminal holds for the conversation, `new` this request's inputs.
pub fn body(request: &api::Request, history: &[api::Message], new: &[api::Message]) -> Value {
    let mut messages = vec![json!({ "role": "system", "content": system_prompt(request) })];
    let mut assistant: Option<(String, Vec<Value>)> = None;
    let mut open_calls: Vec<String> = Vec::new();

    for item in history.iter().chain(new) {
        match item.message.as_ref() {
            Some(Kind::AgentOutput(output)) => {
                assistant
                    .get_or_insert_with(Default::default)
                    .0
                    .push_str(&output.text);
            }
            Some(Kind::ToolCall(call)) => {
                if let Some(value) = tool_call_value(call) {
                    open_calls.push(call.tool_call_id.clone());
                    assistant.get_or_insert_with(Default::default).1.push(value);
                }
            }
            Some(Kind::ToolCallResult(result)) => {
                flush(&mut messages, &mut assistant);
                if let Some(at) = open_calls.iter().position(|id| *id == result.tool_call_id) {
                    open_calls.remove(at);
                    messages.push(json!({
                        "role": "tool",
                        "tool_call_id": result.tool_call_id,
                        "content": render_result(result),
                    }));
                }
            }
            Some(Kind::UserQuery(query)) => {
                flush(&mut messages, &mut assistant);
                close_unanswered(&mut messages, &mut open_calls);
                messages.push(json!({ "role": "user", "content": user_text(query) }));
            }
            _ => {}
        }
    }
    flush(&mut messages, &mut assistant);
    close_unanswered(&mut messages, &mut open_calls);

    let mut body = json!({
        "model": model(request),
        "messages": messages,
        "stream": true,
        "stream_options": { "include_usage": true },
    });
    let tools = tools(request);
    if !tools.is_empty() {
        body["tools"] = Value::Array(tools);
    }
    body
}

/// The model the terminal picked. Polar routes an id it does not serve to the
/// account's default model, so any id is safe to send.
pub fn model(request: &api::Request) -> String {
    request
        .settings
        .as_ref()
        .and_then(|settings| settings.model_config.as_ref())
        .map(|config| config.base.trim().to_owned())
        .filter(|base| !base.is_empty())
        .unwrap_or_else(|| "default".to_owned())
}

fn flush(messages: &mut Vec<Value>, assistant: &mut Option<(String, Vec<Value>)>) {
    let Some((text, calls)) = assistant.take() else {
        return;
    };
    let mut entry = json!({ "role": "assistant", "content": text });
    if !calls.is_empty() {
        entry["tool_calls"] = Value::Array(calls);
    }
    messages.push(entry);
}

/// Chat Completions refuses a tool call with no answer, and a call the person
/// cancelled or never ran has none.
fn close_unanswered(messages: &mut Vec<Value>, open_calls: &mut Vec<String>) {
    for id in open_calls.drain(..) {
        messages.push(json!({ "role": "tool", "tool_call_id": id, "content": "Not run." }));
    }
}

fn user_text(query: &api::message::UserQuery) -> String {
    let selected: Vec<&str> = query
        .context
        .iter()
        .flat_map(|context| context.selected_text.iter())
        .map(|selected| selected.text.as_str())
        .filter(|text| !text.is_empty())
        .collect();
    if selected.is_empty() {
        return query.query.clone();
    }
    format!(
        "{}\n\nSelected text:\n{}",
        query.query,
        selected.join("\n---\n")
    )
}

fn system_prompt(request: &api::Request) -> String {
    let mut prompt = String::from(
        "You are the assistant in Polaris Terminal, working in the user's own terminal. \
         Answer in the user's language. Use the tools to look before you answer, and to make \
         the change when the user asks for one. Commands run in the user's shell, in the \
         current directory, and the user may be asked to approve them first. Keep answers short.",
    );
    let context = request
        .input
        .as_ref()
        .and_then(|input| input.context.as_ref());
    if let Some(context) = context {
        if let Some(directory) = context.directory.as_ref() {
            if !directory.pwd.is_empty() {
                prompt.push_str(&format!("\nCurrent directory: {}", directory.pwd));
            }
            if !directory.home.is_empty() {
                prompt.push_str(&format!("\nHome directory: {}", directory.home));
            }
        }
        if let Some(os) = context
            .operating_system
            .as_ref()
            .filter(|os| !os.platform.is_empty())
        {
            prompt.push_str(&format!(
                "\nOperating system: {} {}",
                os.platform, os.distribution
            ));
        }
        if let Some(shell) = context
            .shell
            .as_ref()
            .filter(|shell| !shell.name.is_empty())
        {
            prompt.push_str(&format!("\nShell: {} {}", shell.name, shell.version));
        }
    }
    prompt
}

fn offered(request: &api::Request) -> Vec<api::ToolType> {
    request
        .settings
        .as_ref()
        .map(|settings| {
            settings
                .supported_tools
                .iter()
                .filter_map(|tool| api::ToolType::try_from(*tool).ok())
                .collect()
        })
        .unwrap_or_default()
}

fn function(name: &str, description: &str, parameters: Value) -> Value {
    json!({
        "type": "function",
        "function": { "name": name, "description": description, "parameters": parameters },
    })
}

/// The tools for this turn, in a fixed order, each only when the terminal
/// said it can run it.
pub fn tools(request: &api::Request) -> Vec<Value> {
    let offered = offered(request);
    let has = |tool: api::ToolType| offered.contains(&tool);
    let mut tools = Vec::new();
    if has(api::ToolType::RunShellCommand) {
        tools.push(function(
            RUN_SHELL_COMMAND,
            "Run a command in the user's shell and return its output.",
            json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string" },
                    "is_read_only": { "type": "boolean", "description": "True when the command changes nothing." },
                    "is_risky": { "type": "boolean", "description": "True when the command could lose data or is hard to undo." }
                },
                "required": ["command"]
            }),
        ));
    }
    if has(api::ToolType::ReadFiles) {
        tools.push(function(
            READ_FILES,
            "Read whole files.",
            json!({
                "type": "object",
                "properties": { "paths": { "type": "array", "items": { "type": "string" } } },
                "required": ["paths"]
            }),
        ));
    }
    if has(api::ToolType::Grep) {
        tools.push(function(
            GREP,
            "Find the lines matching any of the patterns under a directory.",
            json!({
                "type": "object",
                "properties": {
                    "queries": { "type": "array", "items": { "type": "string" } },
                    "path": { "type": "string" }
                },
                "required": ["queries"]
            }),
        ));
    }
    if has(api::ToolType::FileGlobV2) || has(api::ToolType::FileGlob) {
        tools.push(function(
            FILE_GLOB,
            "List the files matching glob patterns.",
            json!({
                "type": "object",
                "properties": {
                    "patterns": { "type": "array", "items": { "type": "string" } },
                    "search_dir": { "type": "string" }
                },
                "required": ["patterns"]
            }),
        ));
    }
    if has(api::ToolType::ApplyFileDiffs) {
        tools.push(function(
            APPLY_FILE_DIFFS,
            "Edit files: replace an exact search text, create files, or delete them.",
            json!({
                "type": "object",
                "properties": {
                    "summary": { "type": "string" },
                    "diffs": { "type": "array", "items": { "type": "object", "properties": {
                        "file_path": { "type": "string" }, "search": { "type": "string" }, "replace": { "type": "string" }
                    }, "required": ["file_path", "search", "replace"] } },
                    "new_files": { "type": "array", "items": { "type": "object", "properties": {
                        "file_path": { "type": "string" }, "content": { "type": "string" }
                    }, "required": ["file_path", "content"] } },
                    "deleted_files": { "type": "array", "items": { "type": "string" } }
                }
            }),
        ));
    }
    tools
}

/// A stored tool call as the assistant `tool_calls` entry that asked for it.
fn tool_call_value(call: &api::message::ToolCall) -> Option<Value> {
    let (name, arguments) = match call.tool.as_ref()? {
        Tool::RunShellCommand(c) => (
            RUN_SHELL_COMMAND,
            json!({ "command": c.command, "is_read_only": c.is_read_only, "is_risky": c.is_risky }),
        ),
        Tool::ReadFiles(c) => (
            READ_FILES,
            json!({ "paths": c.files.iter().map(|file| file.name.clone()).collect::<Vec<_>>() }),
        ),
        Tool::Grep(c) => (GREP, json!({ "queries": c.queries, "path": c.path })),
        Tool::FileGlobV2(c) => (
            FILE_GLOB,
            json!({ "patterns": c.patterns, "search_dir": c.search_dir }),
        ),
        Tool::ApplyFileDiffs(c) => (
            APPLY_FILE_DIFFS,
            json!({
                "summary": c.summary,
                "diffs": c.diffs.iter().map(|d| json!({ "file_path": d.file_path, "search": d.search, "replace": d.replace })).collect::<Vec<_>>(),
                "new_files": c.new_files.iter().map(|f| json!({ "file_path": f.file_path, "content": f.content })).collect::<Vec<_>>(),
                "deleted_files": c.deleted_files.iter().map(|f| f.file_path.clone()).collect::<Vec<_>>(),
            }),
        ),
        _ => return None,
    };
    Some(json!({
        "id": call.tool_call_id,
        "type": "function",
        "function": { "name": name, "arguments": arguments.to_string() },
    }))
}

fn cut(text: String) -> String {
    if text.len() <= RESULT_LIMIT {
        return text;
    }
    let mut end = RESULT_LIMIT;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n[output cut at {} bytes]", &text[..end], RESULT_LIMIT)
}

/// What the model reads back from a tool the terminal ran.
pub fn render_result(result: &api::message::ToolCallResult) -> String {
    use api::run_shell_command_result::Result as Shell;
    let text = match result.result.as_ref() {
        Some(Outcome::RunShellCommand(r)) => match r.result.as_ref() {
            Some(Shell::CommandFinished(done)) => {
                format!("Exit code {}\n{}", done.exit_code, done.output)
            }
            Some(Shell::LongRunningCommandSnapshot(snapshot)) => {
                format!("Still running. Output so far:\n{}", snapshot.output)
            }
            Some(Shell::PermissionDenied(_)) => {
                "The user's settings do not allow this command.".to_owned()
            }
            None => format!("Exit code {}\n{}", r.exit_code, r.output),
        },
        Some(Outcome::ReadFiles(r)) => {
            use api::read_files_result::Result as Read;
            match r.result.as_ref() {
                Some(Read::TextFilesSuccess(ok)) => {
                    let mut out: Vec<String> = ok
                        .files
                        .iter()
                        .map(|file| format!("== {}\n{}", file.file_path, file.content))
                        .collect();
                    out.extend(
                        ok.failed_reads
                            .iter()
                            .map(|f| format!("== {}: {}", f.path, f.message)),
                    );
                    out.join("\n")
                }
                Some(Read::AnyFilesSuccess(ok)) => {
                    let mut out = vec![format!("Read {} file(s).", ok.files.len())];
                    out.extend(
                        ok.failed_reads
                            .iter()
                            .map(|f| format!("== {}: {}", f.path, f.message)),
                    );
                    out.join("\n")
                }
                Some(Read::Error(error)) => format!("Error: {}", error.message),
                None => String::new(),
            }
        }
        Some(Outcome::Grep(r)) => {
            use api::grep_result::Result as Found;
            match r.result.as_ref() {
                Some(Found::Success(ok)) if ok.matched_files.is_empty() => "No matches.".to_owned(),
                Some(Found::Success(ok)) => ok
                    .matched_files
                    .iter()
                    .map(|file| {
                        let lines: Vec<String> = file
                            .matched_lines
                            .iter()
                            .map(|line| line.line_number.to_string())
                            .collect();
                        format!("{}: lines {}", file.file_path, lines.join(", "))
                    })
                    .collect::<Vec<_>>()
                    .join("\n"),
                Some(Found::Error(error)) => format!("Error: {}", error.message),
                None => String::new(),
            }
        }
        Some(Outcome::FileGlobV2(r)) => {
            use api::file_glob_v2_result::Result as Globbed;
            match r.result.as_ref() {
                Some(Globbed::Success(ok)) if ok.matched_files.is_empty() => {
                    "No files match.".to_owned()
                }
                Some(Globbed::Success(ok)) => ok
                    .matched_files
                    .iter()
                    .map(|file| file.file_path.clone())
                    .collect::<Vec<_>>()
                    .join("\n"),
                Some(Globbed::Error(error)) => format!("Error: {}", error.message),
                None => String::new(),
            }
        }
        Some(Outcome::FileGlob(r)) => {
            use api::file_glob_result::Result as Globbed;
            match r.result.as_ref() {
                Some(Globbed::Success(ok)) => ok.matched_files.clone(),
                Some(Globbed::Error(error)) => format!("Error: {}", error.message),
                None => String::new(),
            }
        }
        Some(Outcome::ApplyFileDiffs(r)) => {
            use api::apply_file_diffs_result::Result as Applied;
            match r.result.as_ref() {
                Some(Applied::Success(ok)) => {
                    let mut out: Vec<String> = ok
                        .updated_files_v2
                        .iter()
                        .filter_map(|updated| updated.file.as_ref())
                        .map(|file| format!("Updated {}", file.file_path))
                        .collect();
                    out.extend(
                        ok.deleted_files
                            .iter()
                            .map(|f| format!("Deleted {}", f.file_path)),
                    );
                    if out.is_empty() {
                        "Applied.".to_owned()
                    } else {
                        out.join("\n")
                    }
                }
                Some(Applied::Error(error)) => format!("Error: {}", error.message),
                None => String::new(),
            }
        }
        _ => "Done.".to_owned(),
    };
    cut(text)
}
