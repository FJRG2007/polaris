//! A pane drawn for a screen somewhere else: what the Polaris relay sends to
//! whoever watches it from the web.
//!
//! The raw PTY bytes cannot be replayed there. Each block here is its own grid
//! with its own row 0, so a program's cursor moves mean nothing on a screen that
//! holds every block; the history that came before the watcher is not in them;
//! and the other screen has its own size. So the pane is drawn from the model
//! instead: [`RelayScreen::render`] gives the escape sequences that take the far
//! emulator from what it was last sent to what the pane shows now. The first
//! call, and any change it cannot express (a resize, history cleared), draws
//! everything again: size first (`CSI 8 ; rows ; columns t`), then the history,
//! then the full-screen program when one is running.

use std::fmt::Write as _;

use pterm_terminal::model::grid::Dimensions as _;

use super::model::block::{Block, TranscriptScope};
use super::model::blockgrid::BlockGrid;
use super::model::grid::RespectDisplayedOutput;
use super::model::grid::grid_handler::{GridHandler, TermMode};
use super::model::index::Point;
use super::model::{BlockId, RespectObfuscatedSecrets, TerminalModel};

/// The most history one drawing carries: what the web's emulator keeps.
const MAX_LINES: usize = 5_000;
/// And its size, under what the relay lets a pane send in one go.
const MAX_BYTES: usize = 512 * 1024;

const RESET: &str = "\x1b[0m";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Part {
    /// The directory a command ran in, when the shell's own prompt is not shown.
    Place,
    Command,
    Output,
    /// Where the cursor waits in a block that holds nothing yet.
    Waiting,
    /// The blank line after a finished block.
    Gap,
}

/// Names a line for as long as it exists, whatever is added around it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct LineId {
    block: BlockId,
    part: Part,
    row: u64,
}

struct Line {
    id: LineId,
    text: String,
}

/// What one pane's watchers were last sent.
#[derive(Default)]
pub struct RelayScreen {
    /// Rows and columns.
    size: Option<(usize, usize)>,
    /// The line at the top of the far screen; those above it are its scrollback.
    top: Option<LineId>,
    rows: Vec<String>,
    /// The full-screen program's rows, while one is running.
    alt_rows: Option<Vec<String>>,
    modes: String,
    cursor: String,
}

impl RelayScreen {
    /// The bytes that bring the far screen up to date, or `None` when it is.
    pub fn render(&mut self, model: &mut TerminalModel) -> Option<String> {
        let alt = model.is_alt_screen_active();
        // Polaris Terminal asking the shell something: nothing the pane shows.
        if !alt && model.block_list().active_block().is_in_band_command_block() {
            return None;
        }
        let size = model.block_list().active_block().size();
        let size = (size.rows(), size.columns());
        let same_size = self.size == Some(size);

        let mut out = String::new();
        let mut cursor = None;
        if !alt || self.alt_rows.is_none() || !same_size {
            if same_size && self.alt_rows.take().is_some() {
                out.push_str("\x1b[?1049l");
            }
            let known = if same_size {
                document(model, self.top.as_ref())
            } else {
                None
            };
            let lines = match known {
                Some(lines) => lines,
                None => {
                    *self = Self {
                        size: Some(size),
                        ..Self::default()
                    };
                    // Lines are already cut to the pane's width: no wrapping.
                    out = format!("\x1b[8;{};{}t\x1bc\x1b[?7l", size.0, size.1);
                    document(model, None).unwrap_or_default()
                }
            };
            let scrolled = draw(&mut out, &mut self.rows, &lines, size.0);
            self.top = lines.get(scrolled).map(|line| line.id.clone());
            let (id, column) = cursor_line(cursor_block(model));
            cursor = lines
                .iter()
                .rposition(|line| line.id == id)
                .and_then(|line| line.checked_sub(scrolled))
                .map(|row| (row, column));
        }
        if alt {
            let grid = model.alt_screen().grid_handler();
            let first = grid.history_size();
            let lines: Vec<String> = (first..grid.total_rows())
                .map(|row| row_text(grid, row))
                .collect();
            let drawn = self.alt_rows.get_or_insert_with(|| {
                out.push_str("\x1b[?1049h\x1b[2J");
                Vec::new()
            });
            draw(&mut out, drawn, &lines, size.0);
            let point = grid.cursor_point();
            cursor = Some((point.row.saturating_sub(first), point.col));
        }

        let modes = wanted_modes(model, alt);
        if modes != self.modes {
            out.push_str(&modes);
            self.modes = modes;
        }
        let shown = cursor_grid(model, alt).is_mode_set(TermMode::SHOW_CURSOR);
        let cursor = match cursor {
            Some((row, column)) if shown => {
                format!("\x1b[{};{}H\x1b[?25h", row + 1, column + 1)
            }
            _ => "\x1b[?25l".to_owned(),
        };
        if !out.is_empty() || cursor != self.cursor {
            out.push_str(&cursor);
            self.cursor = cursor;
        }
        (!out.is_empty()).then_some(out)
    }
}

impl AsRef<str> for Line {
    fn as_ref(&self) -> &str {
        &self.text
    }
}

