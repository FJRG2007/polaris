//! What the controller's screen shows, drawn into frames, and the order those
//! frames go out in.
//!
//! - [`Screen`]: the page the settings ask for (each knob's name, volume and
//!   mute; the Polaris call; what is playing; the brightness), built by the
//!   engine from the audio state, in the desktop app's language.
//! - [`render`]: that page as a 480x272 indexed image, with a fixed palette
//!   so a redraw never has to resend it.
//! - [`Painter`]: everything one session sends on the display interface -
//!   the keep-alive and the heartbeat between, the acknowledgement the controller asks for, and the
//!   tiles of each new page that differ from what the panel shows - as ready
//!   transfers, paced the way the official software paces them. It is the same on every transport; a transport
//!   only writes what it is handed.
//! - [`post`] / [`latest`]: the engine and the USB session live on different
//!   threads of the plugin process; the newest page is handed over here.
//!
//! The command bytes and the tile layout are in [`crate::display`].

use crate::display::{
    self, IndexedFrame, Sequence, ACK, CHUNK_COUNT, CUSTOM_BACKGROUND, END, HEIGHT, HOST_KEEPALIVE,
    PALETTE_COLORS, SCREEN_OFF, SCREEN_ON, WIDTH,
};
use crate::plugin::Locale;
use crate::session::KEEPALIVE_EVERY;
use crate::settings::DisplayMode;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// One knob as the screen shows it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Knob {
    pub label: String,
    /// 0-100, or `None` when nothing it follows is playing.
    pub volume: Option<u8>,
    pub muted: bool,
}

/// Somebody in the call, as the desktop app's call state names them.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Person {
    pub name: String,
    pub speaking: bool,
    pub muted: bool,
    pub deafened: bool,
}

/// The Polaris call this computer is in: the shape the desktop app answers
/// `polaris.state` with (`call`, `clients/desktop/src/shared/voice-widget.ts`).
/// Whether the camera is on is not part of it, so the page does not claim it.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Call {
    pub participants: Vec<Person>,
    pub self_muted: bool,
    pub self_deafened: bool,
}

/// More people than this are counted, not kept.
const MAX_PEOPLE: usize = 64;
/// Longest name or title kept, in characters.
const MAX_TEXT: usize = 120;

/// `text` with control characters dropped, trimmed and cut to [`MAX_TEXT`].
fn clean(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_TEXT)
        .collect()
}

impl Call {
    /// The same call with every name cleaned and at most [`MAX_PEOPLE`] kept.
    pub fn bounded(mut self) -> Self {
        self.participants.truncate(MAX_PEOPLE);
        for person in &mut self.participants {
            person.name = clean(&person.name);
        }
        self
    }
}

/// What the system's media session says is playing.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    /// Playing, rather than paused.
    pub playing: bool,
}

impl NowPlaying {
    /// A media session's texts, cleaned; `None` when it names nothing.
    pub fn new(title: &str, artist: &str, playing: bool) -> Option<Self> {
        let (title, artist) = (clean(title), clean(artist));
        (!title.is_empty() || !artist.is_empty()).then_some(Self {
            title,
            artist,
            playing,
        })
    }
}

/// One line of the idle page: a name, its value as the plugin wrote it, and
/// how full it is (0-100) for a bar, when it has one.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IdleRow {
    pub label: String,
    pub value: String,
    pub percent: Option<u8>,
}

/// What the screen shows while nobody touches the controller: the clock and
/// a few of this computer's figures (CPU, memory, disk, network), each one
/// formatted by the plugin in the reader's language.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Idle {
    pub clock: String,
    pub rows: Vec<IdleRow>,
}

/// Rows the idle page has room for.
pub const IDLE_ROWS: usize = 4;

impl Idle {
    /// The same page with every text cleaned and at most [`IDLE_ROWS`] rows.
    pub fn bounded(mut self) -> Self {
        self.clock = clean(&self.clock);
        self.rows.truncate(IDLE_ROWS);
        for row in &mut self.rows {
            row.label = clean(&row.label);
            row.value = clean(&row.value);
            row.percent = row.percent.map(|percent| percent.min(100));
        }
        self
    }
}

/// The page the screen should show.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Screen {
    pub mode: DisplayMode,
    pub brightness: u8,
    pub knobs: [Knob; 4],
    /// What each lit button runs, by name, for the action zone under the
    /// knobs (Stream Control's); empty for a button with nothing or with an
    /// action nobody has named. All empty: no action zone.
    pub buttons: [String; 4],
    /// The icon beside each button's name, for the actions that have one.
    pub button_icons: [Option<Glyph>; 4],
    /// The language its words are drawn in.
    pub locale: Locale,
    /// The call `Call` mode shows; with none it shows the knobs.
    pub call: Option<Call>,
    /// What `NowPlaying` mode shows; with nothing it shows the knobs.
    pub playing: Option<NowPlaying>,
    /// The idle page, shown instead of `mode`'s while it is set.
    pub idle: Option<Idle>,
    /// How it looks: colours, label size and pictures.
    pub theme: std::sync::Arc<Theme>,
    /// Which page the buttons and presses are on, marked on the knobs page
    /// once there is more than one.
    pub page: PageMark,
}

/// The page shown (`index`, from 0) out of `count`; a count under 2 marks nothing.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PageMark {
    pub index: u8,
    pub count: u8,
}

impl Screen {
    fn is_off(&self) -> bool {
        self.mode == DisplayMode::Off
    }
}

static LATEST: Mutex<Option<Screen>> = Mutex::new(None);
/// Counts the pages posted that differ from the one before.
static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Hands the newest page to whichever session draws it.
pub fn post(screen: Screen) {
    if let Ok(mut latest) = LATEST.lock() {
        if latest.as_ref() != Some(&screen) {
            GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        *latest = Some(screen);
    }
}

/// Changes each time a different page is posted: a follower redraws only then.
pub fn generation() -> u64 {
    GENERATION.load(std::sync::atomic::Ordering::Relaxed)
}

/// The newest page exactly as the panel shows it, as a `data:image/png`
/// URL: drawn by [`render`] and put through the panel's palette, so the
/// plugin's page shows what the device shows. `None` before the first page
/// and while the screen is off.
pub fn latest_png() -> Option<String> {
    use base64::Engine as _;
    let frame = render(&latest()?)?;
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(frame.png()?)
    ))
}

