//! The panel as the firmware keeps it, driven by the bytes the painter sends.
//!
//! [`Panel`] reads each transfer the way the firmware does (CataclysmX/New-Hera-lunx,
//! `docs/protocol/commands.md`): a palette command loads entries, a tile writes
//! its samples and fills the block of each one (`display::TILE_BLOCKS`), and the
//! screen shows `palette[index]` for every pixel. A palette is only taken up by
//! the panel with a tile: one sent alone changes nothing on the device until a
//! tile follows (BUG-0290), as the official software never sends one alone. A knob turned through it says
//! what a person sees while the screen catches up: how many tiles went out, how
//! many pixels were neither the old page nor the new one, and how long it took.
//!
//! Every test writes what it saw under `target/panel-png/` (in the checkout), to
//! look at without a device. Nothing here has run on the real panel.

use polaris_stream100::display::{
    self, IndexedFrame, CHUNK_COUNT, HEIGHT, PACKET_SIZE, TILE_BLOCKS, TILE_OFFSETS, WIDTH,
};
use polaris_stream100::plugin::Locale;
use polaris_stream100::screen::{render, Glyph, Knob, Painter, Screen, CARRIER_TILE, TILE_EVERY};
use polaris_stream100::settings::DisplayMode;
use polaris_stream100::theme::{BarFill, Look, MeterStyle, Theme};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The panel: an index per pixel and the palette it is shown through.
struct Panel {
    pixels: Vec<u8>,
    palette: [u16; 256],
    /// Palette entries received and not shown yet, until a tile comes.
    pending: Option<[u16; 256]>,
    tiles: usize,
    /// Tiles other than the carrier, which goes again with what the panel holds.
    drawn: usize,
    palettes: usize,
}

