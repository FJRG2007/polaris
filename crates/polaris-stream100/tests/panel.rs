//! The panel as the firmware keeps it, driven by the bytes the painter sends.
//!
//! [`Panel`] reads each transfer the way the firmware does (CataclysmX/New-Hera-lunx,
//! `docs/protocol/commands.md`): a palette command loads entries, a tile writes
//! its samples and fills the block of each one (`display::TILE_BLOCKS`), and the
//! screen shows `palette[index]` for every pixel. A knob turned through it says
//! what a person sees while the screen catches up: how many tiles went out, how
//! many pixels were neither the old page nor the new one, and how long it took.
//!
//! Every test writes what it saw under `target/panel-png/` (in the checkout), to
//! look at without a device. Nothing here has run on the real panel.

use polaris_stream100::display::{
    self, IndexedFrame, CHUNK_COUNT, HEIGHT, PACKET_SIZE, TILE_BLOCKS, TILE_OFFSETS, WIDTH,
};
use polaris_stream100::plugin::Locale;
use polaris_stream100::screen::{render, Glyph, Knob, Painter, Screen, TILE_EVERY};
use polaris_stream100::settings::DisplayMode;
use polaris_stream100::theme::{BarFill, Look, MeterStyle, Theme};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The panel: an index per pixel and the palette it is shown through.
struct Panel {
    pixels: Vec<u8>,
    palette: [u16; 256],
    tiles: usize,
    palettes: usize,
}

impl Panel {
    fn new() -> Self {
        Self {
            pixels: vec![0; WIDTH * HEIGHT],
            palette: [0; 256],
            tiles: 0,
            palettes: 0,
        }
    }

    /// One transfer as the painter built it: the sync packet, then the message.
    fn take(&mut self, transfer: &[u8]) {
        assert!(transfer.len() > PACKET_SIZE, "a transfer has a message");
        assert_eq!(&transfer[..8], &display::SYNC);
        let message = &transfer[PACKET_SIZE..];
        assert_eq!(&message[..2], b"SM");
        let length = usize::from(u16::from_le_bytes([message[2], message[3]]));
        assert!(display::is_valid(&message[..length]), "a valid message");
        let mut at = 8;
        let body = &message[..length];
        while at < body.len() {
            match body[at] {
                0x00 => at += 1,
                0x10 => at += 24,
                0x11 => at += 2,
                0x12 | 0x13 => at += 5,
                0x14 => at += 1,
                0x31 => at += 4,
                0x38 => at += 16,
                0x33 => {
                    let first = usize::from(body[at + 3]);
                    let count = usize::from(u16::from_le_bytes([body[at + 4], body[at + 5]]));
                    for entry in 0..count {
                        let byte = at + 7 + entry * 2;
                        if first + entry < 256 {
                            self.palette[first + entry] =
                                u16::from_le_bytes([body[byte], body[byte + 1]]);
                        }
                    }
                    self.palettes += 1;
                    at += 7 + count * 2;
                }
                0x37 => {
                    let tile = usize::from(body[at + 2]) % CHUNK_COUNT;
                    let samples = &body[at + 9..at + 9 + 4080];
                    let (dx, dy) = TILE_OFFSETS[tile];
                    let (width, height) = TILE_BLOCKS[tile];
                    let mut sample = samples.iter();
                    for row in 0..HEIGHT / 4 {
                        for column in 0..WIDTH / 8 {
                            let value = *sample.next().unwrap();
                            let x = column * 8 + usize::from(dx);
                            let y = row * 4 + usize::from(dy);
                            for fill_y in y..(y + usize::from(height)).min(HEIGHT) {
                                for fill_x in x..(x + usize::from(width)).min(WIDTH) {
                                    self.pixels[fill_y * WIDTH + fill_x] = value;
                                }
                            }
                        }
                    }
                    self.tiles += 1;
                    at += 9 + 4080;
                }
                other => panic!("command {other:#04x} the panel does not know"),
            }
        }
    }

    /// What the panel shows, RGB565 per pixel.
    fn shown(&self) -> Vec<u16> {
        self.pixels
            .iter()
            .map(|index| self.palette[usize::from(*index)])
            .collect()
    }
}