/// A small icon drawn beside an action's name in the action zone, stroked
/// from lines and arcs on a 24-unit grid (the shape of the page's own
/// icons), so it stays sharp at any size the screen asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Glyph {
    Mic,
    Deafen,
    Camera,
    Share,
    Hangup,
    /// A speaker with a cross: mute all, mute some, hold to mute.
    SpeakerOff,
    /// Headphones: solo.
    Solo,
    /// A slider: a preset volume.
    Slider,
    /// Two sheets: the other page.
    Pages,
    Play,
    Next,
    Previous,
    /// A filled dot: recording.
    Record,
    /// A dot with waves: going live.
    Live,
    /// A frame: a scene.
    Scene,
    /// A bolt: one of the app's custom actions.
    Custom,
    /// An arrow out of a box: a launcher entry.
    Launch,
}

/// One stroke of a [`Glyph`], in grid units.
enum Stroke {
    /// From, to, width.
    Line(f32, f32, f32, f32, f32),
    /// Centre, radius, from and to angle (radians, clockwise from +x as the
    /// screen's y grows down), width.
    Arc(f32, f32, f32, f32, f32, f32),
}

impl Glyph {
    fn strokes(self) -> Vec<Stroke> {
        use std::f32::consts::PI;
        use Stroke::{Arc, Line};
        match self {
            Glyph::Mic => vec![
                Line(12.0, 5.5, 12.0, 11.0, 6.0),
                Arc(12.0, 11.0, 6.5, 0.0, PI, 2.0),
                Line(12.0, 17.5, 12.0, 21.0, 2.0),
                Line(8.5, 21.0, 15.5, 21.0, 2.0),
            ],
            Glyph::Deafen => vec![
                Arc(12.0, 13.0, 8.0, PI, 2.0 * PI, 2.0),
                Line(5.0, 14.5, 5.0, 19.0, 4.0),
                Line(19.0, 14.5, 19.0, 19.0, 4.0),
            ],
            Glyph::Camera => vec![
                Line(3.0, 7.0, 15.0, 7.0, 2.0),
                Line(15.0, 7.0, 15.0, 17.0, 2.0),
                Line(15.0, 17.0, 3.0, 17.0, 2.0),
                Line(3.0, 17.0, 3.0, 7.0, 2.0),
                Line(15.0, 11.0, 21.0, 8.0, 2.0),
                Line(21.0, 8.0, 21.0, 16.0, 2.0),
                Line(21.0, 16.0, 15.0, 13.0, 2.0),
            ],
            Glyph::Share => vec![
                Line(3.0, 4.0, 21.0, 4.0, 2.0),
                Line(21.0, 4.0, 21.0, 16.0, 2.0),
                Line(21.0, 16.0, 3.0, 16.0, 2.0),
                Line(3.0, 16.0, 3.0, 4.0, 2.0),
                Line(12.0, 16.0, 12.0, 20.0, 2.0),
                Line(8.0, 20.0, 16.0, 20.0, 2.0),
                Line(12.0, 13.0, 12.0, 7.5, 2.0),
                Line(9.0, 10.0, 12.0, 7.0, 2.0),
                Line(15.0, 10.0, 12.0, 7.0, 2.0),
            ],
            Glyph::Hangup => vec![
                Arc(12.0, 17.0, 9.0, 1.15 * PI, 1.85 * PI, 3.0),
                Line(4.0, 13.5, 5.5, 17.0, 4.0),
                Line(20.0, 13.5, 18.5, 17.0, 4.0),
            ],
            Glyph::SpeakerOff => vec![
                Line(3.0, 9.0, 7.0, 9.0, 2.0),
                Line(3.0, 9.0, 3.0, 15.0, 2.0),
                Line(3.0, 15.0, 7.0, 15.0, 2.0),
                Line(7.0, 9.0, 12.0, 4.0, 2.0),
                Line(12.0, 4.0, 12.0, 20.0, 2.0),
                Line(7.0, 15.0, 12.0, 20.0, 2.0),
                Line(15.0, 9.0, 21.0, 15.0, 2.0),
                Line(21.0, 9.0, 15.0, 15.0, 2.0),
            ],
            Glyph::Solo => vec![
                Arc(12.0, 13.0, 8.0, PI, 2.0 * PI, 2.0),
                Line(4.0, 13.0, 4.0, 19.0, 2.0),
                Line(20.0, 13.0, 20.0, 19.0, 2.0),
                Line(5.5, 15.0, 5.5, 19.5, 3.0),
                Line(18.5, 15.0, 18.5, 19.5, 3.0),
            ],
            Glyph::Slider => vec![
                Line(4.0, 12.0, 20.0, 12.0, 2.0),
                Line(14.0, 7.0, 14.0, 17.0, 4.0),
            ],
            Glyph::Pages => vec![
                Line(7.0, 3.0, 19.0, 3.0, 2.0),
                Line(19.0, 3.0, 19.0, 17.0, 2.0),
                Line(4.0, 7.0, 15.0, 7.0, 2.0),
                Line(15.0, 7.0, 15.0, 21.0, 2.0),
                Line(15.0, 21.0, 4.0, 21.0, 2.0),
                Line(4.0, 21.0, 4.0, 7.0, 2.0),
            ],
            Glyph::Play => vec![
                Line(7.0, 5.0, 7.0, 19.0, 2.0),
                Line(7.0, 5.0, 19.0, 12.0, 2.0),
                Line(7.0, 19.0, 19.0, 12.0, 2.0),
                Line(9.0, 9.0, 9.0, 15.0, 3.0),
            ],
            Glyph::Next => vec![
                Line(5.0, 5.0, 15.0, 12.0, 2.0),
                Line(5.0, 19.0, 15.0, 12.0, 2.0),
                Line(5.0, 5.0, 5.0, 19.0, 2.0),
                Line(19.0, 5.0, 19.0, 19.0, 2.0),
            ],
            Glyph::Previous => vec![
                Line(19.0, 5.0, 9.0, 12.0, 2.0),
                Line(19.0, 19.0, 9.0, 12.0, 2.0),
                Line(19.0, 5.0, 19.0, 19.0, 2.0),
                Line(5.0, 5.0, 5.0, 19.0, 2.0),
            ],
            Glyph::Record => vec![Arc(12.0, 12.0, 3.5, 0.0, 2.0 * PI, 7.0)],
            Glyph::Live => vec![
                Arc(12.0, 12.0, 1.5, 0.0, 2.0 * PI, 3.0),
                Arc(12.0, 12.0, 5.5, 0.75 * PI, 1.25 * PI, 2.0),
                Arc(12.0, 12.0, 5.5, -0.25 * PI, 0.25 * PI, 2.0),
                Arc(12.0, 12.0, 9.5, 0.75 * PI, 1.25 * PI, 2.0),
                Arc(12.0, 12.0, 9.5, -0.25 * PI, 0.25 * PI, 2.0),
            ],
            Glyph::Scene => vec![
                Line(3.0, 5.0, 21.0, 5.0, 2.0),
                Line(21.0, 5.0, 21.0, 19.0, 2.0),
                Line(21.0, 19.0, 3.0, 19.0, 2.0),
                Line(3.0, 19.0, 3.0, 5.0, 2.0),
                Line(6.0, 16.0, 10.0, 11.0, 2.0),
                Line(10.0, 11.0, 13.0, 14.0, 2.0),
                Line(13.0, 14.0, 16.0, 10.0, 2.0),
                Line(16.0, 10.0, 18.0, 16.0, 2.0),
            ],
            Glyph::Custom => vec![
                Line(14.0, 2.5, 6.0, 13.5, 2.0),
                Line(6.0, 13.5, 13.0, 13.5, 2.0),
                Line(13.0, 13.5, 10.0, 21.5, 2.0),
                Line(10.0, 21.5, 18.0, 10.5, 2.0),
                Line(18.0, 10.5, 11.0, 10.5, 2.0),
                Line(11.0, 10.5, 14.0, 2.5, 2.0),
            ],
            Glyph::Launch => vec![
                Line(10.0, 5.0, 4.0, 5.0, 2.0),
                Line(4.0, 5.0, 4.0, 20.0, 2.0),
                Line(4.0, 20.0, 19.0, 20.0, 2.0),
                Line(19.0, 20.0, 19.0, 14.0, 2.0),
                Line(11.0, 13.0, 20.0, 4.0, 2.0),
                Line(14.0, 4.0, 20.0, 4.0, 2.0),
                Line(20.0, 4.0, 20.0, 10.0, 2.0),
            ],
        }
    }
}

