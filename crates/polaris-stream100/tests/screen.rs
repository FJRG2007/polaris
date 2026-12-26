//! The screen: the display's initialization and keep-alive bytes against
//! frames recorded from the official software, the tile layout, the order a
//! session sends things in, and the page drawn from the knobs.

use polaris_stream100::audio::Session;
use polaris_stream100::display::{
    self, IndexedFrame, Sequence, ACK, CHUNK_COUNT, CHUNK_SIZE, CUSTOM_BACKGROUND, END, HEIGHT,
    HOST_KEEPALIVE, MAX_TRANSFER_PACKETS, PACKET_SIZE, SCREEN_OFF, SCREEN_ON, TILE_BLOCKS,
    TILE_OFFSETS, WIDTH,
};
use polaris_stream100::engine::{Command, Engine, Output};
use polaris_stream100::plugin::Locale;
use polaris_stream100::report::KnobMap;
use polaris_stream100::screen::{
    page_separator, render, separator_color, separator_pixels, Call, Idle, IdleRow, Knob,
    NowPlaying, PageMark, Painter, Person, Screen, CARRIER_TILE, IDLE_HOLD, TILE_EVERY,
};
use polaris_stream100::session::KEEPALIVE_EVERY;
use polaris_stream100::settings::{DisplayMode, Settings};
use polaris_stream100::theme::{self, Look, Theme};
use std::sync::Arc;
use std::time::{Duration, Instant};

fn hex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap())
        .collect()
}

/// Messages recorded from the official Windows software (CataclysmX/New-Hera-lunx,
/// `driver/rust/hsm01-proto/src/frame.rs`, frames 311, 2079 and 2049 of its capture):
/// the keep-alive, the start-up configuration, and an acknowledgment.
const RECORDED_KEEPALIVE: &str =
    "534d2200b89a010010010a000000f465c80251010000000000000000000000001100";
const RECORDED_CONFIG: &str = "534d1e007a7c24001431010064380004ffffffffffffffff04ffffffff00";
const RECORDED_ACK: &str = "534d0a00ad1a1d001400";

fn sequence_of(message: &[u8]) -> u16 {
    u16::from_le_bytes([message[6], message[7]])
}

#[test]
fn the_recorded_initialization_messages_pass_the_checksum() {
    for recorded in [RECORDED_KEEPALIVE, RECORDED_CONFIG, RECORDED_ACK] {
        assert!(display::is_valid(&hex(recorded)), "{recorded}");
    }
}

#[test]
fn the_keep_alive_is_the_recorded_one_byte_for_byte() {
    let recorded = hex(RECORDED_KEEPALIVE);
    let mut sequence = Sequence::starting_at(sequence_of(&recorded));
    assert_eq!(display::message(&HOST_KEEPALIVE, &mut sequence), recorded);
}

#[test]
fn the_acknowledgement_is_the_recorded_one_byte_for_byte() {
    let recorded = hex(RECORDED_ACK);
    let mut sequence = Sequence::starting_at(sequence_of(&recorded));
    assert_eq!(display::message(&[ACK, END], &mut sequence), recorded);
}

#[test]
fn the_brightness_command_is_the_recorded_one() {
    let recorded = hex(RECORDED_CONFIG);
    // ack, brightness 100, configuration, end.
    assert_eq!(&recorded[9..13], &display::brightness_command(100));
    assert_eq!(display::brightness_command(250), [0x31, 0x01, 0x00, 100]);
    let mut sequence = Sequence::default();
    assert_eq!(display::brightness(80, &mut sequence).len(), 13);
}

#[test]
fn the_custom_background_configuration_has_the_recorded_shape() {
    let recorded = hex(RECORDED_CONFIG);
    let configuration = &recorded[13..29];
    assert_eq!(configuration[0], CUSTOM_BACKGROUND[0]);
    assert_eq!(configuration.len(), CUSTOM_BACKGROUND.len());
    // Recorded with the Hercules background (type 4); Polaris' own is 0xff.
    assert_eq!(configuration[2], 0x04);
    assert_eq!(CUSTOM_BACKGROUND[2], 0xff);
    assert_eq!(SCREEN_ON, [0x12, 0, 0, 0, 0]);
    assert_eq!(SCREEN_OFF, [0x13, 0, 0, 0, 0]);
}

#[test]
fn a_transfer_starts_with_the_sync_packet() {
    let mut sequence = Sequence::default();
    let message = display::message(&HOST_KEEPALIVE, &mut sequence);
    let transfer = display::transfer(&message).unwrap();
    assert_eq!(transfer.len(), 2 * PACKET_SIZE);
    assert_eq!(&transfer[..8], b"HERCULES");
    assert!(transfer[8..PACKET_SIZE].iter().all(|byte| *byte == 0));
    assert_eq!(
        &transfer[PACKET_SIZE..PACKET_SIZE + message.len()],
        &message[..]
    );
    assert!(transfer[PACKET_SIZE + message.len()..]
        .iter()
        .all(|byte| *byte == 0));
    let longest = display::message(&vec![0u8; 9 * PACKET_SIZE - 8], &mut sequence);
    assert_eq!(
        display::transfer(&longest).unwrap().len(),
        MAX_TRANSFER_PACKETS * PACKET_SIZE
    );
    let too_long = display::message(&vec![0u8; 9 * PACKET_SIZE], &mut sequence);
    assert!(display::transfer(&too_long).is_none());
}

#[test]
fn every_pixel_is_in_exactly_one_tile() {
    let mut seen = [0u8; 32];
    for (dx, dy) in TILE_OFFSETS {
        seen[usize::from(dy) * 8 + usize::from(dx)] += 1;
    }
    assert!(seen.iter().all(|count| *count == 1));
    assert_eq!(TILE_OFFSETS[0], (0, 0));
}

#[test]
fn a_tile_samples_its_offset_across_the_whole_screen() {
    // Each pixel holds its own offset inside its 8x4 block.
    let pixels = (0..WIDTH * HEIGHT)
        .map(|at| ((at % WIDTH) % 8 + 8 * ((at / WIDTH) % 4)) as u8)
        .collect();
    let frame = IndexedFrame {
        palette: [0; 256],
        pixels,
    };
    for (tile, (dx, dy)) in TILE_OFFSETS.iter().enumerate() {
        let samples = frame.tile(tile);
        assert_eq!(samples.len(), 4080);
        let expected = dx + 8 * dy;
        assert!(samples.iter().all(|sample| *sample == expected), "{tile}");
    }
}

fn report_with_message(kind: u8, valid: bool) -> Vec<u8> {
    let mut report = vec![0u8; 64];
    report[0] = 12;
    let mut message = vec![b's', b'm', 10, 0, 7, 0, kind, 0, 0, 0];
    let sum = message
        .iter()
        .fold(0u8, |sum, byte| sum.wrapping_add(*byte));
    message[9] = 0u8.wrapping_sub(sum).wrapping_add(u8::from(!valid));
    report[12..22].copy_from_slice(&message);
    report
}