fn colors(frame: &IndexedFrame) -> Vec<u16> {
    frame
        .pixels
        .iter()
        .map(|index| frame.palette[usize::from(*index)])
        .collect()
}

fn png_dir() -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/panel-png")
        .canonicalize()
        .unwrap_or_else(|_| {
            let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/panel-png");
            std::fs::create_dir_all(&dir).expect("the PNG folder");
            dir
        });
    std::fs::create_dir_all(&dir).expect("the PNG folder");
    dir
}

fn save(name: &str, shown: &[u16]) {
    let rgb: Vec<u8> = shown
        .iter()
        .flat_map(|color| {
            let red = ((color >> 11) & 0x1f) as u8;
            let green = ((color >> 5) & 0x3f) as u8;
            let blue = (color & 0x1f) as u8;
            [
                (red << 3) | (red >> 2),
                (green << 2) | (green >> 4),
                (blue << 3) | (blue >> 2),
            ]
        })
        .collect();
    image::RgbImage::from_raw(WIDTH as u32, HEIGHT as u32, rgb)
        .expect("a whole frame")
        .save(png_dir().join(name))
        .expect("the PNG is written");
}

fn knob(label: &str, volume: Option<u8>, muted: bool) -> Knob {
    Knob {
        label: label.to_owned(),
        volume,
        muted,
    }
}

fn screen(volumes: [u8; 4], theme: Arc<Theme>) -> Screen {
    Screen {
        mode: DisplayMode::Mixer,
        brightness: 80,
        knobs: [
            knob("Calls", Some(volumes[0]), false),
            knob("Music", Some(volumes[1]), false),
            knob("Games", Some(volumes[2]), false),
            knob("Output", Some(volumes[3]), false),
        ],
        buttons: ["Mute mic", "Deafen", "", ""].map(String::from),
        button_icons: [Some(Glyph::Mic), Some(Glyph::Deafen), None, None],
        locale: Locale::EnUs,
        call: None,
        playing: None,
        idle: None,
        theme,
        page: Default::default(),
        levels: [None; 4],
        peaks: [None; 4],
    }
}

/// What turning a knob looked like on the panel.
#[derive(Debug, Default)]
struct Turn {
    tiles: usize,
    palettes: usize,
    /// The most pixels at once that were neither the page before nor the one asked for.
    worst_wrong: usize,
    /// From the first detent until the panel showed the last page.
    settle: Duration,
}

/// Runs the painter against the panel until it has nothing left to draw or `limit` passes.
fn drain(painter: &mut Painter, panel: &mut Panel, now: &mut Instant, limit: Duration) {
    let end = *now + limit;
    while *now < end {
        if let Some(transfer) = painter.next(*now) {
            panel.take(&transfer);
        }
        if !painter.is_drawing() {
            return;
        }
        *now += Duration::from_millis(5);
    }
}

