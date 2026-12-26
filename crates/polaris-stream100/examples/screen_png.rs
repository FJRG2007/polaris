//! Writes the mixer page as the panel shows it, to look at without the device:
//!
//!   cargo run -q -p polaris-stream100 --example screen_png -- <out.png>

use polaris_stream100::display::{HEIGHT, WIDTH};
use polaris_stream100::plugin::Locale;
use polaris_stream100::screen::{render, Glyph, Knob, Screen};
use polaris_stream100::settings::DisplayMode;

fn knob(label: &str, volume: Option<u8>, muted: bool) -> Knob {
    Knob {
        label: label.to_owned(),
        volume,
        muted,
        degrees: false,
    }
}

fn main() {
    let out = std::env::args().nth(1).expect("an output path");
    let screen = Screen {
        mode: DisplayMode::Mixer,
        brightness: 80,
        knobs: [
            knob("Calls", Some(64), false),
            knob("Music", Some(100), true),
            knob("Games", None, false),
            knob("Output", Some(35), false),
        ],
        buttons: ["Mute mic", "Deafen", "Camera", "Hang up"].map(String::from),
        button_icons: [
            Some(Glyph::Mic),
            Some(Glyph::Deafen),
            Some(Glyph::Camera),
            Some(Glyph::Hangup),
        ],
        locale: Locale::EnUs,
        call: None,
        playing: None,
        idle: None,
        locked: false,
        theme: Default::default(),
        page: Default::default(),
        levels: [None; 4],
        peaks: [None; 4],
    };
    let frame = render(&screen).expect("the mixer page draws");
    image::RgbImage::from_raw(WIDTH as u32, HEIGHT as u32, frame.rgb())
        .expect("a whole frame")
        .save(out)
        .expect("the PNG is written");
}