#[test]
fn only_a_device_information_message_asks_for_an_acknowledgement() {
    assert!(display::asks_for_ack(&report_with_message(1, true)));
    assert!(!display::asks_for_ack(&report_with_message(2, true)));
    assert!(!display::asks_for_ack(&report_with_message(1, false)));
    assert!(!display::asks_for_ack(&[12u8; 11]));
    assert!(!display::asks_for_ack(&[]));
    assert!(!display::asks_for_ack(&[200, 0, 0]));
}

fn knob(label: &str, volume: Option<u8>, muted: bool) -> Knob {
    Knob {
        label: label.to_owned(),
        volume,
        muted,
        degrees: false,
    }
}

fn page(volume: u8) -> Screen {
    Screen {
        mode: DisplayMode::Mixer,
        brightness: 80,
        knobs: [
            knob("Calls", Some(volume), false),
            knob("Music", Some(100), true),
            knob("Games", None, false),
            knob("A very long program name", Some(0), false),
        ],
        buttons: Default::default(),
        button_icons: Default::default(),
        locale: Locale::EnUs,
        call: None,
        playing: None,
        idle: None,
        locked: false,
        theme: Default::default(),
        page: Default::default(),
        levels: [None; 4],
        peaks: [None; 4],
    }
}

/// The SM message inside a transfer.
fn message_of(transfer: &[u8]) -> Vec<u8> {
    assert_eq!(&transfer[..8], b"HERCULES");
    let message = &transfer[PACKET_SIZE..];
    let length = usize::from(u16::from_le_bytes([message[2], message[3]]));
    message[..length].to_vec()
}

/// Everything the painter sends in `span`, stepping 1 ms at a time.
fn run(painter: &mut Painter, start: Instant, span: Duration) -> Vec<Vec<u8>> {
    let mut sent = Vec::new();
    let mut at = Duration::ZERO;
    while at <= span {
        while let Some(transfer) = painter.next(start + at) {
            assert_eq!(transfer.len() % PACKET_SIZE, 0);
            assert!(transfer.len() <= MAX_TRANSFER_PACKETS * PACKET_SIZE);
            let message = message_of(&transfer);
            assert!(display::is_valid(&message));
            sent.push(message);
        }
        at += Duration::from_millis(1);
    }
    sent
}

fn draws(sent: &[Vec<u8>]) -> Vec<&Vec<u8>> {
    sent.iter()
        .filter(|message| {
            message[8..].windows(2).any(|w| w == [0x37, 0x01]) && message.len() > 4000
        })
        .collect()
}

#[test]
fn a_session_keeps_alive_on_its_own() {
    let mut painter = Painter::default();
    let start = Instant::now();
    let sent = run(&mut painter, start, Duration::from_millis(1_000));
    let keepalives = sent
        .iter()
        .filter(|message| message[8..] == HOST_KEEPALIVE)
        .count();
    let heartbeats = sent.iter().filter(|message| message[8..] == [END]).count();
    assert_eq!(keepalives + heartbeats, sent.len());
    assert!((4..=5).contains(&keepalives), "{keepalives}");
    // Never a quiet 20 ms slot.
    assert!(sent.len() >= 50, "{}", sent.len());
    let sequences: Vec<u16> = sent.iter().map(|message| sequence_of(message)).collect();
    assert!(sequences.windows(2).all(|pair| pair[1] == pair[0] + 1));
    assert!(KEEPALIVE_EVERY <= Duration::from_millis(500));
}

#[test]
fn the_first_page_sets_the_screen_up_then_sends_thirty_two_tiles_in_order() {
    let mut painter = Painter::default();
    painter.show(&page(40));
    let start = Instant::now();
    let sent = run(&mut painter, start, TILE_EVERY * 40);
    let tiles = draws(&sent);
    assert_eq!(tiles.len(), CHUNK_COUNT);
    let first = &tiles[0][8..];
    let configuration = display::screen_configuration(page_separator(&page(40)));
    let setup = [
        &SCREEN_ON[..],
        &display::brightness_command(80),
        &configuration,
    ]
    .concat();
    assert_eq!(&first[..setup.len()], &setup[..]);
    // Then the palette, then tile 0.
    assert_eq!(first[setup.len()], 0x33);
    // 8 header + 25 setup + 519 palette + 4089 tile + end.
    assert_eq!(tiles[0].len(), 4642);
    for (index, tile) in tiles.iter().enumerate().skip(1) {
        assert_eq!(tile.len(), 4098);
        assert_eq!(&tile[8..11], &[0x37, 0x01, index as u8]);
    }
    // Keep-alives still go out while it draws, all in one sequence.
    assert!(sent.iter().any(|message| message[8..] == HOST_KEEPALIVE));
    let sequences: Vec<u16> = sent.iter().map(|message| sequence_of(message)).collect();
    assert!(sequences.windows(2).all(|pair| pair[1] == pair[0] + 1));
    assert!(!painter.is_drawing());
}

#[test]
fn tiles_are_spaced_so_the_panel_draws_each_one() {
    let mut painter = Painter::default();
    painter.show(&page(40));
    let start = Instant::now();
    // Within one tile period only the first tile (and a keep-alive) go out.
    let sent = run(&mut painter, start, TILE_EVERY - Duration::from_millis(1));
    assert_eq!(draws(&sent).len(), 1);
    assert!(painter.wait(start + Duration::from_millis(1)) <= TILE_EVERY);
}

#[test]
fn an_unchanged_page_costs_nothing_and_a_brightness_change_costs_one_command() {
    let mut painter = Painter::default();
    painter.show(&page(40));
    let start = Instant::now();
    run(&mut painter, start, TILE_EVERY * 40);
    painter.show(&page(40));
    assert!(!painter.is_drawing());
    let mut brighter = page(40);
    brighter.brightness = 30;
    painter.show(&brighter);
    let later = start + TILE_EVERY * 41;
    let message = message_of(&painter.next(later).unwrap());
    assert_eq!(&message[8..], &[0x31, 0x01, 0x00, 30, 0x00]);
    assert!(!painter.is_drawing());
}

/// The tile number and samples of each tile message in `sent`.
fn tiles_in(sent: &[Vec<u8>]) -> Vec<(usize, Vec<u8>)> {
    draws(sent)
        .into_iter()
        .map(|message| {
            let body = &message[8..];
            let at = body
                .windows(2)
                .rposition(|w| w == [0x37, 0x01])
                .expect("a tile command");
            let tile = usize::from(body[at + 2]);
            let samples = body[at + 9..at + 9 + CHUNK_SIZE].to_vec();
            (tile, samples)
        })
        .collect()
}

/// A panel as the firmware may hold it: filling each sample's block (what it
/// does on the first pass), or storing only the sample.
struct Panel {
    pixels: Vec<u16>,
    palette: [u16; 256],
    /// A palette received and not shown yet: the panel takes it up with the
    /// next tile, as the official software always sends them (BUG-0290).
    pending: Option<[u16; 256]>,
    fills: bool,
}