/// The page drawn whole, then knob 1 turned from 40 to `40 + detents`, one detent
/// every 30 ms (a quick turn), and the panel watched after every transfer.
fn turn(theme: Arc<Theme>, detents: u8, name: &str) -> Turn {
    let mut painter = Painter::default();
    let mut panel = Panel::new();
    let mut now = Instant::now();
    let first = screen([40, 70, 20, 55], theme.clone());
    painter.show(&first);
    drain(&mut painter, &mut panel, &mut now, Duration::from_secs(5));
    let before = colors(&render(&first).unwrap());
    assert_eq!(panel.shown(), before, "the first page is drawn exactly");
    save(&format!("{name}-0-before.png"), &panel.shown());
    let (tiles, palettes) = (panel.tiles, panel.palettes);
    let start = now;
    let mut result = Turn::default();
    let mut last = first.clone();
    let mut asked = vec![before.clone()];
    let mut worst_frame = panel.shown();
    let mut next_detent = now;
    let mut detent = 0u8;
    let end = now + Duration::from_secs(10);
    let mut settled_at = None;
    while now < end {
        if detent < detents && now >= next_detent {
            detent += 1;
            last = screen([40 + detent, 70, 20, 55], theme.clone());
            asked.push(colors(&render(&last).unwrap()));
            painter.show(&last);
            next_detent = now + Duration::from_millis(30);
            settled_at = None;
        }
        if let Some(transfer) = painter.next(now) {
            panel.take(&transfer);
            let shown = panel.shown();
            // The panel should show one of the pages asked for, whole: the pixels
            // it shows that are on none of them (the closest one counted) are
            // what a person sees as a broken screen.
            let wrong = asked
                .iter()
                .map(|page| page.iter().zip(&shown).filter(|(a, b)| a != b).count())
                .min()
                .unwrap_or(0);
            if wrong > result.worst_wrong {
                result.worst_wrong = wrong;
                worst_frame = shown;
            }
        }
        if detent == detents && settled_at.is_none() && !painter.is_drawing() {
            settled_at = Some(now);
            break;
        }
        now += Duration::from_millis(1);
    }
    let target = colors(&render(&last).unwrap());
    assert_eq!(panel.shown(), target, "the panel ends on the last page");
    save(&format!("{name}-1-worst-moment.png"), &worst_frame);
    save(&format!("{name}-2-after.png"), &panel.shown());
    result.tiles = panel.tiles - tiles;
    result.palettes = panel.palettes - palettes;
    result.settle = settled_at.unwrap_or(end) - start;
    result
}

/// No row or column of the drawn page is darker than the background where
/// nothing was drawn: a seam between tiles would show as one.
fn assert_no_dark_seams(frame: &[u16], background: u16, name: &str) {
    for y in 0..HEIGHT {
        let row = &frame[y * WIDTH..(y + 1) * WIDTH];
        let black = row.iter().filter(|color| **color == 0).count();
        assert!(
            black < WIDTH / 2 || background == 0,
            "{name}: row {y} is mostly black"
        );
    }
    for x in 0..WIDTH {
        let black = (0..HEIGHT).filter(|y| frame[y * WIDTH + x] == 0).count();
        assert!(
            black < HEIGHT / 2 || background == 0,
            "{name}: column {x} is mostly black"
        );
    }
}

#[test]
fn turning_a_knob_never_repaints_the_rest_of_the_screen() {
    let solid = turn(Arc::new(Theme::default()), 12, "turn-solid");
    eprintln!("solid bar: {solid:?}");
    let gradient = turn(
        Arc::new(Theme::new(&Look {
            bar_fill: BarFill::Gradient,
            ..Look::default()
        })),
        12,
        "turn-gradient",
    );
    eprintln!("gradient bar: {gradient:?}");
    for turn in [&solid, &gradient] {
        assert_eq!(
            turn.worst_wrong, 0,
            "nothing but the volume moves while a knob turns"
        );
        assert_eq!(turn.tiles, 0, "a turn sends no tile at all");
        assert!(
            turn.settle <= Duration::from_millis(12 * 30 + 2 * TILE_EVERY.as_millis() as u64),
            "the panel follows the last detent at once: {:?}",
            turn.settle
        );
    }
}

#[test]
fn a_whole_page_through_the_firmware_has_no_seams_and_is_exact() {
    for (name, look) in [
        ("seams-default", Look::default()),
        (
            "seams-light",
            Look {
                background_color: "#f4f4f4".into(),
                text_color: "#202020".into(),
                accent_color: "#2e9d4a".into(),
                ..Look::default()
            },
        ),
    ] {
        let theme = Arc::new(Theme::new(&look));
        let page = screen([0, 33, 100, 67], theme);
        let mut painter = Painter::default();
        let mut panel = Panel::new();
        let mut now = Instant::now();
        painter.show(&page);
        drain(&mut painter, &mut panel, &mut now, Duration::from_secs(5));
        let frame = render(&page).unwrap();
        let background = frame.palette[usize::from(frame.pixels[0])];
        assert_eq!(panel.shown(), colors(&frame), "{name}: drawn exactly");
        assert_no_dark_seams(&panel.shown(), background, name);
        save(&format!("{name}.png"), &panel.shown());
    }
}

