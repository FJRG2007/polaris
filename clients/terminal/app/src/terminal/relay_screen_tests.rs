use std::sync::Arc;

use ptermui::r#async::executor::Background;

use super::*;
use crate::terminal::event_listener::ChannelEventListener;
use crate::terminal::model::ansi::{Handler as _, PreexecValue};
use crate::terminal::model::block::BlockSize;
use crate::terminal::model::test_utils::block_size;
use crate::terminal::{SizeInfo, color};

/// The far emulator, for the sequences a drawing uses.
#[derive(Default)]
struct Far {
    size: (usize, usize),
    scrollback: Vec<String>,
    screen: Vec<String>,
    main: Option<Vec<String>>,
    cursor: (usize, usize),
    repaints: usize,
}

impl Far {
    fn take(&mut self, bytes: Option<String>) {
        let bytes = bytes.unwrap_or_default();
        let mut rest = bytes.as_str();
        while !rest.is_empty() {
            if let Some(after) = rest.strip_prefix("\x1bc") {
                self.scrollback.clear();
                self.main = None;
                self.screen = vec![String::new(); self.size.0];
                self.cursor = (0, 0);
                self.repaints += 1;
                rest = after;
            } else if let Some(after) = rest.strip_prefix("\x1b[") {
                let end = after.find(|c: char| c.is_ascii_alphabetic()).unwrap();
                self.control(&after[..end], after.as_bytes()[end]);
                rest = &after[end + 1..];
            } else if let Some(after) = rest.strip_prefix("\r\n") {
                if self.cursor.0 + 1 == self.size.0 {
                    self.scrollback.push(self.screen.remove(0));
                    self.screen.push(String::new());
                } else {
                    self.cursor.0 += 1;
                }
                self.cursor.1 = 0;
                rest = after;
            } else {
                let character = rest.chars().next().unwrap();
                let row = &mut self.screen[self.cursor.0];
                while row.chars().count() < self.cursor.1 {
                    row.push(' ');
                }
                row.push(character);
                self.cursor.1 += 1;
                rest = &rest[character.len_utf8()..];
            }
        }
    }

    fn control(&mut self, params: &str, kind: u8) {
        let numbers: Vec<usize> = params.split(';').filter_map(|n| n.parse().ok()).collect();
        match (kind, params) {
            (b't', _) => self.size = (numbers[1], numbers[2]),
            (b'H', _) => self.cursor = (numbers[0] - 1, numbers[1] - 1),
            (b'K', "2") => self.screen[self.cursor.0].clear(),
            (b'J', "2") => self.screen = vec![String::new(); self.size.0],
            (b'h', "?1049") => self.main = Some(self.screen.clone()),
            (b'l', "?1049") => self.screen = self.main.take().unwrap(),
            _ => {}
        }
    }

    /// Everything that can be scrolled to, without the blank rows at the end.
    fn text(&self) -> String {
        let all: Vec<&str> = self
            .scrollback
            .iter()
            .chain(&self.screen)
            .map(|line| line.trim_end())
            .collect();
        all.join("\n").trim_end().to_owned()
    }

    fn cursor_row(&self) -> &str {
        &self.screen[self.cursor.0]
    }
}

/// Ten rows, wide enough that nothing here wraps.
fn terminal() -> TerminalModel {
    TerminalModel::new_for_test(
        BlockSize {
            size: SizeInfo::new_without_font_metrics(10, 40),
            ..block_size()
        },
        color::List::from(&color::Colors::default()),
        ChannelEventListener::new_for_test(),
        Arc::new(Background::default()),
        false,
        None,
        false,
        false,
        None,
    )
}

fn run(model: &mut TerminalModel, command: &str, output: &str) {
    model.simulate_block(command, output);
}

/// Output longer than a screen, as a program prints it.
fn many_lines(name: &str, count: usize) -> String {
    (0..count)
        .map(|line| format!("{name} {line}\r\n"))
        .collect()
}

#[test]
fn a_new_watcher_gets_every_command_that_came_before() {
    let mut model = terminal();
    for index in 0..12 {
        run(
            &mut model,
            &format!("echo {index}"),
            &format!("answer {index}\r\n"),
        );
    }
    let mut far = Far::default();
    far.take(RelayScreen::default().render(&mut model));
    let text = far.text();
    for index in 0..12 {
        assert!(text.contains(&format!("echo {index}")), "{text}");
        assert!(text.contains(&format!("answer {index}")), "{text}");
    }
}