/// The palette a message loads, when it carries one.
fn palette_in(message: &[u8]) -> Option<[u16; 256]> {
    let mut at = 8;
    while at < message.len() {
        match message[at] {
            0x00 | 0x14 => at += 1,
            0x10 => at += 24,
            0x11 => at += 2,
            0x12 | 0x13 => at += 5,
            0x31 => at += 4,
            0x38 => at += 16,
            0x37 => at += 9 + CHUNK_SIZE,
            0x33 => {
                let mut palette = [0u16; 256];
                for (entry, slot) in palette.iter_mut().enumerate() {
                    let byte = at + 7 + entry * 2;
                    *slot = u16::from_le_bytes([message[byte], message[byte + 1]]);
                }
                return Some(palette);
            }
            _ => return None,
        }
    }
    None
}

impl Panel {
    fn new(fills: bool) -> Self {
        Self {
            pixels: vec![u16::MAX; WIDTH * HEIGHT],
            palette: [0; 256],
            pending: None,
            fills,
        }
    }

    fn apply(&mut self, sent: &[Vec<u8>]) {
        for message in sent {
            if let Some(palette) = palette_in(message) {
                self.pending = Some(palette);
            }
            if !tiles_in(std::slice::from_ref(message)).is_empty() {
                if let Some(palette) = self.pending.take() {
                    self.palette = palette;
                }
            }
            self.apply_tiles(std::slice::from_ref(message));
        }
    }

    fn apply_tiles(&mut self, sent: &[Vec<u8>]) {
        for (tile, samples) in tiles_in(sent) {
            let (dx, dy) = TILE_OFFSETS[tile];
            let (width, height) = if self.fills {
                TILE_BLOCKS[tile]
            } else {
                (1, 1)
            };
            for (index, value) in samples.iter().enumerate() {
                let x = (index % (WIDTH / 8)) * 8 + usize::from(dx);
                let y = (index / (WIDTH / 8)) * 4 + usize::from(dy);
                for row in 0..usize::from(height) {
                    for column in 0..usize::from(width) {
                        self.pixels[(y + row) * WIDTH + x + column] = u16::from(*value);
                    }
                }
            }
        }
    }

    /// Whether the panel shows `screen`'s colors, every pixel.
    fn shows(&self, screen: &Screen) -> bool {
        let frame = render(screen).unwrap();
        self.pixels.iter().zip(&frame.pixels).all(|(held, want)| {
            *held != u16::MAX
                && self.palette[usize::from(*held)] == frame.palette[usize::from(*want)]
        })
    }
}

#[test]
fn a_coarse_tile_is_never_sent_after_a_finer_one_inside_its_block() {
    // The firmware's blocks nest: a tile's block never covers an earlier
    // tile's sample, so sending coarse to fine never undoes a sent tile.
    for (tile, (width, height)) in TILE_BLOCKS.iter().enumerate() {
        let (dx, dy) = TILE_OFFSETS[tile];
        assert!(usize::from(dx + width) <= 8 && usize::from(dy + height) <= 4);
        for (earlier, (ex, ey)) in TILE_OFFSETS.iter().copied().enumerate().take(tile) {
            let inside = (dx..dx + width).contains(&ex) && (dy..dy + height).contains(&ey);
            assert!(!inside, "tile {tile} covers tile {earlier}");
        }
    }
}

#[test]
fn a_new_volume_sends_the_palette_with_the_carrier_tile_only_and_ends_right() {
    let mut painter = Painter::default();
    let start = Instant::now();
    let first = run(&mut painter, start, TILE_EVERY * 40);
    let mut filled = Panel::new(true);
    let mut sampled = Panel::new(false);
    filled.apply(&first);
    sampled.apply(&first);
    // Nothing was shown yet: the first page is still drawn whole.
    painter.show(&page(40));
    let whole = run(&mut painter, start + TILE_EVERY * 41, TILE_EVERY * 40);
    assert_eq!(draws(&whole).len(), CHUNK_COUNT);
    filled.apply(&whole);
    sampled.apply(&whole);

    // The figure and the bar are palette slots: a new volume is one palette,
    // carried by the finest tile with the samples the panel already holds,
    // so nothing else on the screen moves. A palette alone is never shown.
    painter.show(&page(42));
    let later = start + TILE_EVERY * 82;
    let change = run(&mut painter, later, TILE_EVERY * 40);
    let carried = tiles_in(&change);
    assert_eq!(carried.len(), 1);
    assert_eq!(carried[0].0, CARRIER_TILE);
    assert_eq!(
        TILE_BLOCKS[CARRIER_TILE],
        (1, 1),
        "the carrier fills no block"
    );
    assert_eq!(carried[0].1, render(&page(42)).unwrap().tile(CARRIER_TILE));
    assert_eq!(palettes_in(&change), 1);
    let message = change
        .iter()
        .find(|message| palette_in(message).is_some())
        .unwrap();
    assert_eq!(
        tiles_in(std::slice::from_ref(message)).len(),
        1,
        "the palette and its tile travel in one message"
    );
    filled.apply(&change);
    sampled.apply(&change);
    assert!(filled.shows(&page(42)) && sampled.shows(&page(42)));
    assert!(!painter.is_drawing());

    // It goes out within one tile period.
    painter.show(&page(44));
    let soon = run(
        &mut painter,
        later + TILE_EVERY * 41,
        TILE_EVERY - Duration::from_millis(1),
    );
    assert_eq!(palettes_in(&soon), 1);
}

#[test]
fn a_page_that_comes_in_mid_draw_supersedes_the_one_being_drawn() {
    let mut painter = Painter::default();
    let mut filled = Panel::new(true);
    let mut sampled = Panel::new(false);
    painter.show(&page(40));
    let start = Instant::now();
    let begun = run(&mut painter, start, TILE_EVERY * 3);
    assert_eq!(draws(&begun).len(), 4);
    painter.show(&page(50));
    painter.show(&page(60));
    let rest = run(&mut painter, start + TILE_EVERY * 4, TILE_EVERY * 80);
    // Not the rest of the first page and then the newest whole: the pass
    // goes on with the newest page, one more pass at most fixes what the
    // first tiles held, and never a tile of the page in between.
    let tiles = draws(&rest);
    assert!(tiles.len() <= 2 * CHUNK_COUNT, "{} tiles", tiles.len());
    for panel in [&mut filled, &mut sampled] {
        panel.apply(&begun);
        panel.apply(&rest);
        assert!(panel.shows(&page(60)));
    }
    let fifty = render(&page(50)).unwrap();
    let sixty = render(&page(60)).unwrap();
    for (tile, samples) in tiles_in(&rest) {
        if fifty.tile(tile) != sixty.tile(tile) {
            assert_ne!(samples, fifty.tile(tile), "tile {tile} of the stale page");
        }
    }
}

#[test]
fn a_turn_is_followed_live_and_the_panel_settles_on_the_last_volume() {
    let mut painter = Painter::default();
    let start = Instant::now();
    painter.show(&page(10));
    let mut sent = run(&mut painter, start, TILE_EVERY * 40);
    // A turn: a new volume every 20 ms, for a second.
    let mut at = start + TILE_EVERY * 41;
    for step in 0..50u8 {
        painter.show(&page(10 + step));
        sent.extend(run(&mut painter, at, Duration::from_millis(19)));
        at += Duration::from_millis(20);
    }
    sent.extend(run(&mut painter, at, TILE_EVERY * 40));
    let mut filled = Panel::new(true);
    let mut sampled = Panel::new(false);
    filled.apply(&sent);
    sampled.apply(&sent);
    assert!(filled.shows(&page(59)) && sampled.shows(&page(59)));
}