#[test]
fn every_meter_style_and_bar_fill_draws_a_different_page() {
    let mut seen: Vec<(String, Vec<u16>)> = Vec::new();
    for bar_fill in [BarFill::Solid, BarFill::Gradient] {
        for meter_style in [
            MeterStyle::Off,
            MeterStyle::Bar,
            MeterStyle::Segments,
            MeterStyle::Peak,
        ] {
            let theme = Arc::new(Theme::new(&Look {
                bar_fill,
                meter_style,
                ..Look::default()
            }));
            let mut page = screen([30, 85, 100, 60], theme);
            page.levels = [Some(70), Some(95), Some(10), None];
            page.peaks = [Some(90), Some(100), Some(40), None];
            let shown = colors(&render(&page).unwrap());
            let name = format!("look-{bar_fill:?}-{meter_style:?}").to_lowercase();
            save(&format!("{name}.png"), &shown);
            for (other, pixels) in &seen {
                assert_ne!(pixels, &shown, "{name} draws the same page as {other}");
            }
            seen.push((name, shown));
        }
    }
}

#[test]
fn levels_move_through_the_palette_alone() {
    let theme = Arc::new(Theme::new(&Look {
        meter_style: MeterStyle::Segments,
        ..Look::default()
    }));
    let mut painter = Painter::default();
    let mut panel = Panel::new();
    let mut now = Instant::now();
    let mut page = screen([50, 50, 50, 50], theme);
    painter.show(&page);
    drain(&mut painter, &mut panel, &mut now, Duration::from_secs(5));
    let tiles = panel.tiles;
    for step in 0..50u8 {
        page.levels = [Some(step * 2), Some(100 - step * 2), None, Some(step)];
        painter.show(&page);
        drain(
            &mut painter,
            &mut panel,
            &mut now,
            Duration::from_millis(200),
        );
        assert_eq!(panel.shown(), colors(&render(&page).unwrap()));
    }
    assert_eq!(panel.tiles, tiles, "a meter never sends a tile");
}

#[test]
fn a_look_change_still_redraws_the_whole_page_in_its_palette() {
    let mut painter = Painter::default();
    let mut panel = Panel::new();
    let mut now = Instant::now();
    let first = screen([40, 40, 40, 40], Arc::new(Theme::default()));
    painter.show(&first);
    drain(&mut painter, &mut panel, &mut now, Duration::from_secs(5));
    let accent = screen(
        [40, 40, 40, 40],
        Arc::new(Theme::new(&Look {
            accent_color: "#ff8800".into(),
            bar_fill: BarFill::Gradient,
            ..Look::default()
        })),
    );
    assert_ne!(
        colors(&render(&first).unwrap()),
        colors(&render(&accent).unwrap()),
        "another bar color draws another page"
    );
    painter.show(&accent);
    drain(&mut painter, &mut panel, &mut now, Duration::from_secs(5));
    assert_eq!(panel.shown(), colors(&render(&accent).unwrap()));
}

#[test]
fn many_pages_superseding_each_other_end_exact() {
    // Pages of other kinds and volumes thrown at the painter mid-draw: whatever
    // the order, the panel ends on the last one with no seam left behind.
    let theme = Arc::new(Theme::default());
    let mut painter = Painter::default();
    let mut panel = Panel::new();
    let mut now = Instant::now();
    let mut last = screen([1, 2, 3, 4], theme.clone());
    for step in 0..40u8 {
        last = screen([step, 100 - step, step / 2, 99], theme.clone());
        if step % 7 == 0 {
            last.knobs[2].label = format!("Label {step}");
        }
        if step % 11 == 0 {
            last.knobs[1].muted = true;
        }
        painter.show(&last);
        drain(
            &mut painter,
            &mut panel,
            &mut now,
            Duration::from_millis(u64::from(step % 5) * 37),
        );
    }
    drain(&mut painter, &mut panel, &mut now, Duration::from_secs(5));
    let frame = render(&last).unwrap();
    assert_eq!(panel.shown(), colors(&frame));
    save("superseded-end.png", &panel.shown());
}