/// How far `(x, y)` is from the stroke's centre line, and the stroke's width, in grid units.
fn stroke_distance(stroke: &Stroke, x: f32, y: f32) -> (f32, f32) {
    match *stroke {
        Stroke::Line(x1, y1, x2, y2, width) => {
            let (dx, dy) = (x2 - x1, y2 - y1);
            let length = dx * dx + dy * dy;
            let t = if length == 0.0 {
                0.0
            } else {
                (((x - x1) * dx + (y - y1) * dy) / length).clamp(0.0, 1.0)
            };
            let (px, py) = (x1 + t * dx - x, y1 + t * dy - y);
            ((px * px + py * py).sqrt(), width)
        }
        Stroke::Arc(cx, cy, radius, from, to, width) => {
            let mut angle = (y - cy).atan2(x - cx);
            if angle < from {
                angle += 2.0 * std::f32::consts::PI;
            }
            if angle >= from && angle <= to {
                (
                    (((x - cx).powi(2) + (y - cy).powi(2)).sqrt() - radius).abs(),
                    width,
                )
            } else {
                let end = |a: f32| {
                    let (ex, ey) = (cx + radius * a.cos(), cy + radius * a.sin());
                    ((ex - x).powi(2) + (ey - y).powi(2)).sqrt()
                };
                (end(from).min(end(to)), width)
            }
        }
    }
}

/// The newest page posted, if any.
pub fn latest() -> Option<Screen> {
    LATEST.lock().ok().and_then(|latest| latest.clone())
}

use crate::theme::{self, Theme};

const BACKGROUND: u8 = theme::BACKGROUND as u8;
const TEXT: u8 = theme::TEXT as u8;
const DIM: u8 = theme::DIM as u8;
const TRACK: u8 = theme::TRACK as u8;
const FILL: u8 = theme::FILL as u8;
const MUTED: u8 = theme::MUTED as u8;

/// The page's letters: Roboto Medium (SIL Open Font License 1.1,
/// `assets/Roboto-LICENSE.txt`), drawn from its outlines at the size each
/// line asks for, with smooth edges, instead of a 5x7 bitmap blown up into
/// blocks.
static FONT_DATA: &[u8] = include_bytes!("../assets/Roboto-Medium.ttf");

fn font() -> &'static ab_glyph::FontRef<'static> {
    static FONT: std::sync::OnceLock<ab_glyph::FontRef<'static>> = std::sync::OnceLock::new();
    FONT.get_or_init(|| {
        ab_glyph::FontRef::try_from_slice(FONT_DATA).expect("the bundled font reads")
    })
}

/// Pixels per em for a capital letter `cap` pixels tall.
fn em_for_cap(cap: f32) -> f32 {
    use ab_glyph::Font;
    static RATIO: std::sync::OnceLock<f32> = std::sync::OnceLock::new();
    let ratio = *RATIO.get_or_init(|| {
        let font = font();
        let glyph = font.glyph_id('H').with_scale(1000.0);
        font.outline_glyph(glyph)
            .map(|outline| outline.px_bounds().height() / 1000.0)
            .filter(|ratio| *ratio > 0.1)
            .unwrap_or(0.711)
    });
    cap / ratio
}

/// The text as the font can draw it: upper case; the Spanish accents kept
/// (Á É Í Ó Ú Ñ Ü ¿ ¡), any other accent dropped.
fn printable(text: &str) -> Vec<char> {
    text.chars()
        .flat_map(char::to_uppercase)
        .map(|c| match c {
            'À' | 'Â' | 'Ä' | 'Ã' | 'Å' => 'A',
            'È' | 'Ê' | 'Ë' => 'E',
            'Ì' | 'Î' | 'Ï' => 'I',
            'Ò' | 'Ô' | 'Ö' | 'Õ' => 'O',
            'Ù' | 'Û' => 'U',
            'Ç' => 'C',
            '\u{2013}' | '\u{2014}' => '-',
            '\u{2018}' | '\u{2019}' => '\'',
            '\u{201c}' | '\u{201d}' => '"',
            other => other,
        })
        .collect()
}

/// A page being drawn, in full colour at the panel's own 480x272: letters
/// and pictures are blended here and only the finished page is put into
/// the palette ([`Canvas::finish`]).
struct Canvas<'a> {
    pixels: Vec<(u8, u8, u8)>,
    theme: &'a Theme,
}