/// BUG-0082 and BUG-0276: every new volume of a turn needed tile 0 again,
/// and tile 0 fills an 8x4 block around each of its samples across the
/// whole screen, so every label and figure went to blocks and back on each
/// detent. A volume is now a palette change: a turn draws no tile, only the
/// carrier goes again with each palette (BUG-0290), one pixel per sample.
#[test]
fn a_long_turn_never_keeps_the_whole_screen_in_coarse_blocks() {
    let mut painter = Painter::default();
    let start = Instant::now();
    painter.show(&page(10));
    let first = run(&mut painter, start, TILE_EVERY * 40);
    let mut panel = Panel::new(true);
    panel.apply(&first);
    // Three seconds of turning: a new volume every 20 ms.
    let mut at = start + TILE_EVERY * 41;
    let mut during = Vec::new();
    for step in 0..150u8 {
        painter.show(&page(10 + step % 90));
        during.extend(run(&mut painter, at, Duration::from_millis(19)));
        at += Duration::from_millis(20);
    }
    assert!(
        tiles_in(&during)
            .iter()
            .all(|(tile, _)| *tile == CARRIER_TILE),
        "a turn drew tiles"
    );
    // At most one palette per tile period: the panel's own pace.
    assert!(palettes_in(&during) <= 3_000 / TILE_EVERY.as_millis() as usize + 1);
    // And it settles on the last volume under both firmware models.
    let rest = run(&mut painter, at, TILE_EVERY * 80);
    let mut sampled = Panel::new(false);
    sampled.apply(&first);
    for model in [&mut panel, &mut sampled] {
        model.apply(&during);
        model.apply(&rest);
    }
    let last = page(10 + 149 % 90);
    assert!(panel.shows(&last) && sampled.shows(&last));
    assert!(!painter.is_drawing());
}

/// The mixer page draws no frames of its own: no lines between the knobs.
#[test]
fn the_mixer_page_has_no_lines_between_the_knobs() {
    let frame = render(&page(40)).unwrap();
    let background = pixel(&frame, 2, 2);
    for column in 1..4 {
        let x = column * WIDTH / 4;
        for y in 12..HEIGHT - 12 {
            if (104..252).contains(&y) {
                continue;
            }
            assert_eq!(pixel(&frame, x, y), background, "line at ({x}, {y})");
        }
    }
}

#[test]
fn off_switches_the_screen_off_and_on_sets_it_up_again() {
    let mut painter = Painter::default();
    painter.show(&page(40));
    let start = Instant::now();
    run(&mut painter, start, TILE_EVERY * 40);
    let mut off = page(40);
    off.mode = DisplayMode::Off;
    painter.show(&off);
    let message = message_of(&painter.next(start + TILE_EVERY * 41).unwrap());
    assert_eq!(&message[8..], &[&SCREEN_OFF[..], &[END]].concat()[..]);
    painter.show(&page(40));
    let sent = run(&mut painter, start + TILE_EVERY * 42, TILE_EVERY * 40);
    let tiles = draws(&sent);
    assert_eq!(tiles.len(), CHUNK_COUNT);
    assert_eq!(&tiles[0][8..13], &SCREEN_ON);
}

#[test]
fn an_acknowledgement_goes_out_first() {
    let mut painter = Painter::default();
    painter.show(&page(40));
    painter.acknowledge();
    assert_eq!(painter.wait(Instant::now()), Duration::ZERO);
    let message = message_of(&painter.next(Instant::now()).unwrap());
    assert_eq!(&message[8..], &[ACK, END]);
}

fn pixel(frame: &IndexedFrame, x: usize, y: usize) -> u8 {
    frame.pixels[y * WIDTH + x]
}

/// The color the panel shows at `(x, y)`.
fn color(frame: &IndexedFrame, x: usize, y: usize) -> u16 {
    frame.palette[usize::from(pixel(frame, x, y))]
}

#[test]
fn the_page_shows_each_knob_volume_as_a_bar() {
    let frame = render(&page(50)).unwrap();
    let background = pixel(&frame, 2, 2);
    // Knob 1 at 50%: the bar's lower half filled, its upper half empty track.
    let center = 55;
    let near_bottom = color(&frame, center, 204);
    let near_top = color(&frame, center, 106);
    assert_ne!(near_bottom, near_top);
    assert_ne!(near_top, color(&frame, 2, 2));
    // Knob 2 is muted at 100%: filled to the top, in another color.
    let muted_top = color(&frame, 175, 106);
    assert_ne!(muted_top, near_top);
    assert_ne!(muted_top, near_bottom);
    // Knob 3 follows nothing playing: an empty track.
    assert_eq!(color(&frame, 295, 204), near_top);
    // Text is drawn under each label row.
    for column in 0..4 {
        let row = &frame.pixels[18 * WIDTH + column * 120..18 * WIDTH + column * 120 + 120];
        let label_rows: Vec<u8> = (18..32)
            .flat_map(|y| {
                frame.pixels[y * WIDTH + column * 120..y * WIDTH + column * 120 + 120].to_vec()
            })
            .collect();
        assert!(
            row.len() == 120 && label_rows.iter().any(|value| *value != background),
            "{column}"
        );
    }
    // A long name stays inside its column.
    for y in 18..32 {
        assert_eq!(pixel(&frame, 361, y), background);
        assert_eq!(pixel(&frame, 479, y), background);
    }
}

#[test]
fn a_second_page_is_marked_under_the_bars_with_the_page_shown_lit() {
    let alone = render(&page(50)).unwrap();
    let background = pixel(&alone, 2, 2);
    // One page: nothing under the bars.
    for x in 0..WIDTH {
        assert_eq!(pixel(&alone, x, 262), background, "{x}");
    }
    let mut first = page(50);
    first.page = PageMark { index: 0, count: 2 };
    let mut second = first.clone();
    second.page.index = 1;
    let first = render(&first).unwrap();
    let second = render(&second).unwrap();
    // Two dots centered at the bottom: 6 wide, 8 apart, starting at x 230.
    let (left, right) = ((233, 262), (247, 262));
    assert_ne!(pixel(&first, left.0, left.1), background);
    assert_ne!(pixel(&first, right.0, right.1), background);
    assert_ne!(
        pixel(&first, left.0, left.1),
        pixel(&first, right.0, right.1)
    );
    assert_eq!(
        pixel(&first, left.0, left.1),
        pixel(&second, right.0, right.1)
    );
    assert_eq!(
        pixel(&first, right.0, right.1),
        pixel(&second, left.0, left.1)
    );
    // Only the marker differs from the page without one.
    for y in 0..256 {
        for x in 0..WIDTH {
            assert_eq!(pixel(&first, x, y), pixel(&alone, x, y), "{x},{y}");
        }
    }
}

#[test]
fn a_different_volume_draws_a_different_page_and_off_draws_none() {
    assert_ne!(render(&page(10)), render(&page(90)));
    assert_eq!(render(&page(10)), render(&page(10)));
    let mut off = page(10);
    off.mode = DisplayMode::Off;
    assert!(render(&off).is_none());
}