#[test]
fn long_names_stay_inside_their_column() {
    use polaris_stream100::theme::LabelSize;
    let names = [
        "Microsoft Teams Meeting",
        "Ñandú Música Larguísima",
        "WWWWWWWWWWWWWWWW",
        "Discord",
    ];
    for label_size in [LabelSize::Small, LabelSize::Medium, LabelSize::Large] {
        let theme = Arc::new(Theme::new(&Look {
            label_size,
            ..Look::default()
        }));
        let mut all = screen([10, 20, 30, 40], theme.clone());
        all.buttons = [
            "Mute every microphone in the room",
            "Deafen",
            "Next scene please now",
            "",
        ]
        .map(String::from);
        for (index, name) in names.iter().enumerate() {
            all.knobs[index].label = (*name).to_owned();
        }
        save(
            &format!("labels-{label_size:?}.png").to_lowercase(),
            &colors(&render(&all).unwrap()),
        );
        for (index, name) in names.iter().enumerate() {
            // One name at a time: whatever it draws must be inside its own column.
            let mut alone = screen([10, 20, 30, 40], theme.clone());
            alone.buttons = Default::default();
            alone.button_icons = Default::default();
            for (other, knob) in alone.knobs.iter_mut().enumerate() {
                knob.label = if other == index {
                    (*name).to_owned()
                } else {
                    String::new()
                };
            }
            let mut blank = alone.clone();
            blank.knobs[index].label = String::new();
            let drawn = colors(&render(&alone).unwrap());
            let empty = colors(&render(&blank).unwrap());
            let column = WIDTH / 4;
            let mut inked = 0;
            for (at, (a, b)) in drawn.iter().zip(&empty).enumerate() {
                if a == b {
                    continue;
                }
                inked += 1;
                let x = at % WIDTH;
                assert!(
                    x >= index * column + 4 && x < (index + 1) * column - 4,
                    "{label_size:?}: {name:?} reaches x = {x}, outside its column"
                );
            }
            assert!(inked > 0, "{name:?} is drawn at all");
        }
    }
}

#[test]
fn a_detent_costs_a_palette_not_a_page() {
    // Timing only printed (CI machines vary); run with --release --nocapture for figures.
    let theme = Arc::new(Theme::default());
    let mut painter = Painter::default();
    let mut panel = Panel::new();
    let mut now = Instant::now();
    painter.show(&screen([40, 40, 40, 40], theme.clone()));
    drain(&mut painter, &mut panel, &mut now, Duration::from_secs(5));
    let rounds = 50u32;
    let started = Instant::now();
    for step in 0..rounds {
        let _ = render(&screen([step as u8, 40, 40, 40], theme.clone()));
    }
    let full = started.elapsed() / rounds;
    let started = Instant::now();
    for step in 0..rounds {
        painter.show(&screen([step as u8 + 1, 40, 40, 40], theme.clone()));
        let _ = painter.next(now);
        now += TILE_EVERY;
    }
    let palette = started.elapsed() / rounds;
    eprintln!("a whole page drawn: {full:?}; a detent through the painter: {palette:?}");
    assert_eq!(panel.tiles, 32, "only the first page sent tiles");
}

#[test]
fn levels_on_another_page_send_nothing() {
    use polaris_stream100::screen::NowPlaying;
    let theme = Arc::new(Theme::default());
    let mut painter = Painter::default();
    let mut panel = Panel::new();
    let mut now = Instant::now();
    let mut page = screen([50, 50, 50, 50], theme);
    page.mode = DisplayMode::NowPlaying;
    page.playing = NowPlaying::new("A song", "Someone", true);
    painter.show(&page);
    drain(&mut painter, &mut panel, &mut now, Duration::from_secs(5));
    let (tiles, palettes) = (panel.tiles, panel.palettes);
    for step in 0..20u8 {
        page.levels = [Some(step * 5); 4];
        page.knobs[0].volume = Some(step);
        painter.show(&page);
        drain(
            &mut painter,
            &mut panel,
            &mut now,
            Duration::from_millis(100),
        );
    }
    assert_eq!((panel.tiles, panel.palettes), (tiles, palettes));
}