impl<'a> Canvas<'a> {
    /// A page of the theme's background colour, or its picture.
    fn new(theme: &'a Theme) -> Self {
        let pixels = match &theme.background {
            Some(picture) => picture
                .rgba
                .chunks_exact(4)
                .map(|pixel| (pixel[0], pixel[1], pixel[2]))
                .collect(),
            None => vec![theme.colors[usize::from(BACKGROUND)]; WIDTH * HEIGHT],
        };
        Self { pixels, theme }
    }

    fn color(&self, role: u8) -> (u8, u8, u8) {
        self.theme.colors[usize::from(role) % theme::ROLES]
    }

    fn rect(&mut self, x: usize, y: usize, width: usize, height: usize, role: u8) {
        let color = self.color(role);
        for row in y.min(HEIGHT)..(y + height).min(HEIGHT) {
            let start = row * WIDTH;
            self.pixels[start + x.min(WIDTH)..start + (x + width).min(WIDTH)].fill(color);
        }
    }

    fn rgb_rect(&mut self, x: usize, y: usize, width: usize, height: usize, color: (u8, u8, u8)) {
        for row in y.min(HEIGHT)..(y + height).min(HEIGHT) {
            let start = row * WIDTH;
            self.pixels[start + x.min(WIDTH)..start + (x + width).min(WIDTH)].fill(color);
        }
    }

    /// `picture` with its top-left corner at `(left, top)`, over what is there.
    fn picture(&mut self, picture: &theme::Picture, left: usize, top: usize) {
        for y in 0..picture.height.min(HEIGHT.saturating_sub(top)) {
            let row = (top + y) * WIDTH;
            for x in 0..picture.width.min(WIDTH.saturating_sub(left)) {
                let at = (y * picture.width + x) * 4;
                let source = &picture.rgba[at..at + 4];
                let under = self.pixels[row + left + x];
                self.pixels[row + left + x] =
                    theme::mix(under, (source[0], source[1], source[2]), source[3]);
            }
        }
    }

    /// `chars` cut to `max` (the last becomes `.` when cut).
    fn fit(text: &str, max: usize) -> Vec<char> {
        let mut chars = printable(text);
        if chars.len() > max {
            chars.truncate(max);
            if let Some(last) = chars.last_mut() {
                *last = '.';
            }
        }
        chars
    }

    /// `chars` with capitals `cap` pixels tall, placed from x = 0 on the
    /// baseline, and how wide they are.
    fn layout(chars: &[char], cap: usize) -> (Vec<ab_glyph::Glyph>, f32) {
        use ab_glyph::{Font, ScaleFont};
        let font = font();
        let scaled = font.as_scaled(em_for_cap(cap as f32));
        let mut glyphs = Vec::with_capacity(chars.len());
        let mut caret = 0.0f32;
        let mut previous: Option<ab_glyph::GlyphId> = None;
        for c in chars {
            let id = font.glyph_id(*c);
            if let Some(previous) = previous {
                caret += scaled.kern(previous, id);
            }
            glyphs.push(id.with_scale_and_position(scaled.scale(), ab_glyph::point(caret, 0.0)));
            caret += scaled.h_advance(id);
            previous = Some(id);
        }
        (glyphs, caret)
    }

    /// How wide `text` is drawn at `scale` ([`Canvas::text_at`]), cut to `max` characters.
    fn width(text: &str, scale: usize, max: usize) -> usize {
        Self::layout(&Self::fit(text, max), 7 * scale).1.ceil() as usize
    }

    /// Text from `left`, its capitals' tops at `y` (accents sit above),
    /// `cap` pixels tall, cut to `max` characters.
    fn draw_text(&mut self, text: &str, left: usize, y: usize, cap: usize, max: usize, role: u8) {
        use ab_glyph::Font;
        let color = self.color(role);
        let baseline = (y + cap) as f32;
        let (glyphs, _) = Self::layout(&Self::fit(text, max), cap);
        for mut glyph in glyphs {
            glyph.position.x += left as f32;
            glyph.position.y = baseline;
            let Some(outline) = font().outline_glyph(glyph) else {
                continue;
            };
            let bounds = outline.px_bounds();
            let pixels = &mut self.pixels;
            outline.draw(|gx, gy, coverage| {
                let x = bounds.min.x as i64 + i64::from(gx);
                let y = bounds.min.y as i64 + i64::from(gy);
                if x < 0 || y < 0 || x as usize >= WIDTH || y as usize >= HEIGHT {
                    return;
                }
                let at = y as usize * WIDTH + x as usize;
                let amount = (coverage.clamp(0.0, 1.0) * 255.0).round() as u8;
                pixels[at] = theme::mix(pixels[at], color, amount);
            });
        }
    }

    /// Text from `left`, its capitals' tops at `y`, `7 * scale` pixels tall
    /// (the old 5x7 font's body at that scale, so every line keeps its
    /// place), cut to `max` characters.
    fn text_at(&mut self, text: &str, left: usize, y: usize, scale: usize, max: usize, role: u8) {
        self.draw_text(text, left, y, 7 * scale, max, role);
    }

    /// Text centred on `center`, capitals `cap` pixels tall.
    /// `glyph` in a `size`-pixel square from `(left, top)`, with smooth edges.
    fn glyph(&mut self, glyph: Glyph, left: usize, top: usize, size: usize, role: u8) {
        let color = self.color(role);
        let strokes = glyph.strokes();
        let unit = 24.0 / size as f32;
        for row in 0..size.min(HEIGHT.saturating_sub(top)) {
            for column in 0..size.min(WIDTH.saturating_sub(left)) {
                let (x, y) = ((column as f32 + 0.5) * unit, (row as f32 + 0.5) * unit);
                let coverage = strokes
                    .iter()
                    .map(|stroke| {
                        let (distance, width) = stroke_distance(stroke, x, y);
                        ((width / 2.0 - distance) / unit + 0.5).clamp(0.0, 1.0)
                    })
                    .fold(0.0f32, f32::max);
                if coverage > 0.0 {
                    let at = (top + row) * WIDTH + left + column;
                    let amount = (coverage * 255.0).round() as u8;
                    self.pixels[at] = theme::mix(self.pixels[at], color, amount);
                }
            }
        }
    }