fn session(id: &str, program: &str, volume: u8, muted: bool) -> Session {
    Session {
        id: id.to_owned(),
        program: program.to_owned(),
        pid: 1,
        system: false,
        idle: false,
        volume,
        muted,
    }
}

#[test]
fn the_engine_shows_each_knob_after_this_report_applies() {
    let engine = Engine::new(Settings::default(), KnobMap::default());
    let sessions = [
        session("a", "Discord.exe", 30, false),
        session("b", "Spotify.exe", 70, true),
    ];
    let output = Output {
        volume: 55,
        muted: false,
    };
    let commands = [
        Command::SetVolume {
            id: "a".into(),
            volume: 32,
        },
        Command::SetOutputVolume { volume: 57 },
    ];
    let screen = engine.screen(&sessions, output, &commands);
    assert_eq!(screen.mode, DisplayMode::Mixer);
    assert_eq!(screen.brightness, 80);
    assert_eq!(screen.knobs[0], knob("Calls", Some(32), false));
    assert_eq!(screen.knobs[1], knob("Music", Some(70), true));
    assert_eq!(screen.knobs[2], knob("Games", None, false));
    assert_eq!(screen.knobs[3], knob("Output", Some(57), false));
}

fn lit(frame: &IndexedFrame, x: std::ops::Range<usize>, y: std::ops::Range<usize>) -> usize {
    y.flat_map(|row| x.clone().map(move |column| (column, row)))
        .filter(|&(column, row)| pixel(frame, column, row) != pixel(frame, 2, 2))
        .count()
}

fn person(name: &str, speaking: bool, muted: bool) -> Person {
    Person {
        name: name.to_owned(),
        speaking,
        muted,
        deafened: false,
    }
}

#[test]
fn spanish_accents_are_drawn_and_differ_from_the_plain_letters() {
    // Same word, one accented: the accent dots sit above the letters.
    let mut plain = page(50);
    plain.knobs[1].label = "MUSICA".to_owned();
    let mut accented = page(50);
    accented.knobs[1].label = "Música".to_owned();
    let (plain, accented) = (render(&plain).unwrap(), render(&accented).unwrap());
    assert_ne!(plain, accented);
    // The label's capitals start at row 18; the accent is drawn above them,
    // clear of the capitals' smoothed top edge (x 120 is the divider).
    assert_eq!(lit(&plain, 121..240, 6..17), 0);
    assert!(lit(&accented, 121..240, 6..17) > 0);
    // Every Spanish letter has a glyph of its own, none is the unknown box.
    let unknown = {
        let mut screen = page(50);
        screen.knobs[1].label = "\u{4e2d}".to_owned();
        render(&screen).unwrap()
    };
    for letter in ["Á", "É", "Í", "Ó", "Ú", "Ñ", "Ü", "¿", "¡", "á", "ñ", "ü"] {
        let mut screen = page(50);
        screen.knobs[1].label = letter.to_owned();
        let frame = render(&screen).unwrap();
        assert_ne!(frame, unknown, "{letter}");
        assert_ne!(frame, plain, "{letter}");
    }
    // Lower case draws as upper case.
    let upper = {
        let mut screen = page(50);
        screen.knobs[1].label = "ÑÚ".to_owned();
        render(&screen).unwrap()
    };
    let lower = {
        let mut screen = page(50);
        screen.knobs[1].label = "ñú".to_owned();
        render(&screen).unwrap()
    };
    assert_eq!(upper, lower);
}

fn call() -> Call {
    Call {
        participants: vec![
            person("Ana", true, false),
            person("Bea", false, true),
            person("Carlos", false, false),
        ],
        self_muted: false,
        self_deafened: false,
    }
}

#[test]
fn the_call_page_shows_the_call_and_falls_back_to_the_knobs_without_one() {
    let mut screen = page(50);
    screen.mode = DisplayMode::Call;
    let mixer = render(&page(50)).unwrap();
    // No call: the knobs.
    assert_eq!(render(&screen).unwrap(), mixer);
    screen.call = Some(call());
    let in_call = render(&screen).unwrap();
    assert_ne!(in_call, mixer);
    // Ana is speaking: her row's square is lit; Carlos' is not.
    assert!(lit(&in_call, 16..26, 106..116) > 0);
    assert_eq!(lit(&in_call, 16..26, 166..176), 0);
    // Muting this computer changes the page, and so does the language.
    let mut muted = screen.clone();
    muted.call.as_mut().unwrap().self_muted = true;
    assert_ne!(render(&muted).unwrap(), in_call);
    let mut spanish = screen.clone();
    spanish.locale = Locale::EsEs;
    assert_ne!(render(&spanish).unwrap(), in_call);
    // Many people: five rows, the last counting the rest, nothing below.
    let mut crowded = screen.clone();
    crowded.call.as_mut().unwrap().participants = (0..40)
        .map(|n| person(&format!("P{n}"), false, false))
        .collect();
    let frame = render(&crowded).unwrap();
    assert!(lit(&frame, 0..WIDTH, 224..240) > 0);
    assert_eq!(lit(&frame, 0..WIDTH, 256..HEIGHT), 0);
}

#[test]
fn the_now_playing_page_shows_the_track_and_falls_back_to_the_knobs() {
    let mut screen = page(50);
    screen.mode = DisplayMode::NowPlaying;
    let mixer = render(&page(50)).unwrap();
    assert_eq!(render(&screen).unwrap(), mixer);
    screen.playing = NowPlaying::new(
        "  Canción de una noche muy larga que no cabe en dos líneas de la pantalla ",
        "Rosalía",
        true,
    );
    let playing = render(&screen).unwrap();
    assert_ne!(playing, mixer);
    // Title on two lines, artist under it, all inside the margins.
    assert!(lit(&playing, 0..WIDTH, 76..104) > 0);
    assert!(lit(&playing, 0..WIDTH, 120..148) > 0);
    assert!(lit(&playing, 0..WIDTH, 190..211) > 0);
    assert_eq!(lit(&playing, 0..16, 0..HEIGHT), 0);
    assert_eq!(lit(&playing, WIDTH - 16..WIDTH, 0..HEIGHT), 0);
    let mut paused = screen.clone();
    paused.playing.as_mut().unwrap().playing = false;
    assert_ne!(render(&paused).unwrap(), playing);
    // A session that names nothing is nothing playing.
    assert_eq!(NowPlaying::new(" ", "\u{7}", true), None);
    assert_eq!(
        NowPlaying::new("a\nb", "", false).map(|now| now.title),
        Some("ab".to_owned())
    );
}

#[test]
fn a_new_call_or_track_redraws_the_page() {
    let mut painter = Painter::default();
    let start = Instant::now();
    let mut screen = page(50);
    screen.mode = DisplayMode::Call;
    screen.call = Some(call());
    painter.show(&screen);
    let first = run(&mut painter, start, Duration::from_secs(3));
    assert_eq!(draws(&first).len(), 32);
    screen.call.as_mut().unwrap().self_deafened = true;
    painter.show(&screen);
    let second = run(
        &mut painter,
        start + Duration::from_secs(3),
        Duration::from_secs(3),
    );
    assert_eq!(draws(&second).len(), 32);
}