/// Takes the screen from `drawn` to `lines`, the first of which is its top row:
/// the rows that changed, then whatever no longer fits pushed up into the
/// scrollback. Returns how many lines went there.
fn draw<T: AsRef<str>>(
    out: &mut String,
    drawn: &mut Vec<String>,
    lines: &[T],
    rows: usize,
) -> usize {
    let on_screen = lines.len().min(rows);
    for row in 0..on_screen.max(drawn.len()) {
        let now = lines.get(row).map_or("", |line| line.as_ref());
        if now != drawn.get(row).map_or("", String::as_str) {
            let _ = write!(out, "\x1b[{};1H\x1b[2K{now}", row + 1);
        }
    }
    if lines.len() > rows {
        let _ = write!(out, "\x1b[{rows};1H");
        for line in &lines[rows..] {
            out.push_str("\r\n");
            out.push_str(line.as_ref());
        }
    }
    let scrolled = lines.len() - on_screen;
    *drawn = lines[scrolled..]
        .iter()
        .map(|line| line.as_ref().to_owned())
        .collect();
    scrolled
}

/// The transcript's lines from `from` to its end, or its newest ones when there
/// is no `from`. `None` when that line is gone, or too far back to reach.
fn document(model: &TerminalModel, from: Option<&LineId>) -> Option<Vec<Line>> {
    let list = model.block_list();
    let scope = list.transcript_scope();
    let active = list.active_block().id();
    let typed = typed_block(model);
    let mut lines = Vec::new();
    let mut bytes = 0;
    // What is being typed goes under the prompt it is typed at.
    let below = typed
        .into_iter()
        .flat_map(|block| typed_rows(block).rev().map(move |row| (block, row)));
    let above = list
        .blocks()
        .iter()
        .rev()
        .filter(|block| typed.is_none_or(|typed| typed.id() != block.id()))
        .filter_map(|block| {
            let is_active = block.id() == active;
            is_shown(block, is_active, scope).then(|| {
                let waits = is_active && typed.is_none();
                rows_of(block, is_active, waits)
                    .rev()
                    .map(move |row| (block, row))
            })
        })
        .flatten();
    for (block, (part, row)) in below.chain(above) {
        let (text, dropped) = match part {
            Part::Place => (
                format!("\x1b[2m{}{RESET}", block.pwd().map_or("", String::as_str)),
                0,
            ),
            Part::Command => grid_line(block.prompt_and_command_grid(), row),
            Part::Output => grid_line(block.output_grid(), row),
            Part::Waiting | Part::Gap => (String::new(), 0),
        };
        let id = LineId {
            block: block.id().clone(),
            part,
            row: row as u64 + dropped,
        };
        let found = from == Some(&id);
        bytes += text.len();
        lines.push(Line { id, text });
        if found {
            lines.reverse();
            return Some(lines);
        }
        if lines.len() >= MAX_LINES || bytes >= MAX_BYTES {
            break;
        }
    }
    lines.reverse();
    from.is_none().then_some(lines)
}

fn is_shown(block: &Block, is_active: bool, scope: &TranscriptScope) -> bool {
    // An idle prompt takes no room here, and is where the far side types.
    (is_active && block.bootstrap_stage().is_done()) || block.is_visible(scope)
}

/// The block holding what was typed at the idle prompt: until the shell runs it,
/// its echo is output with no command to belong to.
fn typed_block(model: &TerminalModel) -> Option<&Block> {
    let list = model.block_list();
    if list.active_block().started() || !list.active_block().is_command_grid_active() {
        return None;
    }
    let active = list.active_block().id();
    list.blocks()
        .iter()
        .rev()
        .find(|block| block.id() != active && !block.is_in_band_command_block())
        .filter(|block| block.is_background() && !block.finished())
        .filter(|block| cursor_row(block).is_some())
}

/// The block the cursor is in.
fn cursor_block(model: &TerminalModel) -> &Block {
    typed_block(model).unwrap_or_else(|| model.block_list().active_block())
}

/// A typed block's lines. The shell may have placed them by the row its prompt
/// has on its own screen, which leaves blank rows above.
fn typed_rows(block: &Block) -> impl DoubleEndedIterator<Item = (Part, usize)> + use<> {
    let cursor = cursor_row(block).unwrap_or(0);
    let first = (0..cursor)
        .find(|row| !grid_line(block.output_grid(), *row).0.is_empty())
        .unwrap_or(cursor);
    (first..block.output_grid().len()).map(|row| (Part::Output, row))
}

/// A block's lines, top to bottom. `waits` when the cursor is in this block.
fn rows_of(
    block: &Block,
    is_active: bool,
    waits: bool,
) -> impl DoubleEndedIterator<Item = (Part, usize)> + use<> {
    let has_place = !block.should_hide_command_grid()
        && !block.honor_ps1()
        && !block.is_background()
        && !block.is_static()
        && block.pwd().is_some();
    let commands = if block.should_hide_command_grid() {
        0
    } else {
        block.prompt_and_command_grid().len()
    };
    let outputs = if block.should_hide_output_grid() {
        0
    } else {
        block.output_grid().len()
    };
    let last = if !is_active {
        Some(Part::Gap)
    } else if waits && cursor_row(block).is_none() {
        Some(Part::Waiting)
    } else {
        None
    };
    has_place
        .then_some((Part::Place, 0))
        .into_iter()
        .chain((0..commands).map(|row| (Part::Command, row)))
        .chain((0..outputs).map(|row| (Part::Output, row)))
        .chain(last.map(|part| (part, 0)))
}