    /// An action's name centred on `center`, after its icon when it has one.
    fn action(
        &mut self,
        name: &str,
        icon: Option<Glyph>,
        center: usize,
        y: usize,
        cap: usize,
        max: usize,
    ) {
        let Some(icon) = icon else {
            self.text_cap(name, center, y, cap, max, TEXT);
            return;
        };
        let side = cap + 6;
        let gap = 4;
        let text = if name.is_empty() {
            0
        } else {
            Self::layout(&Self::fit(name, max), cap).1.ceil() as usize
        };
        let whole = side + if text == 0 { 0 } else { gap + text };
        let left = center.saturating_sub(whole / 2);
        self.glyph(icon, left, y.saturating_sub(3), side, TEXT);
        if text > 0 {
            self.draw_text(name, left + side + gap, y, cap, max, TEXT);
        }
    }

    fn text_cap(&mut self, text: &str, center: usize, y: usize, cap: usize, max: usize, role: u8) {
        let width = Self::layout(&Self::fit(text, max), cap).1.ceil() as usize;
        self.draw_text(text, center.saturating_sub(width / 2), y, cap, max, role);
    }

    /// Text centred on `center`, otherwise as [`Canvas::text_at`].
    fn text(&mut self, text: &str, center: usize, y: usize, scale: usize, max: usize, role: u8) {
        self.text_cap(text, center, y, 7 * scale, max, role);
    }

    /// The page in the theme's palette.
    fn finish(self) -> IndexedFrame {
        let theme = self.theme;
        IndexedFrame {
            palette: theme.palette,
            pixels: self
                .pixels
                .iter()
                .map(|color| theme.index_of(*color))
                .collect(),
        }
    }
}
/// Column width: one column under each knob.
const COLUMN: usize = WIDTH / 4;
const LABEL_Y: usize = 18;
const VALUE_Y: usize = 52;
const BAR_TOP: usize = 104;
const BAR_HEIGHT: usize = 148;
const BAR_WIDTH: usize = 28;

/// Space kept clear at the screen's left and right edges.
const MARGIN: usize = 16;

/// The page as an image. `Off` draws nothing: the screen is switched off.
/// `Call` with no call and `NowPlaying` with nothing playing show the knobs.
pub fn render(screen: &Screen) -> Option<IndexedFrame> {
    if screen.is_off() {
        return None;
    }
    let mut canvas = Canvas::new(&screen.theme);
    if let Some(idle) = &screen.idle {
        idle_page(&mut canvas, idle);
        return Some(canvas.finish());
    }
    match (screen.mode, &screen.call, &screen.playing) {
        (DisplayMode::Call, Some(call), _) => call_page(&mut canvas, call, screen.locale),
        (DisplayMode::NowPlaying, _, Some(playing)) => {
            playing_page(&mut canvas, playing, screen.locale)
        }
        _ => {
            mixer_page(
                &mut canvas,
                &screen.knobs,
                &screen.buttons,
                &screen.button_icons,
            );
            page_mark(&mut canvas, screen.page);
        }
    }
    Some(canvas.finish())
}

/// The action zone's height at the bottom of the knobs page, when it has one.
const ACTION_ZONE: usize = 34;
/// The action names' cap height: small, as under Stream Control's knobs.
const ACTION_CAP: usize = 10;

fn mixer_page(
    canvas: &mut Canvas<'_>,
    knobs: &[Knob; 4],
    buttons: &[String; 4],
    icons: &[Option<Glyph>; 4],
) {
    // The bars give up the bottom of the screen to the four buttons' names
    // only when one of them has a name or an icon to show.
    let zone =
        buttons.iter().any(|name| !name.trim().is_empty()) || icons.iter().any(Option::is_some);
    let bar_height = if zone {
        BAR_HEIGHT - ACTION_ZONE
    } else {
        BAR_HEIGHT
    };
    for (index, knob) in knobs.iter().enumerate() {
        let left = index * COLUMN;
        let center = left + COLUMN / 2;
        // A knob's picture takes the top of its column; its name then moves
        // under the value, into the room above the bar.
        let theme = canvas.theme;
        let cap = theme.label_size.cap_height();
        let picture = if knob.muted {
            theme.knob_off_images[index]
                .as_ref()
                .or(theme.knob_images[index].as_ref())
        } else {
            theme.knob_images[index].as_ref()
        };
        let label_top = match picture {
            Some(picture) => {
                canvas.picture(picture, center - theme::KNOB_IMAGE_SIDE / 2, 6);
                VALUE_Y + 34
            }
            None => (LABEL_Y + 7).saturating_sub(cap / 2),
        };
        canvas.text_cap(&knob.label, center, label_top, cap, 9, TEXT);
        let (value, color) = match knob.volume {
            None => ("-".to_owned(), DIM),
            Some(volume) if knob.muted => (format!("{volume}%"), MUTED),
            Some(volume) => (format!("{volume}%"), TEXT),
        };
        canvas.text(&value, center, VALUE_Y, 4, 4, color);
        let bar_left = center - BAR_WIDTH / 2;
        canvas.rect(bar_left, BAR_TOP, BAR_WIDTH, bar_height, TRACK);
        if let Some(volume) = knob.volume {
            let filled = bar_height * usize::from(volume.min(100)) / 100;
            if knob.muted || theme.gradient.is_empty() {
                let fill = if knob.muted { MUTED } else { FILL };
                canvas.rect(
                    bar_left,
                    BAR_TOP + bar_height - filled,
                    BAR_WIDTH,
                    filled,
                    fill,
                );
            } else {
                // Each row takes the color of its height on the whole bar, so a
                // low volume stays the bar color and only a high one turns red.
                for row in 0..filled {
                    let step = row * theme.gradient.len() / bar_height.max(1);
                    let color = theme.gradient[step.min(theme.gradient.len() - 1)];
                    canvas.rgb_rect(
                        bar_left,
                        BAR_TOP + bar_height - 1 - row,
                        BAR_WIDTH,
                        1,
                        color,
                    );
                }
            }
        }
        if zone {
            let zone_top = BAR_TOP + bar_height + 4;
            let name = buttons[index].trim();
            let lit = !name.is_empty() || icons[index].is_some();
            match canvas.theme.look().action_zone {
                theme::ActionZone::Boxed if lit => {
                    canvas.rect(left + 6, zone_top, COLUMN - 12, ACTION_ZONE - 6, TRACK)
                }
                theme::ActionZone::Bar if lit => {
                    canvas.rect(left + 10, zone_top, COLUMN - 20, 2, FILL)
                }
                _ => {}
            }
            let top = BAR_TOP + bar_height + (ACTION_ZONE - ACTION_CAP) / 2 + 2;
            canvas.action(name, icons[index], center, top, ACTION_CAP, 12);
        }
    }
}