fn idle_page(cpu: u8) -> Screen {
    let mut screen = page(50);
    screen.idle = Some(Idle {
        clock: "12:34".to_owned(),
        rows: vec![IdleRow {
            label: "CPU".to_owned(),
            value: format!("{cpu}%"),
            percent: Some(cpu),
        }],
    });
    screen
}

fn palettes_in(sent: &[Vec<u8>]) -> usize {
    sent.iter()
        .filter(|message| {
            message[8..]
                .windows(7)
                .any(|w| w == [0x33, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00])
        })
        .count()
}

#[test]
fn an_idle_page_that_changes_every_second_is_still_seen_whole() {
    let mut painter = Painter::default();
    let start = Instant::now();
    painter.show(&idle_page(10));
    let mut sent = run(&mut painter, start, TILE_EVERY * 10);
    // A new reading mid-draw: the page being drawn is finished first, not
    // restarted from its coarse tiles (which left the panel blocky for good).
    painter.show(&idle_page(20));
    sent.extend(run(&mut painter, start + TILE_EVERY * 11, TILE_EVERY * 40));
    let first = tiles_in(&sent);
    assert_eq!(first.len(), CHUNK_COUNT);
    let tens = render(&idle_page(10)).unwrap();
    for (tile, samples) in &first {
        assert_eq!(
            samples,
            &tens.tile(*tile),
            "tile {tile} is of the first page"
        );
    }
    let mut panel = Panel::new(true);
    panel.apply(&sent);
    assert!(panel.shows(&idle_page(10)));
    // It stays whole for the hold, then the newest reading is drawn, to the end.
    let finished = start + TILE_EVERY * 51;
    let held = run(&mut painter, finished, IDLE_HOLD - TILE_EVERY * 30);
    assert!(draws(&held).is_empty());
    let next = run(&mut painter, finished + IDLE_HOLD, TILE_EVERY * 40);
    assert!(!draws(&next).is_empty());
    panel.apply(&next);
    assert!(panel.shows(&idle_page(20)));
    assert!(!painter.is_drawing());
}

#[test]
fn touching_a_control_leaves_the_idle_page_at_once() {
    let mut painter = Painter::default();
    let start = Instant::now();
    painter.show(&idle_page(10));
    let begun = run(&mut painter, start, TILE_EVERY * 5);
    painter.show(&page(70));
    let rest = run(
        &mut painter,
        start + TILE_EVERY * 6,
        TILE_EVERY - Duration::from_millis(1),
    );
    let seventy = render(&page(70)).unwrap();
    let tiles = tiles_in(&rest);
    assert_eq!(tiles.len(), 1);
    assert_eq!(tiles[0].1, seventy.tile(tiles[0].0));
    let mut panel = Panel::new(true);
    panel.apply(&begun);
    panel.apply(&rest);
    panel.apply(&run(&mut painter, start + TILE_EVERY * 8, TILE_EVERY * 40));
    assert!(panel.shows(&page(70)));
}

fn themed(volume: u8, look: &Look) -> Screen {
    let mut screen = page(volume);
    screen.theme = Arc::new(Theme::new(look));
    screen
}

#[test]
fn a_new_look_sends_its_palette_once_and_redraws_the_whole_page() {
    let mut painter = Painter::default();
    let start = Instant::now();
    painter.show(&page(40));
    let first = run(&mut painter, start, TILE_EVERY * 40);
    assert_eq!(palettes_in(&first), 1);
    // The same look, another volume: its palette with the carrier tile only.
    painter.show(&page(41));
    let later = run(&mut painter, start + TILE_EVERY * 41, TILE_EVERY * 40);
    assert_eq!(palettes_in(&later), 1);
    let carried: Vec<usize> = tiles_in(&later).into_iter().map(|(tile, _)| tile).collect();
    assert_eq!(carried, [CARRIER_TILE]);
    // A new background color: its palette rides on the first tile, and the
    // page is drawn whole in it.
    let look = Look {
        background_color: "#203040".into(),
        ..Look::default()
    };
    painter.show(&themed(41, &look));
    let changed = run(&mut painter, start + TILE_EVERY * 82, TILE_EVERY * 40);
    assert_eq!(palettes_in(&changed), 1);
    assert_eq!(palettes_in(&[draws(&changed)[0].clone()]), 1);
    assert_eq!(draws(&changed).len(), CHUNK_COUNT);
    assert!(!painter.is_drawing());
}

#[test]
fn letters_have_smooth_edges_in_the_palette_shades() {
    let frame = render(&page(50)).unwrap();
    let theme = Theme::default();
    // The name "CALLS" over knob 1 (rows 14..34): more than the two flat
    // colors a blown-up bitmap gives, and every one a palette color.
    let mut seen = std::collections::BTreeSet::new();
    for y in 14..34 {
        for x in 0..120 {
            seen.insert(pixel(&frame, x, y));
        }
    }
    assert!(seen.len() > 4, "{seen:?}");
    assert!(seen
        .iter()
        .all(|index| usize::from(*index) < theme::PICTURE_SLOTS_FROM));
    // The look's own slots are the look's; the rest belong to the page.
    let fixed = theme.animated_from;
    assert_eq!(frame.palette[..fixed], theme.palette[..fixed]);
}

#[test]
fn a_look_recolours_the_page_and_a_knob_picture_takes_the_top_of_its_column() {
    let picture = {
        let image = image_png(8, 8, [250, 200, 0, 255]);
        format!("data:image/png;base64,{image}")
    };
    let look = Look {
        background_color: "#ffffff".into(),
        accent_color: "#00aa00".into(),
        knob_images: [picture, String::new(), String::new(), String::new()],
        ..Look::default()
    };
    let screen = themed(50, &look);
    let frame = render(&screen).unwrap();
    let rgb = |index: u8| frame.palette[usize::from(index)];
    assert_eq!(rgb(pixel(&frame, 2, 2)), display::rgb565(255, 255, 255));
    assert_eq!(rgb(pixel(&frame, 60, 204)), display::rgb565(0, 170, 0));
    // The picture sits in a 40 px square at the top of knob 1's column.
    assert_eq!(rgb(pixel(&frame, 60, 26)), display::rgb565(250, 200, 0));
    // Knob 2 has none: its name is where it always was.
    assert_ne!(rgb(pixel(&frame, 180, 26)), display::rgb565(250, 200, 0));
}

