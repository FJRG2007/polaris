//! What the controller's screen shows, drawn into frames, and the order those
//! frames go out in.
//!
//! - [`Screen`]: the page the settings ask for (each knob's name, volume and
//!   mute; the Polaris call; what is playing; the brightness), built by the
//!   engine from the audio state, in the desktop app's language.
//! - [`render`]: that page as a 480x272 indexed image, with a fixed palette
//!   so a redraw never has to resend it.
//! - [`Painter`]: everything one session sends on the display interface -
//!   the keep-alive and the heartbeat between, the acknowledgment the controller asks for, and the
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
    /// `volume` is a temperature: the figure ends in a degree sign, not `%`.
    pub degrees: bool,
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
    /// Whether the computer is locked: the theme's lock page, when it has
    /// one, shows instead of everything else.
    pub locked: bool,
    /// How it looks: colors, label size and pictures.
    pub theme: std::sync::Arc<Theme>,
    /// Which page the buttons and presses are on, marked on the knobs page
    /// once there is more than one.
    pub page: PageMark,
    /// What each knob's channel plays now, 0-100, for the look's meter
    /// (`meterStyle`); `None` for silence or no meter.
    pub levels: [Option<u8>; 4],
    /// The highest of each channel's recent levels, held a moment (the
    /// `peak` meter's line).
    pub peaks: [Option<u8>; 4],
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

    /// Whether the lock page shows: locked, with a look that draws one.
    fn shows_lock(&self) -> bool {
        self.locked && !self.is_off() && self.theme.lock.is_some()
    }

    /// The page with everything the palette carries taken out: two pages
    /// with the same drawing differ only in their palettes ([`render`]).
    fn drawing(&self) -> Screen {
        let mut drawing = self.clone();
        drawing.levels = [None; 4];
        drawing.peaks = [None; 4];
        if self.idle.is_none() && !self.shows_lock() && !self.shows_call_or_playing() {
            for (index, knob) in drawing.knobs.iter_mut().enumerate() {
                knob.volume = None;
                // A muted knob draws another picture only when it has one.
                knob.muted = knob.muted && self.theme.knob_off_images[index].is_some();
            }
        }
        drawing
    }

    fn shows_call_or_playing(&self) -> bool {
        matches!(
            (self.mode, &self.call, &self.playing),
            (DisplayMode::Call, Some(_), _) | (DisplayMode::NowPlaying, _, Some(_))
        )
    }
}