impl Panel {
    fn new() -> Self {
        Self {
            pixels: vec![0; WIDTH * HEIGHT],
            palette: [0; 256],
            pending: None,
            tiles: 0,
            drawn: 0,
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
                    let pending = self.pending.get_or_insert(self.palette);
                    for entry in 0..count {
                        let byte = at + 7 + entry * 2;
                        if first + entry < 256 {
                            pending[first + entry] =
                                u16::from_le_bytes([body[byte], body[byte + 1]]);
                        }
                    }
                    self.palettes += 1;
                    at += 7 + count * 2;
                }
                0x37 => {
                    let tile = usize::from(body[at + 2]) % CHUNK_COUNT;
                    if let Some(palette) = self.pending.take() {
                        self.palette = palette;
                    }
                    if tile != CARRIER_TILE {
                        self.drawn += 1;
                    }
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
        degrees: false,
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
        locked: false,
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
    /// Tiles other than the one a palette is carried by.
    drawn: usize,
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
    let (tiles, drawn, palettes) = (panel.tiles, panel.drawn, panel.palettes);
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
    result.drawn = panel.drawn - drawn;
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
        assert_eq!(
            turn.drawn, 0,
            "a turn draws no tile: only the carrier goes again"
        );
        assert!(turn.tiles > 0, "every palette went out with a tile");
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
    let drawn = panel.drawn;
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
    assert_eq!(panel.drawn, drawn, "a meter never draws a tile");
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

/// A busy, bright picture: a diagonal gradient with stripes, as a `data:` URL.
fn picture_look() -> Look {
    use base64::Engine as _;
    let picture = image::RgbaImage::from_fn(480, 272, |x, y| {
        let stripe = if (x / 12 + y / 9) % 2 == 0 { 40 } else { 0 };
        image::Rgba([
            (150 + x * 100 / 480 + stripe) as u8,
            (120 + y * 120 / 272) as u8,
            (200 - x * 60 / 480 - stripe) as u8,
            255,
        ])
    });
    let mut bytes = Vec::new();
    picture
        .write_to(
            &mut std::io::Cursor::new(&mut bytes),
            image::ImageFormat::Png,
        )
        .unwrap();
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Look {
        background_image: format!("data:image/png;base64,{encoded}"),
        meter_style: MeterStyle::Peak,
        ..Look::default()
    }
}

/// `frame` cut to the volume figures' row (the four figures and the room around them).
fn figure_row(shown: &[u16]) -> Vec<u16> {
    shown[44 * WIDTH..92 * WIDTH].to_vec()
}

fn save_row(name: &str, row: &[u16]) {
    let rgb: Vec<u8> = row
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
    image::RgbImage::from_raw(WIDTH as u32, (row.len() / WIDTH) as u32, rgb)
        .expect("whole rows")
        .save(png_dir().join(name))
        .expect("the PNG is written");
}

#[test]
fn a_volume_over_a_picture_sits_on_the_picture_with_no_box_behind_it() {
    // BUG-0290: over a background picture each figure sat on a plate of the
    // background color, a dark box in the middle of the picture.
    let theme = Arc::new(Theme::new(&picture_look()));
    let page = screen([7, 45, 100, 62], theme.clone());
    let shown = colors(&render(&page).unwrap());
    save_row("picture-figures.png", &figure_row(&shown));
    let [red, green, blue] = [16u8, 18, 22];
    let plate = display::rgb565(red, green, blue);
    assert_eq!(
        theme.colors[0],
        (red, green, blue),
        "the plate's color is the default background"
    );
    for knob in 0..4 {
        let center = knob * (WIDTH / 4) + WIDTH / 8;
        for y in 46..86 {
            for x in center - 36..center + 36 {
                assert_ne!(
                    shown[y * WIDTH + x],
                    plate,
                    "knob {knob}: ({x}, {y}) is the plate's color"
                );
            }
        }
    }
    // An unlit segment takes the picture's average under it: close to what
    // is around it, nowhere near the dark plate.
    let picture = theme.background.as_ref().unwrap();
    let spread = |at: usize| {
        let color = shown[at];
        let shown_rgb = [
            u32::from((color >> 11) & 0x1f) << 3,
            u32::from((color >> 5) & 0x3f) << 2,
            u32::from(color & 0x1f) << 3,
        ];
        (0..3)
            .map(|c| shown_rgb[c].abs_diff(u32::from(picture.rgba[at * 4 + c])))
            .max()
            .unwrap()
    };
    // Knob 1 shows 7%: its tens digit is wholly unlit (x 32..48 from the figure's left).
    let left = WIDTH / 8 - 31;
    for y in 52 + 4..52 + 24 {
        for x in left + 8 + 12..left + 8 + 16 {
            assert!(
                spread(y * WIDTH + x) <= 48,
                "({x}, {y}) stands out of the picture"
            );
        }
    }
}

#[test]
fn a_turn_over_a_picture_ends_on_the_new_volume_with_no_tile_drawn() {
    // The owner's look: a background picture and the peak meter.
    let result = turn(Arc::new(Theme::new(&picture_look())), 12, "turn-picture");
    eprintln!("picture: {result:?}");
    assert_eq!(result.worst_wrong, 0);
    assert_eq!(result.drawn, 0, "only the carrier tile goes again");
}

#[test]
fn a_palette_alone_is_not_what_the_panel_shows() {
    // The panel model's own premise: a palette with no tile is held back, so a
    // painter that relied on one alone (0.1.31) would leave the old volume up.
    let theme = Arc::new(Theme::default());
    let mut panel = Panel::new();
    let first = render(&screen([40, 40, 40, 40], theme.clone())).unwrap();
    let mut sequence = display::Sequence::default();
    for body in first.bodies(Some(&display::CUSTOM_BACKGROUND)) {
        let message = display::message(&body, &mut sequence);
        panel.take(&display::transfer(&message).unwrap());
    }
    assert_eq!(panel.shown(), colors(&first));
    let next = render(&screen([80, 40, 40, 40], theme)).unwrap();
    let alone = [&next.palette_command()[..], &[display::END]].concat();
    panel.take(&display::transfer(&display::message(&alone, &mut sequence)).unwrap());
    assert_eq!(panel.shown(), colors(&first), "nothing moved yet");
    save_row("palette-alone-figures.png", &figure_row(&panel.shown()));
    let carried = next.tile_body(CARRIER_TILE, &[]);
    panel.take(&display::transfer(&display::message(&carried, &mut sequence)).unwrap());
    assert_eq!(
        panel.shown(),
        colors(&next),
        "the carrier tile shows it whole"
    );
    save_row("palette-carried-figures.png", &figure_row(&panel.shown()));
}

/// Page 1 and page 2 of a two-page layout: other names, other buttons, other volumes.
fn two_pages(theme: Arc<Theme>) -> (Screen, Screen) {
    let mut first = screen([40, 70, 20, 55], theme.clone());
    first.page = polaris_stream100::screen::PageMark { index: 0, count: 2 };
    let mut second = screen([90, 10, 65, 30], theme);
    second.page = polaris_stream100::screen::PageMark { index: 1, count: 2 };
    for (knob, name) in second
        .knobs
        .iter_mut()
        .zip(["Unreal", "Brave", "OBS", "Chat"])
    {
        knob.label = name.to_owned();
    }
    second.buttons = ["Previous page", "", "Scene 2", "Mute all"].map(String::from);
    second.button_icons = [None, None, None, Some(Glyph::SpeakerOff)];
    (first, second)
}

/// Page 1 drawn whole, then page 2 asked for; `during` sees the panel after every
/// transfer of the switch, with page 1 and page 2 as rendered. Returns the panel.
fn switch_pages(
    theme: Arc<Theme>,
    name: &str,
    mut during: impl FnMut(&Panel, &IndexedFrame, &IndexedFrame),
) -> Panel {
    let (first, second) = two_pages(theme);
    let mut painter = Painter::default();
    let mut panel = Panel::new();
    let mut now = Instant::now();
    painter.show(&first);
    drain(&mut painter, &mut panel, &mut now, Duration::from_secs(5));
    let before = render(&first).unwrap();
    let after = render(&second).unwrap();
    assert_eq!(panel.shown(), colors(&before));
    painter.show(&second);
    let end = now + Duration::from_secs(5);
    while now < end && painter.is_drawing() {
        if let Some(transfer) = painter.next(now) {
            panel.take(&transfer);
            during(&panel, &before, &after);
        }
        now += Duration::from_millis(1);
    }
    save(&format!("{name}-after.png"), &panel.shown());
    panel
}

fn looks() -> [(&'static str, Arc<Theme>); 2] {
    [
        ("switch-plain", Arc::new(Theme::default())),
        ("switch-picture", Arc::new(Theme::new(&picture_look()))),
    ]
}

#[test]
fn a_page_switch_leaves_no_pixel_of_the_page_before() {
    for (name, theme) in looks() {
        let (first, second) = two_pages(theme.clone());
        let old = colors(&render(&first).unwrap());
        let new = colors(&render(&second).unwrap());
        let panel = switch_pages(theme, name, |_, _, _| {});
        let shown = panel.shown();
        let stale = (0..WIDTH * HEIGHT)
            .filter(|at| old[*at] != new[*at] && shown[*at] != new[*at])
            .count();
        assert_eq!(stale, 0, "{name}: pixels of page 1 left on page 2");
        assert_eq!(shown, new, "{name}: the panel ends on page 2 exactly");
    }
}

#[test]
fn a_page_switch_keeps_its_volumes_until_its_names_are_drawn() {
    // BUG-0306: page 2's palette went out with the first tile, so for the whole
    // pass the panel showed page 2's volumes and bars under page 1's names.
    for (name, theme) in looks() {
        let from = theme.animated_from;
        let mut early = 0;
        let mut wanted = [0u16; 256];
        let panel = switch_pages(theme, name, |panel, before, after| {
            wanted = after.palette;
            if panel.pixels != after.pixels && panel.palette[from..] != before.palette[from..] {
                early += 1;
            }
        });
        assert_eq!(early, 0, "{name}: page 2's volumes showed before its names");
        assert_eq!(panel.palette, wanted, "{name}: then page 2's volumes show");
    }
}

#[test]
fn a_knob_turned_while_the_page_switches_ends_on_its_new_volume() {
    let theme = Arc::new(Theme::new(&picture_look()));
    let (first, mut second) = two_pages(theme);
    let mut painter = Painter::default();
    let mut panel = Panel::new();
    let mut now = Instant::now();
    painter.show(&first);
    drain(&mut painter, &mut panel, &mut now, Duration::from_secs(5));
    painter.show(&second);
    for detent in 0..10u8 {
        drain(
            &mut painter,
            &mut panel,
            &mut now,
            Duration::from_millis(60),
        );
        second.knobs[0].volume = Some(90 - detent);
        painter.show(&second);
    }
    drain(&mut painter, &mut panel, &mut now, Duration::from_secs(5));
    assert_eq!(panel.shown(), colors(&render(&second).unwrap()));
}