/// One dot per page under the bars, the page shown lit, as Stream Control
/// marks its pages.
const PAGE_DOT: usize = 6;
const PAGE_GAP: usize = 8;

fn page_mark(canvas: &mut Canvas<'_>, mark: PageMark) {
    let count = usize::from(mark.count.min(8));
    if count < 2 {
        return;
    }
    let span = count * PAGE_DOT + (count - 1) * PAGE_GAP;
    let left = (WIDTH - span) / 2;
    let top = BAR_TOP + BAR_HEIGHT + (HEIGHT - BAR_TOP - BAR_HEIGHT - PAGE_DOT) / 2;
    for dot in 0..count {
        let role = if dot == usize::from(mark.index) {
            FILL
        } else {
            TRACK
        };
        canvas.rect(
            left + dot * (PAGE_DOT + PAGE_GAP),
            top,
            PAGE_DOT,
            PAGE_DOT,
            role,
        );
    }
}

const IDLE_ROW_TOP: usize = 92;
const IDLE_ROW_HEIGHT: usize = 44;

/// The clock large at the top, then one row per figure: its name on the
/// left, its value on the right and a thin bar under it when it has one.
fn idle_page(canvas: &mut Canvas<'_>, idle: &Idle) {
    canvas.text(&idle.clock, WIDTH / 2, 14, 7, 8, TEXT);
    for (index, row) in idle.rows.iter().take(IDLE_ROWS).enumerate() {
        let top = IDLE_ROW_TOP + index * IDLE_ROW_HEIGHT;
        canvas.text_at(&row.label, MARGIN, top, 3, 9, DIM);
        let right = (WIDTH - MARGIN).saturating_sub(Canvas::width(&row.value, 3, 14));
        canvas.text_at(&row.value, right, top, 3, 14, TEXT);
        if let Some(percent) = row.percent {
            let width = WIDTH - 2 * MARGIN;
            canvas.rect(MARGIN, top + 28, width, 4, TRACK);
            canvas.rect(
                MARGIN,
                top + 28,
                width * usize::from(percent.min(100)) / 100,
                4,
                FILL,
            );
        }
    }
}

/// People listed on the call page; the rest are counted.
const CALL_ROWS: usize = 5;
const CALL_ROW_TOP: usize = 104;
const CALL_ROW_HEIGHT: usize = 30;

/// The call: how many are in it, this computer's microphone and sound, and
/// the people in it (who is speaking, who is muted).
fn call_page(canvas: &mut Canvas<'_>, call: &Call, locale: Locale) {
    let count = call.participants.len();
    let header = format!("{} - {count}", locale.pick("In call", "En llamada"));
    canvas.text(&header, WIDTH / 2, 16, 3, 24, TEXT);
    let (mic, mic_color) = if call.self_muted {
        (locale.pick("Muted", "Silenciado"), MUTED)
    } else {
        (locale.pick("Mic on", "Micro activo"), FILL)
    };
    let (sound, sound_color) = if call.self_deafened {
        (locale.pick("Deafened", "Ensordecido"), MUTED)
    } else {
        (locale.pick("Hearing", "Oyendo"), FILL)
    };
    canvas.text(mic, WIDTH / 4, 60, 2, 17, mic_color);
    canvas.text(sound, WIDTH * 3 / 4, 60, 2, 17, sound_color);
    let shown = if count > CALL_ROWS {
        CALL_ROWS - 1
    } else {
        count
    };
    for (row, person) in call.participants.iter().take(shown).enumerate() {
        let y = CALL_ROW_TOP + row * CALL_ROW_HEIGHT;
        // A lit square for whoever is speaking.
        if person.speaking {
            canvas.rect(MARGIN, y + 2, 10, 10, FILL);
        }
        let color = if person.muted || person.deafened {
            DIM
        } else {
            TEXT
        };
        canvas.text_at(&person.name, MARGIN + 20, y, 2, 25, color);
        let state = if person.deafened {
            locale.pick("Deafened", "Ensordecido")
        } else if person.muted {
            locale.pick("Muted", "Silenciado")
        } else {
            ""
        };
        let width = Canvas::width(state, 2, 11);
        canvas.text_at(state, WIDTH - MARGIN - width, y, 2, 11, MUTED);
    }
    if count > shown {
        let more = format!("+{} {}", count - shown, locale.pick("more", "más"));
        let y = CALL_ROW_TOP + shown * CALL_ROW_HEIGHT;
        canvas.text_at(&more, MARGIN + 20, y, 2, 25, DIM);
    }
}

/// `text` in at most `lines` lines of `width` characters, broken between
/// words where it can; the last line is cut with `.` when it does not fit.
fn wrap(text: &str, width: usize, lines: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut words = text.split_whitespace().peekable();
    while out.len() < lines && words.peek().is_some() {
        let mut line = String::new();
        while let Some(word) = words.peek() {
            let needed =
                line.chars().count() + usize::from(!line.is_empty()) + word.chars().count();
            if needed > width && !line.is_empty() {
                break;
            }
            if !line.is_empty() {
                line.push(' ');
            }
            line.push_str(word);
            words.next();
        }
        out.push(line);
    }
    if let (Some(last), Some(_)) = (out.last_mut(), words.peek()) {
        // More words than lines: mark the cut.
        let kept: String = last.chars().take(width.saturating_sub(1)).collect();
        *last = format!("{kept}.");
    }
    out
}

/// What is playing: playing or paused, the title (two lines) and the artist.
fn playing_page(canvas: &mut Canvas<'_>, playing: &NowPlaying, locale: Locale) {
    let state = if playing.playing {
        locale.pick("Now playing", "Suena ahora")
    } else {
        locale.pick("Paused", "En pausa")
    };
    canvas.text(state, WIDTH / 2, 24, 2, 36, DIM);
    // 4 pixels a dot: 24 a letter, 18 letters between the margins.
    let title_width = (WIDTH - 2 * MARGIN) / 24;
    for (line, text) in wrap(&playing.title, title_width, 2).iter().enumerate() {
        canvas.text(text, WIDTH / 2, 76 + line * 44, 4, title_width, TEXT);
    }
    let artist_width = (WIDTH - 2 * MARGIN) / 18;
    canvas.text(&playing.artist, WIDTH / 2, 190, 3, artist_width, DIM);
    let bar = if playing.playing { FILL } else { TRACK };
    canvas.rect(MARGIN, HEIGHT - 24, WIDTH - 2 * MARGIN, 4, bar);
}