/// A solid PNG, base64.
fn image_png(width: u32, height: u32, color: [u8; 4]) -> String {
    use base64::Engine as _;
    let picture = image::RgbaImage::from_pixel(width, height, image::Rgba(color));
    let mut bytes = Vec::new();
    picture
        .write_to(
            &mut std::io::Cursor::new(&mut bytes),
            image::ImageFormat::Png,
        )
        .unwrap();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// The four buttons' names sit in an action zone under the firmware's line,
/// in its cells, as on Stream Control's screen; the bars stop above that line
/// with or without names.
#[test]
fn named_buttons_get_an_action_zone_under_the_bars() {
    let plain = render(&page(100)).unwrap();
    let mut named = page(100);
    named.buttons = ["Mute mic", "", "Camera", ""].map(String::from);
    let zoned = render(&named).unwrap();
    let background = pixel(&plain, 2, 2);
    let zone = ZONE;
    // The first knob's bar (full) ends above the line, names or not.
    let bar_x = WIDTH / 8;
    for frame in [&plain, &zoned] {
        assert_ne!(pixel(frame, bar_x, ACTION_ZONE_ROW - 3), background);
        assert_eq!(pixel(frame, bar_x, ACTION_ZONE_ROW - 1), background);
        assert_eq!(pixel(frame, bar_x, zone.start + 2), background);
    }
    // Letters are drawn in the zone under a named button and nothing under one with no name.
    let inked = |frame: &IndexedFrame, column: usize| {
        zone.clone().any(|y| {
            (column * WIDTH / 4 + 8..(column + 1) * WIDTH / 4 - 8)
                .any(|x| pixel(frame, x, y) != background)
        })
    };
    assert!(inked(&zoned, 0));
    assert!(inked(&zoned, 2));
    assert!(!inked(&zoned, 1));
    assert!(!inked(&zoned, 3));
}

#[test]
fn a_call_action_draws_its_icon_beside_its_name_and_alone_without_one() {
    use polaris_stream100::screen::Glyph;
    let background = pixel(&render(&page(100)).unwrap(), 2, 2);
    let zone = ZONE;
    let inked = |frame: &IndexedFrame, columns: std::ops::Range<usize>| {
        zone.clone()
            .any(|y| columns.clone().any(|x| pixel(frame, x, y) != background))
    };
    // An icon with no name still opens the zone and is drawn in its column.
    let mut icon_only = page(100);
    icon_only.button_icons = [None, Some(Glyph::Mic), None, None];
    let frame = render(&icon_only).unwrap();
    assert!(inked(&frame, 120 + 50..120 + 70));
    assert!(!inked(&frame, 8..112));
    // With a name, the icon moves left of the center to make room for it.
    let mut named = page(100);
    named.buttons = ["Mute mic", "", "", ""].map(String::from);
    named.button_icons = [Some(Glyph::Mic), None, None, None];
    let with_icon = render(&named).unwrap();
    named.button_icons = [None; 4];
    let without = render(&named).unwrap();
    assert_ne!(with_icon.pixels, without.pixels);
    assert!(inked(&with_icon, 12..32));
}

#[test]
fn the_action_zone_style_draws_tiles_or_a_line_only_under_lit_buttons() {
    use polaris_stream100::theme::ActionZone;
    let styled = |zone: ActionZone| {
        let mut screen = page(100);
        screen.buttons = ["Mute mic", "", "", ""].map(String::from);
        screen.theme = Arc::new(Theme::new(&Look {
            action_zone: zone,
            ..Look::default()
        }));
        render(&screen).unwrap()
    };
    let plain = styled(ActionZone::Plain);
    let boxed = styled(ActionZone::Boxed);
    let bar = styled(ActionZone::Bar);
    let background = pixel(&plain, 2, 2);
    let top = ZONE.start;
    // A tile's corner under the named button, none under the empty one.
    assert_eq!(pixel(&plain, 8, top + 1), background);
    assert_ne!(pixel(&boxed, 8, top + 1), background);
    assert_eq!(pixel(&boxed, 120 + 8, top + 1), background);
    // The line sits at the zone's top, the accent color, only under the lit button.
    assert_ne!(pixel(&bar, 12, top), background);
    assert_eq!(pixel(&bar, 120 + 12, top), background);
}

/// Where the knobs page's action zone starts.
const ACTION_ZONE_ROW: usize = 208;

/// Where the four buttons' names go, 34 rows.
const ZONE: std::ops::Range<usize> = ACTION_ZONE_ROW + 4..ACTION_ZONE_ROW + 4 + 34;

/// What the panel shows for `frame`: the image, then the firmware's
/// separators drawn over it in the configuration's color (`line`), RGB565
/// as the panel holds it.
fn on_the_panel(frame: &IndexedFrame, line: (u8, u8, u8)) -> Vec<u8> {
    let mut rgb = frame.rgb();
    let (red, green, blue) = theme::shown_color(display::rgb565(line.0, line.1, line.2));
    for (x, y) in separator_pixels() {
        let at = (y * WIDTH + x) * 3;
        rgb[at..at + 3].copy_from_slice(&[red, green, blue]);
    }
    rgb
}

/// Every kind of page, on a plain look, a light one and a background picture.
fn every_page() -> Vec<(String, Screen)> {
    let picture = Arc::new(Theme::new(&Look {
        background_image: format!(
            "data:image/png;base64,{}",
            image_png(480, 272, [200, 40, 40, 255])
        ),
        ..Look::default()
    }));
    let light = Arc::new(Theme::new(&Look {
        background_color: "#e0e0e0".into(),
        ..Look::default()
    }));
    let mut named = page(100);
    named.buttons = ["Mute mic", "Deafen", "Camera", "Hang up"].map(String::from);
    named.levels = [Some(90); 4];
    named.peaks = [Some(100); 4];
    named.page = PageMark { index: 1, count: 3 };
    let mut in_call = page(50);
    in_call.mode = DisplayMode::Call;
    in_call.call = Some(call());
    let mut playing = page(50);
    playing.mode = DisplayMode::NowPlaying;
    playing.playing = NowPlaying::new("A song", "An artist", true);
    let mut locked = page(50);
    locked.locked = true;
    let mut pages = Vec::new();
    for (look, theme) in [
        ("plain", Arc::default()),
        ("light", light),
        ("picture", picture),
    ] {
        for (kind, screen) in [
            ("knobs", page(40)),
            ("knobs with names, meters and dots", named.clone()),
            ("call", in_call.clone()),
            ("now playing", playing.clone()),
            ("idle", idle_page(60)),
            ("lock", locked.clone()),
        ] {
            let mut screen = screen;
            screen.theme = Arc::clone(&theme);
            pages.push((format!("{kind} on {look}"), screen));
        }
    }
    pages
}

/// BUG-0400: the firmware draws its separators over every page, so the
/// preview (the image itself) carries them for the two to match - and on a
/// plain look they are the background's own color, never black.
#[test]
fn the_panel_shows_exactly_the_preview_on_every_page() {
    for (name, screen) in every_page() {
        let frame = render(&screen).expect(&name);
        let line = page_separator(&screen);
        assert!(
            on_the_panel(&frame, line) == frame.rgb(),
            "{name}: the panel differs from the preview under the separators"
        );
        let index = frame.pixels[*display::SEPARATOR_ROWS.start() * WIDTH + 120];
        for (x, y) in separator_pixels() {
            assert_eq!(frame.pixels[y * WIDTH + x], index, "{name}: ({x}, {y})");
        }
    }
    let plain = Theme::default();
    let (red, green, blue) = plain.colors[theme::BACKGROUND];
    let background = theme::shown_color(display::rgb565(red, green, blue));
    assert_eq!(page_separator(&page(40)), background);
}

/// BUG-0400: on the knobs page nothing crosses the firmware's separators -
/// the bars and meters end above the line, the names sit in its cells and the
/// page dots leave its middle line in a gap - so on a plain look the lines
/// are the background's color over background and cannot be seen.
#[test]
fn nothing_on_the_knobs_page_crosses_the_firmware_lines() {
    let (_, named) = &every_page()[1];
    let frame = render(named).unwrap();
    let background = pixel(&frame, 2, 2);
    let row = ACTION_ZONE_ROW;
    for x in 0..WIDTH {
        assert_eq!(
            pixel(&frame, x, row - 2),
            background,
            "above the line at {x}"
        );
        assert_eq!(
            pixel(&frame, x, row + 2),
            background,
            "under the line at {x}"
        );
    }
    for column in display::SEPARATOR_COLUMNS {
        for y in row..HEIGHT {
            assert_eq!(
                pixel(&frame, column - 2, y),
                background,
                "left of {column} at {y}"
            );
            assert_eq!(
                pixel(&frame, column + 2, y),
                background,
                "right of {column} at {y}"
            );
        }
    }
}
#[test]
fn the_firmware_separators_take_the_background_color_not_black() {
    // The firmware draws its action-zone separators over a custom background
    // in the configuration's color; zero drew black lines on every page.
    let configuration = display::screen_configuration((0x12, 0x34, 0x56));
    assert_eq!(&configuration[..12], &CUSTOM_BACKGROUND[..12]);
    assert_eq!(&configuration[..3], &[0x38, 0x00, 0xff]);
    assert_eq!(&configuration[3..11], &[0; 8], "no gradient colors");
    assert_eq!(configuration[11], 1, "action-zone style 1");
    assert_eq!(&configuration[12..], &[0x56, 0x34, 0x12, 0xff]);
    let look = |color: &str| {
        Theme::new(&Look {
            background_color: color.into(),
            ..Look::default()
        })
    };
    assert_eq!(separator_color(&look("#203040")), (0x20, 0x30, 0x40));
    let plain = Theme::default();
    assert_eq!(separator_color(&plain), plain.colors[theme::BACKGROUND]);
    // The lock page is the mark on that same color, so its lines vanish too.
    let mut locked = page(40);
    locked.locked = true;
    let frame = render(&locked).unwrap();
    let rgb = frame.rgb();
    let (red, green, blue) = separator_color(&plain);
    let at = (*display::SEPARATOR_ROWS.start() * WIDTH + 120) * 3;
    let shown = display::rgb565(red, green, blue);
    assert_eq!(display::rgb565(rgb[at], rgb[at + 1], rgb[at + 2]), shown);
}

#[test]
fn another_look_sends_its_separator_color_with_its_palette() {
    let mut painter = Painter::default();
    painter.show(&page(40));
    let start = Instant::now();
    let first = run(&mut painter, start, TILE_EVERY * 40);
    assert_eq!(draws(&first).len(), CHUNK_COUNT);
    let mut light = page(40);
    light.theme = Arc::new(Theme::new(&Look {
        background_color: "#e0e0e0".into(),
        ..Look::default()
    }));
    painter.show(&light);
    let later = start + TILE_EVERY * 41;
    let sent = run(&mut painter, later, TILE_EVERY * 40);
    let tiles = draws(&sent);
    let wanted = display::screen_configuration(page_separator(&light));
    let body = &tiles[0][8..];
    assert!(
        body.windows(wanted.len()).any(|window| window == wanted),
        "the first tile of the new look carries its configuration"
    );
    assert!(
        tiles[1..].iter().all(|tile| !tile[8..]
            .windows(wanted.len())
            .any(|window| window == wanted)),
        "and only that one"
    );
}

#[test]
fn the_latest_page_is_a_png_of_the_panel_and_its_generation_moves_only_on_change() {
    use polaris_stream100::screen::{generation, latest_png, post};
    post(page(40));
    let before = generation();
    post(page(40));
    assert_eq!(generation(), before);
    post(page(41));
    assert_ne!(generation(), before);
    let url = latest_png().expect("a page was posted");
    let png = url
        .strip_prefix("data:image/png;base64,")
        .expect("a PNG data URL");
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(png)
        .unwrap();
    let decoded = image::load_from_memory(&bytes).unwrap().to_rgb8();
    assert_eq!(
        (decoded.width() as usize, decoded.height() as usize),
        (WIDTH, HEIGHT)
    );
    assert_eq!(decoded.into_raw(), render(&page(41)).unwrap().rgb());
}

#[test]
fn the_meter_and_action_zone_styles_are_read_from_the_page_and_unknown_ones_fall_back() {
    use polaris_stream100::plugin::look_from_plugin;
    use polaris_stream100::theme::{ActionZone, MeterStyle};
    let read = |zone: &str, meter: &str| {
        let values = serde_json::json!({ "actionZoneStyle": zone, "meterStyle": meter });
        let look = look_from_plugin(values.as_object().unwrap());
        (look.action_zone, look.meter_style)
    };
    assert_eq!(
        read("boxed", "segments"),
        (ActionZone::Boxed, MeterStyle::Segments)
    );
    assert_eq!(read("bar", "off"), (ActionZone::Bar, MeterStyle::Off));
    assert_eq!(read("fancy", ""), (ActionZone::Plain, MeterStyle::Bar));
}

/// BUG-0276: which pixels firmware 1.42's action-zone renderer (`0x0800c5f0`)
/// paints for a style, from row 208 down to the rounded corners.
fn firmware_paints(style: u8, x: usize, y: usize) -> bool {
    let divider = [120, 240, 360].contains(&x);
    let mark = divider && (223..=256).contains(&y);
    let edge = x == 0 || x == WIDTH - 1;
    match style {
        1 | 4 => mark,
        0 | 3 => y == 208 || divider || edge,
        2 | 5 => y == 208 || mark || edge,
        _ => false,
    }
}

/// BUG-0276: the configuration picks the one style that keeps the host's
/// background and draws no line across the screen, and the preview carries
/// exactly the pixels that style paints.
#[test]
fn the_configuration_asks_for_the_style_that_draws_no_line_across() {
    let expected = [
        0x38, 0x00, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0x01, 0x56, 0x34, 0x12, 0xff,
    ];
    assert_eq!(display::screen_configuration((0x12, 0x34, 0x56)), expected);

    // The first transfer of a session: the sync packet, then one message
    // with screen on, brightness, this configuration and the palette.
    let screen = page(40);
    let mut painter = Painter::default();
    painter.show(&screen);
    let first = painter.next(Instant::now()).expect("the first transfer");
    assert_eq!(first.len(), PACKET_SIZE * 6);
    let at = PACKET_SIZE + 8 + 5 + 4;
    assert_eq!(
        first[at..at + 16],
        display::screen_configuration(page_separator(&screen))
    );
    assert_eq!(first[at + 11], 1);

    let mut painted: Vec<(usize, usize)> = (208..258)
        .flat_map(|y| (0..WIDTH).map(move |x| (x, y)))
        .filter(|&(x, y)| firmware_paints(first[at + 11], x, y))
        .collect();
    let mut carried: Vec<(usize, usize)> = separator_pixels().collect();
    painted.sort_unstable();
    carried.sort_unstable();
    assert_eq!(painted, carried);
}