static LATEST: Mutex<Option<Screen>> = Mutex::new(None);
/// Counts the pages posted that differ from the one before.
static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Hands the newest page to whichever session draws it.
pub fn post(screen: Screen) {
    if let Ok(mut latest) = LATEST.lock() {
        // A channel's meter moves 25 times a second; the page has its own
        // feed of levels, so only the rest counts as another page.
        let same = latest.as_ref().is_some_and(|latest| {
            latest.knobs == screen.knobs
                && (Screen {
                    levels: screen.levels,
                    peaks: screen.peaks,
                    ..latest.clone()
                }) == screen
        });
        if !same {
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
    /// Center, radius, from and to angle (radians, clockwise from +x as the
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

/// How far `(x, y)` is from the stroke's center line, and the stroke's width, in grid units.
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

use crate::theme::{self, ScreenFont, Theme};

const BACKGROUND: u8 = theme::BACKGROUND as u8;
const TEXT: u8 = theme::TEXT as u8;
const DIM: u8 = theme::DIM as u8;
const TRACK: u8 = theme::TRACK as u8;
const FILL: u8 = theme::FILL as u8;
const MUTED: u8 = theme::MUTED as u8;

/// The page's letters, drawn from the chosen font's outlines at the size
/// each line asks for, with smooth edges, instead of a 5x7 bitmap blown up
/// into blocks. Every font is bundled under the SIL Open Font License 1.1
/// (`assets/*-LICENSE.txt`).
fn font_data(kind: ScreenFont) -> &'static [u8] {
    match kind {
        ScreenFont::Roboto => include_bytes!("../assets/Roboto-Medium.ttf"),
        ScreenFont::Atkinson => include_bytes!("../assets/AtkinsonHyperlegible-Bold.ttf"),
        ScreenFont::Bebas => include_bytes!("../assets/BebasNeue-Regular.ttf"),
        ScreenFont::ShareTech => include_bytes!("../assets/ShareTechMono-Regular.ttf"),
    }
}

fn font_index(kind: ScreenFont) -> usize {
    ScreenFont::ALL
        .iter()
        .position(|each| *each == kind)
        .unwrap_or(0)
}

fn font(kind: ScreenFont) -> &'static ab_glyph::FontRef<'static> {
    static FONTS: [std::sync::OnceLock<ab_glyph::FontRef<'static>>; 4] =
        [const { std::sync::OnceLock::new() }; 4];
    FONTS[font_index(kind)].get_or_init(|| {
        ab_glyph::FontRef::try_from_slice(font_data(kind)).expect("the bundled font reads")
    })
}

/// Pixels per em for a capital letter `cap` pixels tall in `kind`.
fn em_for_cap(kind: ScreenFont, cap: f32) -> f32 {
    use ab_glyph::Font;
    static RATIOS: [std::sync::OnceLock<f32>; 4] = [const { std::sync::OnceLock::new() }; 4];
    let ratio = *RATIOS[font_index(kind)].get_or_init(|| {
        let font = font(kind);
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

/// A page being drawn, in full color at the panel's own 480x272: letters
/// and pictures are blended here and only the finished page is put into
/// the palette ([`Canvas::finish`]).
struct Canvas<'a> {
    pixels: Vec<(u8, u8, u8)>,
    /// A palette slot a pixel is drawn in whatever its color, for what the
    /// page's palette animates (`NO_SLOT` for none).
    slots: Vec<u16>,
    theme: &'a Theme,
}

const NO_SLOT: u16 = u16::MAX;

impl<'a> Canvas<'a> {
    /// A page of the theme's background color, or its picture ([`base`]).
    fn new(theme: &'a Theme) -> Self {
        let pixels = base(theme).to_vec();
        Self {
            pixels,
            slots: vec![NO_SLOT; WIDTH * HEIGHT],
            theme,
        }
    }

    /// A rectangle drawn in palette slot `slot`, clipped to the screen.
    fn slot_rect(&mut self, x: usize, y: usize, width: usize, height: usize, slot: u8) {
        for row in y.min(HEIGHT)..(y + height).min(HEIGHT) {
            let start = row * WIDTH;
            self.slots[start + x.min(WIDTH)..start + (x + width).min(WIDTH)].fill(u16::from(slot));
        }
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

    /// `chars` cut to `max` (the last becomes `.` when cut). Only a bound on
    /// what is laid out; [`fit_width`] is what keeps text inside its room.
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
    fn layout(kind: ScreenFont, chars: &[char], cap: usize) -> (Vec<ab_glyph::Glyph>, f32) {
        use ab_glyph::{Font, ScaleFont};
        let font = font(kind);
        let scaled = font.as_scaled(em_for_cap(kind, cap as f32));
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
    fn width(&self, text: &str, scale: usize, max: usize) -> usize {
        Self::layout(self.theme.font, &Self::fit(text, max), 7 * scale)
            .1
            .ceil() as usize
    }

    /// Text from `left`, its capitals' tops at `y` (accents sit above),
    /// `cap` pixels tall, cut to `max` characters.
    fn draw_text(&mut self, text: &str, left: usize, y: usize, cap: usize, max: usize, role: u8) {
        use ab_glyph::Font;
        let color = self.color(role);
        let baseline = (y + cap) as f32;
        let kind = self.theme.font;
        let (glyphs, _) = Self::layout(kind, &Self::fit(text, max), cap);
        for mut glyph in glyphs {
            glyph.position.x += left as f32;
            glyph.position.y = baseline;
            let Some(outline) = font(kind).outline_glyph(glyph) else {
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

    /// Text centered on `center`, capitals `cap` pixels tall.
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

    /// An action's name centered on `center`, after its icon when it has
    /// one, the two inside `room` pixels ([`fit_width`]).
    fn action(
        &mut self,
        name: &str,
        icon: Option<Glyph>,
        center: usize,
        y: usize,
        cap: usize,
        room: usize,
    ) {
        let side = if icon.is_some() { cap + 6 } else { 0 };
        let gap = if icon.is_some() && !name.trim().is_empty() {
            4
        } else {
            0
        };
        let kind = self.theme.font;
        let (chars, fitted) = fit_width(kind, name, cap, room.saturating_sub(side + gap));
        let text = if chars.is_empty() {
            0
        } else {
            Self::layout(kind, &chars, fitted).1.ceil() as usize
        };
        let left = center.saturating_sub((side + gap + text) / 2);
        if let Some(icon) = icon {
            self.glyph(icon, left, y.saturating_sub(3), side, TEXT);
        }
        if text > 0 {
            let line: String = chars.iter().collect();
            let top = y + (cap - fitted) / 2;
            self.draw_text(&line, left + side + gap, top, fitted, chars.len(), TEXT);
        }
    }

    /// Text centered on `center` that never runs past `room` pixels: drawn
    /// smaller, down to [`MIN_FIT`] of `cap`, and past that cut with an
    /// ellipsis. Its capitals stay centered on the line they were placed on.
    fn text_fit(&mut self, text: &str, center: usize, y: usize, cap: usize, room: usize, role: u8) {
        let kind = self.theme.font;
        let (chars, fitted) = fit_width(kind, text, cap, room);
        let width = Self::layout(kind, &chars, fitted).1.ceil() as usize;
        let top = y + (cap - fitted) / 2;
        let line: String = chars.iter().collect();
        self.draw_text(
            &line,
            center.saturating_sub(width / 2),
            top,
            fitted,
            chars.len(),
            role,
        );
    }

    /// Text centered on `center`, otherwise as [`Canvas::text_at`].
    fn text(&mut self, text: &str, center: usize, y: usize, scale: usize, max: usize, role: u8) {
        // `max` bounds the characters; the room each side of `center` bounds the width.
        let mut bounded = printable(text);
        if bounded.len() > max {
            bounded.truncate(max.saturating_sub(1));
            bounded.push(ELLIPSIS);
        }
        let bounded: String = bounded.into_iter().collect();
        let room = (2 * center.min(WIDTH - center)).saturating_sub(2 * MARGIN);
        self.text_fit(&bounded, center, y, 7 * scale, room, role);
    }

    /// The page in the theme's palette.
    fn finish(self) -> IndexedFrame {
        let theme = self.theme;
        IndexedFrame {
            palette: theme.palette,
            pixels: self
                .pixels
                .iter()
                .zip(&self.slots)
                .map(|(color, slot)| match *slot {
                    NO_SLOT => theme.index_of(*color),
                    slot => slot as u8,
                })
                .collect(),
        }
    }
}
/// The smallest a fitted text is drawn, as a share of the size asked for.
const MIN_FIT: f32 = 0.7;
/// What a text cut short ends with.
const ELLIPSIS: char = '\u{2026}';

/// `text` as it fits in `room` pixels: its characters (cut short with an
/// ellipsis when even the smallest size is too wide) and the cap height to
/// draw them at, from `cap` down to [`MIN_FIT`] of it.
fn fit_width(kind: ScreenFont, text: &str, cap: usize, room: usize) -> (Vec<char>, usize) {
    use ab_glyph::Font;
    let chars = printable(text.trim());
    let width = |chars: &[char], cap: usize| Canvas::layout(kind, chars, cap).1.ceil() as usize;
    let smallest = ((cap as f32 * MIN_FIT).round() as usize).clamp(1, cap.max(1));
    for size in (smallest..=cap).rev() {
        if width(&chars, size) <= room {
            return (chars, size);
        }
    }
    let ellipsis = if font(kind).glyph_id(ELLIPSIS).0 == 0 {
        '.'
    } else {
        ELLIPSIS
    };
    let mut cut = chars;
    while !cut.is_empty() {
        cut.pop();
        while cut.last().is_some_and(|c| c.is_whitespace()) {
            cut.pop();
        }
        let mut line = cut.clone();
        line.push(ellipsis);
        if width(&line, smallest) <= room {
            return (line, smallest);
        }
    }
    (Vec::new(), smallest)
}

/// The room a knob's name has: its column, less a gap on each side.
const LABEL_ROOM: usize = COLUMN - 10;

/// Where each segment of a volume figure digit sits, `(x, y, width, height)`
/// from its top-left corner: a, b, c, d, e, f, g, as on a seven-segment display.
const SEGMENTS: [(usize, usize, usize, usize); 7] = [
    (4, 0, 8, 4),
    (12, 4, 4, 10),
    (12, 14, 4, 10),
    (4, 24, 8, 4),
    (0, 14, 4, 10),
    (0, 4, 4, 10),
    (4, 12, 8, 4),
];
/// The segments each digit lights, bit 0 for a.
const DIGIT_SEGMENTS: [u8; 10] = [
    0b011_1111, 0b000_0110, 0b101_1011, 0b100_1111, 0b110_0110, 0b110_1101, 0b111_1101, 0b000_0111,
    0b111_1111, 0b110_1111,
];
const DIGIT_WIDTH: usize = 16;
const DIGIT_HEIGHT: usize = 28;
const DIGIT_GAP: usize = 4;
/// The hundreds digit is only ever a 1: its two right segments, 4 wide.
const HUNDREDS_WIDTH: usize = 4;
/// The percent sign's box, at the figure's right.
const PERCENT_WIDTH: usize = 16;
/// The whole figure, `100%` wide whatever it shows, so no pixel moves.
const FIGURE_WIDTH: usize =
    HUNDREDS_WIDTH + DIGIT_GAP + DIGIT_WIDTH + DIGIT_GAP + DIGIT_WIDTH + DIGIT_GAP + PERCENT_WIDTH;
/// The figure's height.
const FIGURE_HEIGHT: usize = DIGIT_HEIGHT;
/// The first part of the tens digit in [`Theme::digit_slot`] order (the
/// units' follow it): the hundreds' 1 is part 0.
const PART_DIGITS: usize = 1;

/// Which part of a volume figure ([`Theme::digit_slot`] order) each pixel of
/// its box is, plus one; 0 for a pixel between the segments and in the
/// percent sign's box, which are never a slot and show what is drawn there.
fn figure_parts() -> &'static [[u8; FIGURE_WIDTH]; FIGURE_HEIGHT] {
    static PARTS: std::sync::OnceLock<[[u8; FIGURE_WIDTH]; FIGURE_HEIGHT]> =
        std::sync::OnceLock::new();
    PARTS.get_or_init(|| {
        let mut parts = [[0u8; FIGURE_WIDTH]; FIGURE_HEIGHT];
        let mut rect = |x: usize, y: usize, width: usize, height: usize, part: usize| {
            for row in parts.iter_mut().skip(y).take(height) {
                for cell in row.iter_mut().skip(x).take(width) {
                    *cell = part as u8 + 1;
                }
            }
        };
        for segment in [1usize, 2] {
            let (_, y, _, height) = SEGMENTS[segment];
            rect(0, y, HUNDREDS_WIDTH, height, 0);
        }
        for digit in 0..2 {
            let x = HUNDREDS_WIDTH + DIGIT_GAP + digit * (DIGIT_WIDTH + DIGIT_GAP);
            for (segment, (dx, dy, width, height)) in SEGMENTS.iter().enumerate() {
                rect(
                    x + dx,
                    *dy,
                    *width,
                    *height,
                    PART_DIGITS + digit * 7 + segment,
                );
            }
        }
        parts
    })
}

/// The top-left corner of `knob`'s volume figure.
fn figure_origin(knob: usize) -> (usize, usize) {
    let center = knob * COLUMN + COLUMN / 2;
    (center.saturating_sub(FIGURE_WIDTH / 2), VALUE_Y)
}

/// The percent sign's cap height, before it is fitted into its box.
const PERCENT_CAP: usize = 20;

/// A knob's volume figure: every segment in its own palette slot, so the
/// number shown is set by [`animate`], never by a pixel, and the percent
/// sign drawn once from the font, smooth, in the dim text color (it never
/// changes, so it needs no slot). Nothing is drawn behind it: over a picture
/// it sits on the page's base ([`base`]).
fn figure(canvas: &mut Canvas<'_>, knob: usize, degrees: bool) {
    let sign = if degrees { '\u{b0}' } else { '%' };
    let theme = canvas.theme;
    let (left, top) = figure_origin(knob);
    for (y, row) in figure_parts().iter().enumerate() {
        for (x, part) in row.iter().enumerate() {
            if *part > 0 {
                let slot = theme.digit_slot(knob, usize::from(*part - 1));
                canvas.slot_rect(left + x, top + y, 1, 1, slot);
            }
        }
    }
    // The sign's foot sits on the digits' baseline, a little shorter than
    // they are, as a unit beside a number is.
    let (_, cap) = fit_width(theme.font, &sign.to_string(), PERCENT_CAP, PERCENT_WIDTH);
    let width = Canvas::layout(theme.font, &[sign], cap).1.ceil() as usize;
    let box_left = left + FIGURE_WIDTH - PERCENT_WIDTH;
    canvas.draw_text(
        &sign.to_string(),
        box_left + PERCENT_WIDTH.saturating_sub(width) / 2,
        top + DIGIT_HEIGHT - cap,
        cap,
        1,
        DIM,
    );
}

/// How far the softened patch behind a figure reaches past it, and how far
/// it then fades into the picture.
const BACKDROP_MARGIN: usize = 4;
const BACKDROP_FADE: usize = 12;
/// The blur's radius in pixels, run three times each way (close to a Gaussian).
const BACKDROP_BLUR: usize = 4;

/// What every page of `theme` is drawn on: its background color, or its
/// picture with the patch behind each volume figure blurred, fading into the
/// sharp picture around it.
///
/// A palette slot holds one color, so an unlit segment can only take one
/// color in place of the picture under it (BUG-0290). On a busy picture that
/// color is a visible patch, and the unlit segments read as a ghost `188`
/// around the number (BUG-0304). Under a blurred patch the picture barely
/// changes across a segment, so its average is what is there and the unlit
/// segments vanish; there is still no box, only the picture, softened.
fn base(theme: &Theme) -> &[(u8, u8, u8)] {
    theme.base.get_or_init(|| {
        let Some(picture) = theme.background.as_ref() else {
            return vec![theme.colors[usize::from(BACKGROUND)]; WIDTH * HEIGHT];
        };
        let mut pixels: Vec<(u8, u8, u8)> = picture
            .rgba
            .chunks_exact(4)
            .map(|pixel| (pixel[0], pixel[1], pixel[2]))
            .collect();
        let reach = BACKDROP_MARGIN + BACKDROP_FADE;
        for knob in 0..4 {
            let (left, top) = figure_origin(knob);
            let (x0, y0) = (left.saturating_sub(reach), top.saturating_sub(reach));
            let x1 = (left + FIGURE_WIDTH + reach).min(WIDTH);
            let y1 = (top + FIGURE_HEIGHT + reach).min(HEIGHT);
            let blurred = blur(&pixels, x0, y0, x1, y1);
            // How far a pixel is outside the patch (0 inside it).
            let outside = |at: usize, start: usize, length: usize| {
                let first = start.saturating_sub(BACKDROP_MARGIN);
                let last = start + length + BACKDROP_MARGIN - 1;
                first.saturating_sub(at).max(at.saturating_sub(last))
            };
            for y in y0..y1 {
                for x in x0..x1 {
                    let away = outside(x, left, FIGURE_WIDTH).max(outside(y, top, FIGURE_HEIGHT));
                    if away >= BACKDROP_FADE {
                        continue;
                    }
                    let amount = (255 - away * 255 / BACKDROP_FADE) as u8;
                    let at = y * WIDTH + x;
                    let soft = blurred[(y - y0) * (x1 - x0) + (x - x0)];
                    pixels[at] = theme::mix(pixels[at], soft, amount);
                }
            }
        }
        pixels
    })
}

/// The color the firmware's action-zone separators are drawn in
/// ([`display::SEPARATOR_ROW`]): what `theme`'s pages are drawn on under
/// them, averaged, so on a plain background they vanish and over a picture
/// they take its own tone instead of cutting it with black lines.
pub fn separator_color(theme: &Theme) -> (u8, u8, u8) {
    let pixels = base(theme);
    let (mut sum, mut count) = ([0u64; 3], 0u64);
    for (x, y) in separator_pixels() {
        let (red, green, blue) = pixels[y * WIDTH + x];
        sum[0] += u64::from(red);
        sum[1] += u64::from(green);
        sum[2] += u64::from(blue);
        count += 1;
    }
    let mean = |total: u64| (total / count) as u8;
    (mean(sum[0]), mean(sum[1]), mean(sum[2]))
}

/// The separators' color for the page `screen` shows: [`separator_color`],
/// or, while the lock page is up, what that page is drawn in under them. The
/// row runs through the Polaris mark, so the lock page takes each channel's
/// median rather than its average: the lines vanish on the color the mark
/// sits on instead of tinting all of it, and a lock image still gives its tone.
pub fn page_separator_color(screen: &Screen) -> (u8, u8, u8) {
    let (true, Some(lock)) = (screen.shows_lock(), &screen.theme.lock) else {
        return separator_color(&screen.theme);
    };
    let pixels = base(&screen.theme);
    let mut counts = [[0u32; 256]; 3];
    let mut total = 0u32;
    for (x, y) in separator_pixels() {
        let under = pixels[y * WIDTH + x];
        let (red, green, blue) = if x < lock.width && y < lock.height {
            let at = (y * lock.width + x) * 4;
            let source = &lock.rgba[at..at + 4];
            theme::mix(under, (source[0], source[1], source[2]), source[3])
        } else {
            under
        };
        counts[0][usize::from(red)] += 1;
        counts[1][usize::from(green)] += 1;
        counts[2][usize::from(blue)] += 1;
        total += 1;
    }
    let median = |counts: &[u32; 256]| {
        let mut seen = 0;
        counts
            .iter()
            .position(|count| {
                seen += count;
                seen * 2 > total
            })
            .unwrap_or(0) as u8
    };
    (median(&counts[0]), median(&counts[1]), median(&counts[2]))
}

/// The pixels the separators ([`display::SEPARATOR_ROW`]) are drawn over,
/// with a pixel's reach either side of each line.
pub fn separator_pixels() -> impl Iterator<Item = (usize, usize)> {
    let row = display::SEPARATOR_ROW;
    let across = (row - 1..=row + 1).flat_map(|y| (0..WIDTH).map(move |x| (x, y)));
    let down = display::SEPARATOR_COLUMNS.iter().flat_map(move |column| {
        (column - 1..=column + 1).flat_map(move |x| (row..HEIGHT).map(move |y| (x, y)))
    });
    across.chain(down)
}

/// The box `(x0, y0)..(x1, y1)` of `pixels` blurred: a box blur of
/// [`BACKDROP_BLUR`] run three times each way, edges clamped.
fn blur(pixels: &[(u8, u8, u8)], x0: usize, y0: usize, x1: usize, y1: usize) -> Vec<(u8, u8, u8)> {
    let (width, height) = (x1 - x0, y1 - y0);
    let mut data: Vec<[u32; 3]> = (y0..y1)
        .flat_map(|y| {
            (x0..x1).map(move |x| {
                let (red, green, blue) = pixels[y * WIDTH + x];
                [u32::from(red), u32::from(green), u32::from(blue)]
            })
        })
        .collect();
    let radius = BACKDROP_BLUR as isize;
    let count = (2 * radius + 1) as u32;
    let mut pass = |along_x: bool| {
        let source = data.clone();
        let (lines, length) = if along_x {
            (height, width)
        } else {
            (width, height)
        };
        let index = |line: usize, at: usize| {
            if along_x {
                line * width + at
            } else {
                at * width + line
            }
        };
        for line in 0..lines {
            for at in 0..length {
                let mut sum = [0u32; 3];
                for step in -radius..=radius {
                    let near = (at as isize + step).clamp(0, length as isize - 1) as usize;
                    for (total, value) in sum.iter_mut().zip(source[index(line, near)]) {
                        *total += value;
                    }
                }
                data[index(line, at)] = sum.map(|total| (total + count / 2) / count);
            }
        }
    };
    for _ in 0..3 {
        pass(true);
        pass(false);
    }
    data.into_iter()
        .map(|[red, green, blue]| (red as u8, green as u8, blue as u8))
        .collect()
}

/// The color each part of `knob`'s figure takes while it is unlit: the
/// palette color the page's base ([`base`]) is drawn in under most of that
/// part, so an unlit segment is the color around it instead of a patch.
/// (The base's exact average would not do: the pixels around the segment
/// are drawn in the nearest palette color, not the true one.)
fn unlit_colors(theme: &Theme, knob: usize) -> [u16; crate::theme::DIGIT_SLOTS] {
    theme
        .unlit
        .get_or_init(|| std::array::from_fn(|knob| work_out_unlit(theme, knob)))[knob % 4]
}

fn work_out_unlit(theme: &Theme, knob: usize) -> [u16; crate::theme::DIGIT_SLOTS] {
    let base = base(theme);
    let (left, top) = figure_origin(knob);
    let mut counts = vec![[0u16; PALETTE_COLORS]; crate::theme::DIGIT_SLOTS];
    for (y, row) in figure_parts().iter().enumerate() {
        for (x, part) in row.iter().enumerate() {
            let (px, py) = (left + x, top + y);
            if *part == 0 || px >= WIDTH || py >= HEIGHT {
                continue;
            }
            let index = theme.index_of(base[py * WIDTH + px]);
            counts[usize::from(*part - 1)][usize::from(index)] += 1;
        }
    }
    std::array::from_fn(|part| {
        let (index, _) = counts[part]
            .iter()
            .enumerate()
            .max_by_key(|(index, count)| (**count, std::cmp::Reverse(*index)))
            .unwrap_or((usize::from(BACKGROUND), &0));
        theme.palette[index]
    })
}

/// A knob's volume bar: bands of rows, bottom first, each in its own
/// palette slot, lit by [`animate`].
fn bar(canvas: &mut Canvas<'_>, knob: usize, left: usize, height: usize) {
    let theme = canvas.theme;
    for row in 0..height {
        let level = row * theme.bar_levels / height.max(1);
        let slot = theme.bar_slot(knob, level);
        canvas.slot_rect(left, BAR_TOP + height - 1 - row, BAR_WIDTH, 1, slot);
    }
}

/// Space between a knob's bar and its meter, and the meter's width.
const METER_GAP: usize = 5;
const METER_WIDTH: usize = 6;

/// A channel's meter beside its bar, in [`Theme::meter_slot`]s; segments
/// leave a row of the background between levels.
fn meter(canvas: &mut Canvas<'_>, knob: usize, left: usize, height: usize) {
    let theme = canvas.theme;
    let levels = theme.meter_levels;
    if levels == 0 {
        return;
    }
    let segments = theme.look().meter_style == crate::theme::MeterStyle::Segments;
    for row in 0..height {
        let level = row * levels / height.max(1);
        let edge = (level + 1) * height / levels;
        if segments && row + 1 == edge && level + 1 < levels {
            continue;
        }
        let slot = theme.meter_slot(knob, level);
        canvas.slot_rect(left, BAR_TOP + height - 1 - row, METER_WIDTH, 1, slot);
    }
}

/// How many of `levels` a 0-100 value lights: any sound at all lights one.
fn lit(value: u8, levels: usize) -> usize {
    (usize::from(value.min(100)) * levels).div_ceil(100)
}

/// The colors of the page's animated slots ([`Theme::animated_from`] on):
/// each knob's bar, figure and meter as `screen` has them.
fn animate(screen: &Screen, palette: &mut [u16; PALETTE_COLORS]) {
    use crate::theme::MeterStyle;
    // Only the knobs page draws these slots: another page's palette stays
    // as it is, so a meter read on the call page sends nothing.
    if screen.is_off()
        || screen.shows_lock()
        || screen.idle.is_some()
        || screen.shows_call_or_playing()
    {
        return;
    }
    let theme = &screen.theme;
    let rgb = |color: (u8, u8, u8)| display::rgb565(color.0, color.1, color.2);
    let role = |role: u8| rgb(theme.colors[usize::from(role)]);
    for (index, knob) in screen.knobs.iter().enumerate() {
        let on = knob
            .volume
            .map_or(0, |volume| lit(volume, theme.bar_levels));
        for level in 0..theme.bar_levels {
            let color = if level >= on {
                role(TRACK)
            } else if knob.muted {
                role(MUTED)
            } else if theme.gradient.is_empty() {
                role(FILL)
            } else {
                let step = level * theme.gradient.len() / theme.bar_levels;
                rgb(theme.gradient[step.min(theme.gradient.len() - 1)])
            };
            palette[usize::from(theme.bar_slot(index, level))] = color;
        }
        // Unlit segments take what is under them, so only the figure shows.
        let ink = if knob.muted { role(MUTED) } else { role(TEXT) };
        let mut parts = unlit_colors(theme, index);
        match knob.volume {
            None => parts[PART_DIGITS + 7 + 6] = role(DIM),
            Some(volume) => {
                let volume = volume.min(100);
                if volume == 100 {
                    parts[0] = ink;
                }
                let digits = [(volume / 10 % 10, volume >= 10), (volume % 10, true)];
                for (digit, (value, shown)) in digits.into_iter().enumerate() {
                    if !shown {
                        continue;
                    }
                    for segment in 0..7 {
                        if DIGIT_SEGMENTS[usize::from(value)] & (1 << segment) != 0 {
                            parts[PART_DIGITS + digit * 7 + segment] = ink;
                        }
                    }
                }
            }
        }
        for (part, color) in parts.into_iter().enumerate() {
            palette[usize::from(theme.digit_slot(index, part))] = color;
        }
        let levels = theme.meter_levels;
        if levels == 0 {
            continue;
        }
        let on = screen.levels[index].map_or(0, |level| lit(level, levels));
        let peak = screen.peaks[index]
            .filter(|peak| *peak > 0)
            .map(|peak| lit(peak, levels) - 1);
        let style = theme.look().meter_style;
        for level in 0..levels {
            let color = if style == MeterStyle::Peak && peak == Some(level) {
                role(TEXT)
            } else if level >= on {
                role(TRACK)
            } else if style == MeterStyle::Segments {
                rgb(segment_color(level, levels))
            } else {
                role(FILL)
            };
            palette[usize::from(theme.meter_slot(index, level))] = color;
        }
    }
}

/// A segment meter's color at `level`: green, then amber, then red at the top.
fn segment_color(level: usize, levels: usize) -> (u8, u8, u8) {
    match level * 10 / levels.max(1) {
        0..=5 => (70, 200, 90),
        6..=7 => (240, 190, 60),
        _ => (235, 64, 52),
    }
}
/// Column width: one column under each knob.
const COLUMN: usize = WIDTH / 4;
const LABEL_Y: usize = 18;
const VALUE_Y: usize = 52;
const BAR_TOP: usize = 104;
/// The bars stop above the firmware's separators ([`display::SEPARATOR_ROW`],
/// drawn over the page with [`separator_pixels`]' reach), so the line across
/// never cuts them: one clear row between the bars' end and the line.
const BAR_HEIGHT: usize = display::SEPARATOR_ROW - 2 - BAR_TOP;
/// The top of the four buttons' names, in the cells the firmware's
/// separators draw under the line.
const ZONE_TOP: usize = display::SEPARATOR_ROW + 4;
/// The page dots' top, under the buttons' names.
const PAGE_DOT_TOP: usize = 259;
const BAR_WIDTH: usize = 28;

/// Space kept clear at the screen's left and right edges.
const MARGIN: usize = 16;

/// The page as an image, as the panel shows it. `Off` draws nothing: the
/// screen is switched off. `Call` with no call and `NowPlaying` with nothing
/// playing show the knobs.
///
/// The firmware draws its separators ([`display::SEPARATOR_ROW`]) over
/// whatever is sent, in one color ([`page_separator`]); the image carries
/// them in that same color, so the preview drawn from it (`latest_png`) is
/// what the panel shows, line for line (BUG-0400).
pub fn render(screen: &Screen) -> Option<IndexedFrame> {
    let mut frame = draw(screen)?;
    let line = page_separator_index(screen);
    for (x, y) in separator_pixels() {
        frame.pixels[y * WIDTH + x] = line;
    }
    Some(frame)
}

/// The color the firmware draws its separators in on `screen`'s page: the
/// palette color nearest [`page_separator_color`], so the line the panel
/// draws and the one [`render`] puts in the image are the same color.
pub fn page_separator(screen: &Screen) -> (u8, u8, u8) {
    let index = page_separator_index(screen);
    theme::shown_color(screen.theme.palette[usize::from(index)])
}

fn page_separator_index(screen: &Screen) -> u8 {
    screen.theme.index_of(page_separator_color(screen))
}

/// [`render`] before the separators.
fn draw(screen: &Screen) -> Option<IndexedFrame> {
    if screen.is_off() {
        return None;
    }
    let mut canvas = Canvas::new(&screen.theme);
    if let (true, Some(lock)) = (screen.shows_lock(), &screen.theme.lock) {
        canvas.picture(lock, 0, 0);
        return Some(canvas.finish());
    }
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
            let mut frame = canvas.finish();
            animate(screen, &mut frame.palette);
            return Some(frame);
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
    // The four buttons' names go under the firmware's line, in its cells,
    // when one of them has a name or an icon to show.
    let zone =
        buttons.iter().any(|name| !name.trim().is_empty()) || icons.iter().any(Option::is_some);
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
        canvas.text_fit(&knob.label, center, label_top, cap, LABEL_ROOM, TEXT);
        figure(canvas, index, knob.degrees);
        let meter_room = if theme.meter_levels > 0 {
            METER_GAP + METER_WIDTH
        } else {
            0
        };
        let bar_left = center - (BAR_WIDTH + meter_room) / 2;
        bar(canvas, index, bar_left, BAR_HEIGHT);
        meter(canvas, index, bar_left + BAR_WIDTH + METER_GAP, BAR_HEIGHT);
        if zone {
            let zone_top = ZONE_TOP;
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
            let top = ZONE_TOP + (ACTION_ZONE - ACTION_CAP) / 2 - 2;
            canvas.action(name, icons[index], center, top, ACTION_CAP, COLUMN - 8);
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
    // An odd count would center a dot on the firmware's middle separator
    // (x = 240): half a step to the right puts that line in a gap instead.
    let nudge = if count % 2 == 1 {
        (PAGE_DOT + PAGE_GAP) / 2
    } else {
        0
    };
    let left = (WIDTH - span) / 2 + nudge;
    let top = PAGE_DOT_TOP;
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
        let right = (WIDTH - MARGIN).saturating_sub(canvas.width(&row.value, 3, 14));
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
        let width = canvas.width(state, 2, 11);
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

/// The tile a palette goes out with when no tile is owed: the official
/// software only ever sends a palette in the same message as a tile, and a
/// palette sent alone changes nothing on the panel (BUG-0290). The last
/// tile fills no block ([`display::TILE_BLOCKS`]: one pixel per sample), so
/// sending it again with the samples the panel already shows changes no
/// pixel whatever the firmware does with a tile it already has.
pub const CARRIER_TILE: usize = CHUNK_COUNT - 1;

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
/// The panel is modeled twice, because how the firmware treats a tile sent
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
    /// The newest knobs page's palette while the panel still shows the page
    /// before it: another page of knobs keeps the volumes, bars and meters it
    /// had until its names, buttons and dots are drawn whole, and only then
    /// do its own go out (BUG-0306).
    held: Option<[u16; PALETTE_COLORS]>,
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
    /// The screen configuration the newest page wants ([`page_separator_color`]).
    configuration: Option<[u8; 16]>,
    /// The screen configuration the panel has; a new look sends it again.
    configured: Option<[u8; 16]>,
    ack: bool,
    last_keepalive: Option<Instant>,
    last_tile: Option<Instant>,
    last_sent: Option<Instant>,
    /// The tile the pass in flight goes on from; 0 when none is.
    cursor: usize,
    /// [`Painter::next_tile`] as last worked out (it compares every sample of
    /// every tile), until the page or the panel changes.
    next_cache: std::cell::Cell<Option<Option<usize>>>,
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
            held: None,
            target: None,
            filled: vec![UNKNOWN; WIDTH * HEIGHT],
            sampled: vec![UNKNOWN; WIDTH * HEIGHT],
            set_up: false,
            setup_due: false,
            brightness_due: false,
            configuration: None,
            configured: None,
            ack: false,
            last_keepalive: None,
            last_tile: None,
            last_sent: None,
            cursor: 0,
            next_cache: std::cell::Cell::new(None),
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
        if let (Some(previous), Some(target)) = (previous.as_ref(), self.target.as_mut()) {
            if self.set_up && previous.drawing() == screen.drawing() {
                // The same drawing with other volumes, mutes or levels: those
                // are palette slots ([`animate`]), so no pixel changes; the new
                // palette rides on the next transfer, with the carrier tile
                // when nothing else is owed ([`CARRIER_TILE`]). While another
                // page is still being drawn they wait for it ([`Painter::held`]).
                if let Some(held) = self.held.as_mut() {
                    animate(screen, held);
                    return;
                }
                let mut palette = target.palette;
                animate(screen, &mut palette);
                if palette != target.palette {
                    target.palette = palette;
                    self.palette_due = !self.setup_due;
                }
                return;
            }
        }
        self.next_cache.set(None);
        self.held = None;
        self.configuration = Some(display::screen_configuration(page_separator(screen)));
        let Some(mut frame) = render(screen) else {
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
        let knobs_to_knobs = previous
            .as_ref()
            .is_some_and(|previous| knobs_page(previous) && previous.theme == screen.theme)
            && knobs_page(screen);
        if let (false, true, Some(panel)) = (self.setup_due, knobs_to_knobs, self.palette) {
            // Another page of knobs (or new names on this one): the panel keeps
            // the figures and bars it shows until the new drawing is whole, so
            // it never shows one page's volumes under the other page's names.
            let from = screen.theme.animated_from;
            if frame.palette[from..] != panel[from..] {
                self.held = Some(frame.palette);
                frame.palette[from..].copy_from_slice(&panel[from..]);
            }
        }
        if !self.setup_due && self.palette != Some(frame.palette) {
            self.palette_due = true;
            let same_look = previous
                .as_ref()
                .is_some_and(|previous| previous.theme == screen.theme);
            if !same_look {
                // Another look: every index on the panel means another color
                // now, so the new palette goes first and the page is drawn whole.
                self.cursor = 0;
                self.filled.fill(UNKNOWN);
                self.sampled.fill(UNKNOWN);
            }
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
        self.next_cache.set(None);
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
        self.next_cache.set(None);
        self.set_up = false;
        self.setup_due = false;
        self.brightness_due = false;
        self.palette_due = false;
        self.configured = None;
        self.held = None;
        self.palette = None;
        self.pending = None;
        self.target = None;
        self.cursor = 0;
        self.filled.fill(UNKNOWN);
        self.sampled.fill(UNKNOWN);
    }

    /// The controller asked for an acknowledgment ([`display::asks_for_ack`]).
    pub fn acknowledge(&mut self) {
        self.ack = true;
    }

    /// The next tile whose samples the panel does not show yet under either
    /// model: the rest of the pass in flight first, then a new pass from the
    /// coarsest.
    fn next_tile(&self) -> Option<usize> {
        if let Some(next) = self.next_cache.get() {
            return next;
        }
        let next = self.find_next_tile();
        self.next_cache.set(Some(next));
        next
    }

    fn find_next_tile(&self) -> Option<usize> {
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
        self.next_cache.set(None);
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
            let configuration = self.configuration.unwrap_or(CUSTOM_BACKGROUND);
            self.configured = Some(configuration);
            return [
                &SCREEN_ON[..],
                &brightness[..],
                &configuration[..],
                &palette[..],
            ]
            .concat();
        }
        let mut out = Vec::new();
        if std::mem::take(&mut self.brightness_due) {
            out.extend_from_slice(&brightness);
        }
        if self.configuration_due() {
            if let Some(configuration) = self.configuration {
                out.extend_from_slice(&configuration);
                self.configured = Some(configuration);
            }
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
        if tile.is_none() {
            // The new drawing is whole: its own volumes go out now.
            if let (Some(held), Some(target)) = (self.held.take(), self.target.as_mut()) {
                if self.palette != Some(held) {
                    target.palette = held;
                    self.palette_due = true;
                }
            }
        }
        if tile.is_none()
            && !self.setup_due
            && !self.brightness_due
            && !self.palette_due
            && !self.configuration_due()
        {
            return None;
        }
        let palette = self.setup_due || self.palette_due;
        let prefix = self.prefix();
        // A palette alone is not shown: the panel only takes it up with a
        // tile (BUG-0290). With nothing owed, the carrier tile goes again
        // with it, the samples the panel already holds, one pixel each.
        let tile = match tile {
            Some(tile) => tile,
            None if palette && self.target.is_some() => CARRIER_TILE,
            None => return Some([&prefix[..], &[END]].concat()),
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
            || self.configuration_due()
            || self.held.is_some()
            || self.next_tile().is_some()
    }

    /// Whether a set-up panel has another look's screen configuration.
    fn configuration_due(&self) -> bool {
        self.set_up && !self.setup_due && self.configuration != self.configured
    }
}

/// Whether `screen` shows the knobs page, the one page with animated slots.
fn knobs_page(screen: &Screen) -> bool {
    !screen.is_off()
        && !screen.shows_lock()
        && screen.idle.is_none()
        && !screen.shows_call_or_playing()
}

/// Which page a screen shows: the same one with new figures keeps the pass going.
fn kind(screen: &Screen) -> (bool, bool, DisplayMode, bool, bool) {
    (
        screen.shows_lock(),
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
#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::Look;
    use base64::Engine as _;
    use std::sync::Arc;

    fn picture_url(paint: impl Fn(u32, u32) -> [u8; 3]) -> String {
        let picture =
            image::RgbImage::from_fn(WIDTH as u32, HEIGHT as u32, |x, y| image::Rgb(paint(x, y)));
        let mut bytes = Vec::new();
        picture
            .write_to(
                &mut std::io::Cursor::new(&mut bytes),
                image::ImageFormat::Png,
            )
            .unwrap();
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        )
    }

    /// A busy picture (stripes) and a calm one (a soft photo-like wash).
    fn pictures() -> [(&'static str, String); 2] {
        [
            (
                "stripes",
                picture_url(|x, y| {
                    let stripe = if (x / 5 + y / 3) % 2 == 0 { 60 } else { 0 };
                    [
                        (120 + stripe) as u8,
                        (90 + y / 4) as u8,
                        (180 - stripe) as u8,
                    ]
                }),
            ),
            (
                "wash",
                picture_url(|x, y| {
                    let (fx, fy) = (x as f32 / 40.0, y as f32 / 30.0);
                    let wave = ((fx.sin() + fy.cos()) * 30.0) as i32;
                    [
                        (110 + wave).clamp(0, 255) as u8,
                        (140 - wave / 2).clamp(0, 255) as u8,
                        (90 + y as i32 / 3) as u8,
                    ]
                }),
            ),
        ]
    }

    fn page(theme: Arc<Theme>, volumes: [Option<u8>; 4]) -> Screen {
        Screen {
            mode: DisplayMode::Mixer,
            brightness: 80,
            knobs: std::array::from_fn(|index| Knob {
                label: format!("Knob {index}"),
                degrees: false,
                volume: volumes[index],
                muted: false,
            }),
            buttons: Default::default(),
            button_icons: Default::default(),
            locale: Locale::EnUs,
            call: None,
            playing: None,
            idle: None,
            locked: false,
            theme,
            page: PageMark::default(),
            levels: [None; 4],
            peaks: [None; 4],
        }
    }

    fn rgb(color: u16) -> [i32; 3] {
        [
            i32::from((color >> 11) & 0x1f) << 3,
            i32::from((color >> 5) & 0x3f) << 2,
            i32::from(color & 0x1f) << 3,
        ]
    }

    #[test]
    fn unlit_segments_over_a_picture_are_the_color_around_them() {
        // BUG-0304: each unlit segment was the picture's exact average under it,
        // while the picture around it is drawn in the nearest palette color, so on
        // a busy picture the unlit segments showed as a ghost "188".
        for (name, url) in pictures() {
            let theme = Arc::new(Theme::new(&Look {
                background_image: url,
                ..Look::default()
            }));
            // 7%: the tens digit is wholly unlit, the units digit mostly.
            let frame = render(&page(theme.clone(), [Some(7); 4])).unwrap();
            let base = base(&theme);
            let (mut checked, mut off) = (0, 0);
            for knob in 0..4 {
                let (left, top) = figure_origin(knob);
                for (y, row) in figure_parts().iter().enumerate() {
                    for (x, part) in row.iter().enumerate() {
                        // The hundreds and the tens: unlit at 7%.
                        if *part == 0 || usize::from(*part - 1) >= PART_DIGITS + 7 {
                            continue;
                        }
                        let at = (top + y) * WIDTH + left + x;
                        let shown = rgb(frame.palette[usize::from(frame.pixels[at])]);
                        let around = rgb(theme.palette[usize::from(theme.index_of(base[at]))]);
                        checked += 1;
                        if (0..3).any(|c| (shown[c] - around[c]).abs() > 24) {
                            off += 1;
                        }
                    }
                }
            }
            assert!(
                off * 100 <= checked * 3,
                "{name}: {off} of {checked} unlit pixels stand out of the picture"
            );
        }
    }

    #[test]
    fn the_percent_sign_has_smooth_edges_in_every_font() {
        // BUG-0305: the sign was steps of 3x4 blocks in one flat color.
        for font in ScreenFont::ALL {
            let theme = Arc::new(Theme::new(&Look {
                font,
                ..Look::default()
            }));
            let frame = render(&page(theme.clone(), [Some(45); 4])).unwrap();
            let background = theme.colors[usize::from(BACKGROUND)];
            let dim = theme.colors[usize::from(DIM)];
            let (left, top) = figure_origin(0);
            let mut ink = 0;
            let mut between = std::collections::BTreeSet::new();
            for y in top..top + FIGURE_HEIGHT {
                for x in left + FIGURE_WIDTH - PERCENT_WIDTH..left + FIGURE_WIDTH {
                    let index = frame.pixels[y * WIDTH + x];
                    let color = theme.palette[usize::from(index)];
                    let [red, green, blue] = rgb(color);
                    let (r, g, b) = (red as u8, green as u8, blue as u8);
                    let near = |c: (u8, u8, u8)| {
                        (i32::from(c.0) - i32::from(r)).abs() <= 8
                            && (i32::from(c.1) - i32::from(g)).abs() <= 8
                            && (i32::from(c.2) - i32::from(b)).abs() <= 8
                    };
                    if !near(background) {
                        ink += 1;
                    }
                    if !near(background) && !near(dim) {
                        between.insert(index);
                    }
                }
            }
            assert!(ink > 20, "{font:?}: the percent sign is drawn");
            assert!(
                between.len() >= 3,
                "{font:?}: the sign's edges blend into the background ({} shades)",
                between.len()
            );
        }
    }

    #[test]
    fn every_font_draws_its_own_page_and_has_the_letters_the_screen_uses() {
        use ab_glyph::Font;
        let mut seen: Vec<Vec<u8>> = Vec::new();
        for font_kind in ScreenFont::ALL {
            let face = font(font_kind);
            for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789%-.ÁÉÍÓÚÑÜ".chars() {
                assert_ne!(face.glyph_id(c).0, 0, "{font_kind:?} has no {c:?}");
            }
            let theme = Arc::new(Theme::new(&Look {
                font: font_kind,
                ..Look::default()
            }));
            let pixels = render(&page(theme, [Some(50); 4])).unwrap().pixels;
            assert!(
                !seen.contains(&pixels),
                "{font_kind:?} draws another font's page"
            );
            seen.push(pixels);
        }
    }

    #[test]
    fn a_font_is_read_from_the_settings_and_falls_back_to_roboto() {
        assert_eq!(ScreenFont::from_value("bebas"), Some(ScreenFont::Bebas));
        assert_eq!(ScreenFont::from_value("nope"), None);
        for font in ScreenFont::ALL {
            assert_eq!(ScreenFont::from_value(font.value()), Some(font));
        }
        assert_eq!(Look::default().font, ScreenFont::Roboto);
        let stored: Look = serde_json::from_str(r#"{"labelSize":"large"}"#).unwrap();
        assert_eq!(
            stored.font,
            ScreenFont::Roboto,
            "a look saved before the setting"
        );
    }

    /// The panel's RGB at `(x, y)` of a rendered page.
    fn pixel_at(frame: &IndexedFrame, x: usize, y: usize) -> [i32; 3] {
        rgb(frame.palette[usize::from(frame.pixels[y * WIDTH + x])])
    }

    fn near(a: [i32; 3], b: [i32; 3]) -> bool {
        a.iter().zip(b).all(|(a, b)| (a - b).abs() <= 24)
    }

    #[test]
    fn a_locked_computer_shows_the_polaris_mark_by_default_and_nothing_of_the_page() {
        let theme = Arc::new(Theme::new(&Look::default()));
        let mut screen = page(theme, [Some(40); 4]);
        let unlocked = render(&screen).expect("a page");
        screen.locked = true;
        let locked = render(&screen).expect("the lock page");
        assert_ne!(locked.pixels, unlocked.pixels);
        // The mark's white star at the center, its purple just inside its corner,
        // the background around it.
        assert!(
            near(pixel_at(&locked, WIDTH / 2, HEIGHT / 2), [255, 255, 255]),
            "{:?}",
            pixel_at(&locked, WIDTH / 2, HEIGHT / 2)
        );
        assert!(
            near(
                pixel_at(&locked, WIDTH / 2 - 60, HEIGHT / 2 - 60),
                [0x76, 0x32, 0xec]
            ),
            "{:?}",
            pixel_at(&locked, WIDTH / 2 - 60, HEIGHT / 2 - 60)
        );
        let background = screen.theme.colors[crate::theme::BACKGROUND];
        assert!(near(
            pixel_at(&locked, 4, 4),
            [
                i32::from(background.0),
                i32::from(background.1),
                i32::from(background.2)
            ]
        ));
        // No knob name, meter or figure is drawn while locked.
        screen.knobs[0].label = "Secret".into();
        assert_eq!(
            render(&screen).expect("the lock page").pixels,
            locked.pixels
        );
    }

    #[test]
    fn the_lock_page_can_be_the_persons_picture_or_switched_off() {
        let (_, url) = &pictures()[1];
        let theme = Arc::new(Theme::new(&Look {
            lock_screen: crate::theme::LockScreen::Image,
            lock_image: url.clone(),
            ..Look::default()
        }));
        let mut screen = page(theme, [Some(40); 4]);
        screen.locked = true;
        let locked = render(&screen).expect("the lock page");
        assert!(
            !near(pixel_at(&locked, WIDTH / 2, HEIGHT / 2), [255, 255, 255]),
            "the picture, not the mark"
        );

        let off = Arc::new(Theme::new(&Look {
            lock_screen: crate::theme::LockScreen::Off,
            ..Look::default()
        }));
        let mut screen = page(off, [Some(40); 4]);
        let unlocked = render(&screen).expect("a page");
        screen.locked = true;
        assert_eq!(render(&screen).expect("the page").pixels, unlocked.pixels);
    }

    fn color(color: (u8, u8, u8)) -> [i32; 3] {
        [i32::from(color.0), i32::from(color.1), i32::from(color.2)]
    }

    #[test]
    fn the_polaris_lock_over_a_background_picture_takes_the_plain_color_for_its_lines() {
        let theme = Arc::new(Theme::new(&Look {
            background_color: "#203040".into(),
            background_image: picture_url(|_, _| [200, 40, 40]),
            ..Look::default()
        }));
        let mut screen = page(theme, [Some(40); 4]);
        let unlocked = page_separator_color(&screen);
        assert!(near(color(unlocked), [200, 40, 40]), "{unlocked:?}");
        screen.locked = true;
        let locked = page_separator_color(&screen);
        assert_eq!(locked, (0x20, 0x30, 0x40));
        let frame = render(&screen).expect("the lock page");
        let shown = pixel_at(&frame, 4, display::SEPARATOR_ROW);
        assert!(near(color(locked), shown), "{locked:?} over {shown:?}");
    }

    #[test]
    fn a_lock_image_gives_its_own_tone_to_the_lines() {
        let theme = Arc::new(Theme::new(&Look {
            background_color: "#203040".into(),
            lock_screen: crate::theme::LockScreen::Image,
            lock_image: picture_url(|_, _| [10, 200, 90]),
            ..Look::default()
        }));
        let mut screen = page(theme, [Some(40); 4]);
        assert_eq!(page_separator_color(&screen), (0x20, 0x30, 0x40));
        screen.locked = true;
        let locked = page_separator_color(&screen);
        assert!(near(color(locked), [10, 200, 90]), "{locked:?}");

        let mut painter = Painter::default();
        screen.locked = false;
        painter.show(&screen);
        let open = painter.configuration;
        screen.locked = true;
        painter.show(&screen);
        assert_ne!(painter.configuration, open, "the lock page brings its own");
        assert_eq!(
            painter.configuration,
            Some(display::screen_configuration(page_separator(&screen)))
        );
        screen.locked = false;
        painter.show(&screen);
        assert_eq!(painter.configuration, open, "and leaving it puts it back");
    }

    #[test]
    fn a_picture_chosen_but_missing_falls_back_to_the_mark() {
        let theme = Arc::new(Theme::new(&Look {
            lock_screen: crate::theme::LockScreen::Image,
            ..Look::default()
        }));
        let mut screen = page(theme, [None; 4]);
        screen.locked = true;
        assert!(near(
            pixel_at(
                &render(&screen).expect("the lock page"),
                WIDTH / 2,
                HEIGHT / 2
            ),
            [255, 255, 255]
        ));
    }
}