/// Time between two tiles: the official software sends one tile every
/// other 20 ms slot, so the firmware has drawn one before the next arrives.
pub const TILE_EVERY: Duration = Duration::from_millis(40);
/// The official software never leaves the display interface quiet for more
/// than one 20 ms slot: an empty slot carries a heartbeat (`0x00` alone), and
/// the panel goes dark when that cadence stops (cont1nuity/hercules-stream-linux,
/// `docs/PROTOCOL.md`).
pub const HEARTBEAT_EVERY: Duration = Duration::from_millis(20);
/// How long a finished idle page stays before the next one starts. A page
/// takes 32 tiles, 1.3 s, and the firmware refines it coarse to fine, so an
/// idle page redrawn every second (its CPU and memory figures change that
/// often) was never finished: the panel sat in its blocky first passes.
pub const IDLE_HOLD: Duration = Duration::from_secs(2);

/// A pixel the panel holds that Polaris does not know (nothing drawn yet in
/// this session, or the screen was switched off since).
const UNKNOWN: u16 = 256;

/// What one session sends on the display interface, in order.
///
/// It keeps a model of the panel and sends only the tiles whose pixels
/// differ from the newest page, coarse to fine, one per [`TILE_EVERY`]. A
/// page that comes in mid-draw replaces the one being drawn at once: the
/// tiles still owed to the older page are never sent, and every tile from
/// then on is the newer page's.
///
/// A pass, once begun, runs on to the finest tiles before a coarse one goes
/// out again. Every coarse tile fills a block around each of its samples
/// across the whole screen (the official SDK's table, [`display::TILE_BLOCKS`]),
/// so going back to tile 0 for each new volume of a turn kept the entire
/// panel in 8x4 blocks for as long as anything kept changing; finishing the
/// pass first leaves it sharp at least once every 32 tiles.
///
/// The panel is modelled twice, because how the firmware treats a tile sent
/// again after the whole picture is not documented: once as if it fills each
/// sample's block ([`display::TILE_BLOCKS`], what it does on the first pass)
/// and once as if it stores only the sample. A tile goes out while either
/// model differs from the page, so the picture ends right under both.
#[derive(Debug)]
pub struct Painter {
    sequence: Sequence,
    /// Command lists that go out on their own (the screen switched off).
    queue: VecDeque<Vec<u8>>,
    /// The newest page asked for.
    shown: Option<Screen>,
    /// An idle page that waits for the one being drawn to finish and stay
    /// [`IDLE_HOLD`]; only the newest is kept.
    pending: Option<Screen>,
    /// The palette the panel holds, once one went out.
    palette: Option<[u16; PALETTE_COLORS]>,
    /// The next tile carries the target's palette (the look changed).
    palette_due: bool,
    /// Its picture, while the screen is on.
    target: Option<IndexedFrame>,
    /// The panel if the firmware fills each sample's block.
    filled: Vec<u16>,
    /// The panel if it stores only each sample.
    sampled: Vec<u16>,
    /// Whether the screen is on with Polaris' background (set up once per
    /// session, and again after it was switched off).
    set_up: bool,
    /// The screen set-up (with the palette) rides on the next tile.
    setup_due: bool,
    /// A new brightness rides on the next tile, or goes alone.
    brightness_due: bool,
    ack: bool,
    last_keepalive: Option<Instant>,
    last_tile: Option<Instant>,
    last_sent: Option<Instant>,
    /// The tile the pass in flight goes on from; 0 when none is.
    cursor: usize,
}

impl Default for Painter {
    fn default() -> Self {
        Self {
            sequence: Sequence::default(),
            queue: VecDeque::new(),
            shown: None,
            pending: None,
            palette: None,
            palette_due: false,
            target: None,
            filled: vec![UNKNOWN; WIDTH * HEIGHT],
            sampled: vec![UNKNOWN; WIDTH * HEIGHT],
            set_up: false,
            setup_due: false,
            brightness_due: false,
            ack: false,
            last_keepalive: None,
            last_tile: None,
            last_sent: None,
            cursor: 0,
        }
    }
}

/// The pixel index of each of tile `tile`'s samples, in the order it sends them.
fn samples(tile: usize) -> impl Iterator<Item = usize> {
    let (dx, dy) = display::TILE_OFFSETS[tile];
    (0..HEIGHT / 4).flat_map(move |row| {
        (0..WIDTH / 8)
            .map(move |column| (row * 4 + usize::from(dy)) * WIDTH + column * 8 + usize::from(dx))
    })
}

impl Painter {
    /// Asks for `screen` to be drawn. Unchanged pages cost nothing; a page
    /// that comes in mid-draw supersedes the one being drawn.
    ///
    /// An idle page that follows another idle page does not: it waits for
    /// the page on the panel to be finished and stay [`IDLE_HOLD`], so the
    /// clock and figures are always seen whole. Anything somebody did (a
    /// knob, a button, the idle page coming or going) still goes at once.
    pub fn show(&mut self, screen: &Screen) {
        if self.shown.as_ref() == Some(screen) {
            self.pending = None;
            return;
        }
        if self.pending.as_ref() == Some(screen) {
            return;
        }
        let both_idle = screen.idle.is_some()
            && self
                .shown
                .as_ref()
                .is_some_and(|shown| shown.idle.is_some())
            && self.set_up;
        if both_idle {
            self.pending = Some(screen.clone());
            return;
        }
        self.pending = None;
        self.apply(screen);
    }

    fn apply(&mut self, screen: &Screen) {
        let previous = self.shown.replace(screen.clone());
        let Some(frame) = render(screen) else {
            if self.set_up || previous.is_none() {
                self.queue.push_back([&SCREEN_OFF[..], &[END]].concat());
            }
            self.forget_panel();
            return;
        };
        if !self.set_up {
            self.set_up = true;
            self.setup_due = true;
            self.brightness_due = false;
        } else if previous
            .as_ref()
            .is_some_and(|previous| previous.brightness != screen.brightness)
        {
            self.brightness_due = true;
        }
        if !self.setup_due && self.palette != Some(frame.palette) {
            // Another look: every index on the panel means another colour
            // now, so the new palette goes first and the page is drawn whole.
            self.palette_due = true;
            self.cursor = 0;
            self.filled.fill(UNKNOWN);
            self.sampled.fill(UNKNOWN);
        }
        let other_page = previous
            .as_ref()
            .is_none_or(|previous| kind(previous) != kind(screen));
        if other_page || !self.is_drawing() {
            // Nothing in flight, or another page altogether (most of the
            // screen changes, so the tiles still owed would be painted over):
            // a new pass starts from the coarsest tile.
            self.cursor = 0;
        }
        self.target = Some(frame);
    }