#[test]
fn a_running_program_is_drawn_where_it_is_and_followed_in_place() {
    let mut model = terminal();
    run(&mut model, "ls", "a file\r\n");
    // Draws three rows, then rewrites the second with absolute moves from its
    // own first row: the far screen has other commands above it.
    model.simulate_long_running_block("agent", "one\r\ntwo\r\nthree");
    let mut screen = RelayScreen::default();
    let mut far = Far::default();
    far.take(screen.render(&mut model));
    assert!(far.text().contains("a file"));
    assert_eq!(far.cursor_row(), "three");

    model.process_bytes("\x1b[2;1H\x1b[2Kchanged");
    far.take(screen.render(&mut model));
    let text = far.text();
    assert!(text.contains("one\nchanged\nthree"), "{text}");
    assert!(text.contains("a file"), "{text}");
    assert_eq!(far.cursor_row(), "changed");
    assert_eq!(far.cursor.1, "changed".len());
    assert_eq!(far.repaints, 1);
}

#[test]
fn output_past_the_screen_scrolls_without_losing_or_repeating_a_line() {
    let mut model = terminal();
    model.simulate_long_running_block("build", "start\r\n");
    let mut screen = RelayScreen::default();
    let mut far = Far::default();
    far.take(screen.render(&mut model));
    for step in 0..4 {
        model.process_bytes(many_lines(&format!("step{step}"), 30).as_str());
        far.take(screen.render(&mut model));
    }
    model.finish_block();
    far.take(screen.render(&mut model));
    run(&mut model, "after", "done\r\n");
    far.take(screen.render(&mut model));

    let text = far.text();
    for step in 0..4 {
        for line in 0..30 {
            let wanted = format!("step{step} {line}");
            assert_eq!(
                text.lines().filter(|one| *one == wanted).count(),
                1,
                "{wanted} in {text}"
            );
        }
    }
    assert!(text.contains("after\ndone"), "{text}");
}

#[test]
fn a_full_screen_program_covers_the_history_and_gives_it_back() {
    let mut model = terminal();
    run(&mut model, "ls", "a file\r\n");
    model.simulate_long_running_block("vim", "\x1b[?1049h\x1b[2J\x1b[3;5Hinside");
    let mut screen = RelayScreen::default();
    let mut far = Far::default();
    far.take(screen.render(&mut model));
    assert_eq!(far.screen[2].trim(), "inside");
    assert!(!far.text().contains("a file"));
    assert_eq!(far.cursor, (2, 4 + "inside".len()));

    model.process_bytes("\x1b[?1049l");
    far.take(screen.render(&mut model));
    assert!(far.text().contains("a file"));
    assert!(!far.text().contains("inside"));
}

#[test]
fn colors_survive_and_are_written_once() {
    let mut model = terminal();
    model.simulate_long_running_block("ls", "\x1b[31mred\x1b[0m plain");
    let drawn = RelayScreen::default().render(&mut model).unwrap();
    assert!(drawn.contains("\x1b[31mred\x1b[0m plain"), "{drawn:?}");
}

#[test]
fn styles_are_kept_while_they_last() {
    assert_eq!(
        merge_styles("\x1b[1ma\x1b[0m\x1b[1mb\x1b[0mc\x1b[1md\x1b[0m\x1b[2me\x1b[0m"),
        "\x1b[1mab\x1b[0mc\x1b[1md\x1b[0m\x1b[2me\x1b[0m"
    );
    assert_eq!(merge_styles("plain"), "plain");
    assert_eq!(merge_styles(""), "");
}

#[test]
fn nothing_is_sent_while_nothing_changes() {
    let mut model = terminal();
    run(&mut model, "ls", "a file\r\n");
    let mut screen = RelayScreen::default();
    assert!(screen.render(&mut model).unwrap().starts_with("\x1b[8;"));
    assert_eq!(screen.render(&mut model), None);
}

#[test]
fn what_is_typed_at_the_prompt_shows_with_its_cursor() {
    let mut model = terminal();
    run(&mut model, "ls", "a file\r\n");
    let mut screen = RelayScreen::default();
    let mut far = Far::default();
    far.take(screen.render(&mut model));
    model.process_bytes("git st");
    far.take(screen.render(&mut model));
    assert_eq!(far.cursor_row(), "git st");
    assert_eq!(far.cursor.1, "git st".len());
    assert!(far.text().ends_with("\n\ngit st"), "{}", far.text());
    model.preexec(PreexecValue {
        command: "git st".to_owned(),
        session_id: None,
    });
    model.process_bytes("clean");
    far.take(screen.render(&mut model));
    assert!(far.text().contains("git st\nclean"), "{}", far.text());
    assert_eq!(far.repaints, 1);
}