/// The grid a block's cursor is in, and whether it is drawn.
fn cursor_part(block: &Block) -> (Part, &BlockGrid, bool) {
    if block.is_command_grid_active() {
        let drawn = !block.should_hide_command_grid();
        (Part::Command, block.prompt_and_command_grid(), drawn)
    } else {
        let drawn = !block.should_hide_output_grid();
        (Part::Output, block.output_grid(), drawn)
    }
}

/// The row of its grid the cursor is on, when that grid has any drawn.
fn cursor_row(block: &Block) -> Option<usize> {
    let (_, grid, drawn) = cursor_part(block);
    let last = grid.len().checked_sub(1)?;
    drawn.then(|| grid.grid_handler().cursor_point().row.min(last))
}

/// The line the active block's cursor is on, and its column.
fn cursor_line(block: &Block) -> (LineId, usize) {
    let (part, grid, _) = cursor_part(block);
    let handler = grid.grid_handler();
    let (part, row, column) = match cursor_row(block) {
        Some(row) => (
            part,
            row as u64 + handler.num_lines_truncated(),
            handler.cursor_point().col,
        ),
        None => (Part::Waiting, 0, 0),
    };
    let id = LineId {
        block: block.id().clone(),
        part,
        row,
    };
    (id, column)
}

fn cursor_grid(model: &TerminalModel, alt: bool) -> &GridHandler {
    if alt {
        model.alt_screen().grid_handler()
    } else {
        cursor_part(cursor_block(model)).1.grid_handler()
    }
}

/// The modes that change what keys, pastes and the mouse send. The mouse only
/// for a full-screen program: elsewhere its rows would not be the program's.
fn wanted_modes(model: &mut TerminalModel, alt: bool) -> String {
    let paste = model.needs_bracketed_paste();
    let grid = cursor_grid(model, alt);
    let wanted = [
        ("1", grid.is_mode_set(TermMode::APP_CURSOR)),
        ("66", grid.is_mode_set(TermMode::APP_KEYPAD)),
        ("2004", paste),
        (
            "1000",
            alt && grid.is_mode_set(TermMode::MOUSE_REPORT_CLICK),
        ),
        ("1002", alt && grid.is_mode_set(TermMode::MOUSE_DRAG)),
        ("1003", alt && grid.is_mode_set(TermMode::MOUSE_MOTION)),
        ("1006", alt && grid.is_mode_set(TermMode::SGR_MOUSE)),
    ];
    // Off before on: turning any mouse mode off turns them all off.
    let mut out = String::new();
    for on in [false, true] {
        for (code, _) in wanted.iter().filter(|(_, set)| *set == on) {
            let _ = write!(out, "\x1b[?{code}{}", if on { 'h' } else { 'l' });
        }
    }
    out
}

/// A row of a block's grid, and how many rows that grid has dropped off its top.
fn grid_line(grid: &BlockGrid, row: usize) -> (String, u64) {
    let handler = grid.grid_handler();
    (row_text(handler, row), handler.num_lines_truncated())
}

fn row_text(grid: &GridHandler, row: usize) -> String {
    let text = grid.bounds_to_string(
        Point::new(row, 0),
        Point::new(row, grid.columns().saturating_sub(1)),
        true, /* include_esc_sequences */
        RespectObfuscatedSecrets::Yes,
        false, /* force_secrets_obfuscated */
        RespectDisplayedOutput::No,
    );
    merge_styles(text.trim_end_matches(['\r', '\n']))
}

/// The grid styles and resets every cell on its own; this keeps a style on for
/// as long as it lasts, a fraction of the bytes for the same picture.
fn merge_styles(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut style = "";
    let mut ended = false;
    let mut rest = text;
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix(RESET) {
            ended = true;
            rest = after;
            continue;
        }
        if rest.starts_with("\x1b[")
            && let Some(end) = rest.find('m')
        {
            let next = &rest[..=end];
            if next != style {
                if !style.is_empty() {
                    out.push_str(RESET);
                }
                out.push_str(next);
                style = next;
            }
            ended = false;
            rest = &rest[end + 1..];
            continue;
        }
        if ended && !style.is_empty() {
            out.push_str(RESET);
            style = "";
        }
        ended = false;
        let plain = rest
            .char_indices()
            .skip(1)
            .find_map(|(at, character)| (character == '\x1b').then_some(at))
            .unwrap_or(rest.len());
        out.push_str(&rest[..plain]);
        rest = &rest[plain..];
    }
    if !style.is_empty() {
        out.push_str(RESET);
    }
    out
}

#[cfg(test)]
#[path = "relay_screen_tests.rs"]
mod tests;