    /// Starts the waiting idle page once the panel has shown the last one,
    /// whole, for [`IDLE_HOLD`].
    fn promote(&mut self, now: Instant) {
        if self.pending.is_none() || self.is_drawing() || !due(self.last_tile, now, IDLE_HOLD) {
            return;
        }
        if let Some(screen) = self.pending.take() {
            self.apply(&screen);
        }
    }

    /// The screen went off: what it shows next is set up and drawn whole.
    fn forget_panel(&mut self) {
        self.set_up = false;
        self.setup_due = false;
        self.brightness_due = false;
        self.palette_due = false;
        self.palette = None;
        self.pending = None;
        self.target = None;
        self.cursor = 0;
        self.filled.fill(UNKNOWN);
        self.sampled.fill(UNKNOWN);
    }

    /// The controller asked for an acknowledgement ([`display::asks_for_ack`]).
    pub fn acknowledge(&mut self) {
        self.ack = true;
    }

    /// The next tile whose samples the panel does not show yet under either
    /// model: the rest of the pass in flight first, then a new pass from the
    /// coarsest.
    fn next_tile(&self) -> Option<usize> {
        let target = self.target.as_ref()?;
        let owed = |tile: &usize| {
            samples(*tile).any(|at| {
                let want = u16::from(target.pixels[at]);
                self.filled[at] != want || self.sampled[at] != want
            })
        };
        (self.cursor..CHUNK_COUNT)
            .find(owed)
            .or_else(|| (0..self.cursor).find(owed))
    }

    /// The panel after `tile` of the newest page went out.
    fn sent_tile(&mut self, tile: usize) {
        let Some(target) = self.target.as_ref() else {
            return;
        };
        self.cursor = (tile + 1) % CHUNK_COUNT;
        let (width, height) = display::TILE_BLOCKS[tile];
        for at in samples(tile) {
            let value = u16::from(target.pixels[at]);
            self.sampled[at] = value;
            for row in 0..usize::from(height) {
                let start = at + row * WIDTH;
                self.filled[start..start + usize::from(width)].fill(value);
            }
        }
    }

    /// The commands that ride ahead of the next tile (no [`END`]).
    fn prefix(&mut self) -> Vec<u8> {
        let Some(screen) = self.shown.as_ref() else {
            return Vec::new();
        };
        let brightness = display::brightness_command(screen.brightness);
        if std::mem::take(&mut self.setup_due) {
            self.brightness_due = false;
            self.palette_due = false;
            self.palette = self.target.as_ref().map(|target| target.palette);
            let palette = self
                .target
                .as_ref()
                .map(IndexedFrame::palette_command)
                .unwrap_or_default();
            return [
                &SCREEN_ON[..],
                &brightness[..],
                &CUSTOM_BACKGROUND[..],
                &palette[..],
            ]
            .concat();
        }
        let mut out = Vec::new();
        if std::mem::take(&mut self.brightness_due) {
            out.extend_from_slice(&brightness);
        }
        if std::mem::take(&mut self.palette_due) {
            if let Some(target) = self.target.as_ref() {
                out.extend_from_slice(&target.palette_command());
                self.palette = Some(target.palette);
            }
        }
        out
    }

    /// The next drawing transfer's body, when one is owed.
    fn next_draw(&mut self) -> Option<Vec<u8>> {
        if let Some(body) = self.queue.pop_front() {
            return Some(body);
        }
        let tile = self.next_tile();
        if tile.is_none() && !self.setup_due && !self.brightness_due && !self.palette_due {
            return None;
        }
        let prefix = self.prefix();
        let Some(tile) = tile else {
            return Some([&prefix[..], &[END]].concat());
        };
        let body = self.target.as_ref()?.tile_body(tile, &prefix);
        self.sent_tile(tile);
        Some(body)
    }

    /// The next transfer due at `now`, ready to write as is, or `None` when
    /// nothing is due yet ([`Painter::wait`] says for how long).
    pub fn next(&mut self, now: Instant) -> Option<Vec<u8>> {
        self.promote(now);
        let draw_due = self.is_drawing() && due(self.last_tile, now, TILE_EVERY);
        let body = if std::mem::take(&mut self.ack) {
            vec![ACK, END]
        } else if let Some(draw) = draw_due.then(|| self.next_draw()).flatten() {
            self.last_tile = Some(now);
            draw
        } else if due(self.last_keepalive, now, KEEPALIVE_EVERY) {
            self.last_keepalive = Some(now);
            HOST_KEEPALIVE.to_vec()
        } else if due(self.last_sent, now, HEARTBEAT_EVERY) {
            vec![END]
        } else {
            return None;
        };
        self.last_sent = Some(now);
        display::transfer(&display::message(&body, &mut self.sequence))
    }

    /// How long until [`Painter::next`] has something to send.
    pub fn wait(&self, now: Instant) -> Duration {
        if self.ack {
            return Duration::ZERO;
        }
        let idle = remaining(self.last_keepalive, now, KEEPALIVE_EVERY).min(remaining(
            self.last_sent,
            now,
            HEARTBEAT_EVERY,
        ));
        if self.is_drawing() {
            idle.min(remaining(self.last_tile, now, TILE_EVERY))
        } else if self.pending.is_some() {
            idle.min(remaining(self.last_tile, now, IDLE_HOLD))
        } else {
            idle
        }
    }

    /// Whether the panel does not show the newest page yet.
    ///
    /// An idle page waiting its turn ([`Painter::show`]) is not drawing yet.
    pub fn is_drawing(&self) -> bool {
        !self.queue.is_empty()
            || self.setup_due
            || self.brightness_due
            || self.palette_due
            || self.next_tile().is_some()
    }
}

/// Which page a screen shows: the same one with new figures keeps the pass going.
fn kind(screen: &Screen) -> (bool, DisplayMode, bool, bool) {
    (
        screen.idle.is_some(),
        screen.mode,
        screen.call.is_some(),
        screen.playing.is_some(),
    )
}

fn due(last: Option<Instant>, now: Instant, every: Duration) -> bool {
    last.is_none_or(|at| now.saturating_duration_since(at) >= every)
}

fn remaining(last: Option<Instant>, now: Instant, every: Duration) -> Duration {
    last.map_or(Duration::ZERO, |at| {
        every.saturating_sub(now.saturating_duration_since(at))
    })
}
