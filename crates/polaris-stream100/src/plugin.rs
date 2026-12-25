//! The settings as the device plugin page stores them: flat keys, each a
//! switch, a choice, a range or a Polaris action, the shape the desktop's
//! plugin manifest declares (`@polaris/core/device-plugins`). The page draws
//! them with Polaris' own controls; this module turns the stored values back
//! into [`Settings`], so the two never drift.
//!
//! A knob following programs picked by hand is `knobN: "apps"`, its
//! programs in `programs` beside every other such knob's
//! (`2: Brave Browser, Spotify; 4: VLC`): the manifest holds at most 64
//! settings, so one line serves the four knobs. A knob pinned to one
//! program by the plugin's own editor has no flat form, and a stored `knobN`
//! it cannot read keeps the default.
//!
//! The knobs, presses, buttons and programs are paged: page N's value is
//! `key@N` and `@pages` holds how many pages there are (core's
//! `readPluginSettingValues`, which also carries the old fixed second page,
//! `page2KnobN`, `page2Programs`, `page2ButtonN` and `page2PressN`, over as
//! page 2). On a later page a missing knob follows page 1's, and a missing
//! button or press holds nothing.

use crate::audio::{default_targets, Category, Target};
use crate::encoder::Tuning;
use crate::settings::{DisplayMode, PageControls, Settings, MAX_DEVICE_PAGES};
use serde_json::{json, Map, Value};

/// What a knob can follow from a plain choice.
pub const KNOB_CHOICES: &[&str] = &[
    "calls", "music", "games", "browser", "system", "other", "apps", "output", "polaris", "none",
];
pub const DISPLAY_CHOICES: &[&str] = &["mixer", "call", "nowPlaying", "off"];

/// A text in every language Polaris ships (`en-US`, `es-ES`).
pub(crate) fn label(en: &str, es: &str) -> Value {
    json!({ "en-US": en, "es-ES": es })
}

/// The language the screen is drawn in: one Polaris ships, or `en-US` for
/// any other (the same fallback the plugin page's texts use).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Locale {
    #[default]
    EnUs,
    EsEs,
}

impl Locale {
    /// A BCP 47 tag as the desktop app reports it (`es-ES`, `es_MX`, `es`,
    /// `en-GB`, ...): any Spanish one is Spanish, anything else English.
    pub fn from_tag(tag: &str) -> Self {
        let language = tag.trim().split(['-', '_']).next().unwrap_or_default();
        if language.eq_ignore_ascii_case("es") {
            Locale::EsEs
        } else {
            Locale::EnUs
        }
    }

    /// One of a pair of texts, in this language.
    pub fn pick<'a>(self, en: &'a str, es: &'a str) -> &'a str {
        match self {
            Locale::EnUs => en,
            Locale::EsEs => es,
        }
    }
}

/// A call action's name on the screen's action zone, in English and Spanish
/// (the plugin page's words, shortened where a column would cut them), or
/// `None` for anything that is not one.
pub fn action_name(id: &str) -> Option<(&'static str, &'static str)> {
    Some(match id {
        "call.mic" => ("Mute mic", "Silenciar"),
        "call.deafen" => ("Deafen", "Sin audio"),
        "call.camera" => ("Camera", "Cámara"),
        "call.share" => ("Share screen", "Compartir"),
        "call.hangup" | "call.leave" => ("Hang up", "Colgar"),
        _ => return None,
    })
}

/// The icon drawn beside a call action's name in the action zone; the app's
/// own actions get one per kind (custom, launcher), the device's its own.
pub fn action_glyph(id: &str) -> Option<crate::screen::Glyph> {
    use crate::screen::Glyph;
    Some(match id {
        "call.mic" => Glyph::Mic,
        "call.deafen" => Glyph::Deafen,
        "call.camera" => Glyph::Camera,
        "call.share" => Glyph::Share,
        "call.hangup" | "call.leave" => Glyph::Hangup,
        other if other.starts_with("custom:") => Glyph::Custom,
        other if other.starts_with("launcher:") => Glyph::Launch,
        other => {
            return crate::device_actions::DeviceAction::parse(other)
                .and_then(crate::device_actions::glyph)
        }
    })
}

/// A knob choice's name on the controller's screen, where a column fits nine
/// characters: the page's own label where it fits, a shorter word where not.
pub fn screen_name(value: &str) -> (&'static str, &'static str) {
    match value {
        "system" => ("System", "Sistema"),
        "other" => ("Other", "Otras"),
        "output" => ("Output", "Salida"),
        "apps" => ("Programs", "Programas"),
        "none" => ("", ""),
        "polaris" => ("Polaris", "Polaris"),
        other => choice_label(other),
    }
}

fn choice_label(value: &str) -> (&'static str, &'static str) {
    match value {
        "calls" => ("Calls", "Llamadas"),
        "music" => ("Music", "Música"),
        "games" => ("Games", "Juegos"),
        "browser" => ("Browser", "Navegador"),
        "system" => ("System sounds", "Sonidos del sistema"),
        "other" => ("Other apps", "Otras apps"),
        "output" => ("Whole output", "Toda la salida"),
        "none" => ("Nothing", "Nada"),
        "polaris" => ("A Polaris device", "Un aparato de Polaris"),
        "apps" => ("Programs I pick", "Programas que elijo"),
        "same" => ("Same as page 1", "Igual que la página 1"),
        "mixer" => ("Volume of each knob", "Volumen de cada rueda"),
        "call" => ("People in the call", "Personas en la llamada"),
        "nowPlaying" => ("What is playing", "Lo que suena"),
        _ => ("Off", "Apagada"),
    }
}

fn options(values: &[&str]) -> Value {
    Value::Array(
        values
            .iter()
            .map(|value| {
                let (en, es) = choice_label(value);
                json!({ "value": value, "label": label(en, es) })
            })
            .collect(),
    )
}

pub(crate) fn knob_value(target: &Target) -> &'static str {
    match target {
        Target::Category { category } => match category {
            Category::Music => "music",
            Category::Calls => "calls",
            Category::Games => "games",
            Category::Browser => "browser",
            Category::System => "system",
            Category::Other => "other",
        },
        Target::Output => "output",
        Target::Device => "polaris",
        Target::Apps { .. } => "apps",
        Target::None | Target::Program { .. } => "none",
    }
}

/// A knob's stored choice, with the programs typed for it when it is `apps`.
fn knob_target(value: &str, apps: &[String]) -> Option<Target> {
    let category = match value {
        "apps" => {
            return Some(Target::Apps {
                apps: apps.to_vec(),
            })
        }
        "calls" => Category::Calls,
        "music" => Category::Music,
        "games" => Category::Games,
        "browser" => Category::Browser,
        "system" => Category::System,
        "other" => Category::Other,
        "output" => return Some(Target::Output),
        "polaris" => return Some(Target::Device),
        "none" => return Some(Target::None),
        _ => return None,
    };
    Some(Target::Category { category })
}

/// A knob-tuning slider; `unit` is what the page shows beside its value
/// ("percent", "times"), or none for a bare count.
fn range(
    key: &str,
    text: (&str, &str),
    min: u32,
    max: u32,
    default: u32,
    unit: Option<&str>,
) -> Value {
    let mut setting = json!({ "kind": "range", "key": key, "group": "turning", "label": label(text.0, text.1), "min": min, "max": max, "step": 1, "default": default });
    if let Some(unit) = unit {
        setting["unit"] = json!(unit);
    }
    setting
}

/// The manifest's `groups`: how the page lays the settings out, as the controller.
pub fn plugin_groups() -> Value {
    json!([
        { "key": "knobs", "label": label("Knobs", "Ruedas"), "hint": label("What each knob turns up and down.", "Lo que sube y baja cada rueda."), "look": "dials" },
        { "key": "buttons", "label": label("Lit buttons", "Botones iluminados"), "hint": label("What each button does in a Polaris call.", "Lo que hace cada botón en una llamada de Polaris."), "look": "buttons" },
        { "key": "programs", "label": label("Programs a knob follows", "Programas que sigue cada rueda"), "hint": label("Each knob lists its programs above, with search. The raw text is here for anything else, as 2: Brave Browser, Spotify", "Cada rueda lista sus programas arriba, con búsqueda. El texto en bruto es para lo demás, como 2: Brave Browser, Spotify"), "look": "rows" },
        { "key": "turning", "label": label("How the knobs turn", "Cómo giran las ruedas"), "look": "rows" },
        { "key": "screen", "label": label("Screen", "Pantalla"), "hint": label("What the controller's screen shows with Polaris' driver.", "Lo que muestra la pantalla del controlador con el driver de Polaris."), "look": "rows" },
        { "key": "look", "label": label("Look", "Aspecto"), "hint": label("Colors and images on the screen, like Stream Control's graphic settings.", "Colores e imágenes de la pantalla, como los ajustes gráficos de Stream Control."), "look": "rows" },
        { "key": "deviceActions", "label": label("Mute and volume actions", "Acciones de silencio y volumen"), "look": "rows" },
        { "key": "stream", "label": label("OBS Studio or Streamlabs", "OBS Studio o Streamlabs"), "hint": label("For the record, live, scene and source actions.", "Para las acciones de grabar, emitir, escena y fuente."), "look": "rows" },
    ])
}

/// The manifest's `settings` list.
pub fn plugin_settings() -> Value {
    let defaults = Settings::default();
    let mut list = vec![
        json!({ "kind": "toggle", "key": "enabled", "label": label("Use the Stream 100", "Usar el Stream 100"), "default": defaults.enabled }),
    ];
    for (index, target) in defaults.knobs.iter().enumerate() {
        list.push(json!({
            "kind": "choice",
            "key": format!("knob{}", index + 1),
            "group": "knobs",
            "label": label(&format!("Knob {}", index + 1), &format!("Rueda {}", index + 1)),
            "options": options(KNOB_CHOICES),
            "default": knob_value(target),
            "paged": true,
            "formerly": { "2": format!("page2Knob{}", index + 1) },
        }));
    }
    // What each knob set to a Polaris device controls, as `<action>:<field>=<id>`.
    // `picker` makes the page offer the devices instead of a text box.
    for index in 0..4 {
        list.push(json!({
            "kind": "text",
            "key": format!("dial{}", index + 1),
            "group": "knobs",
            "label": label(&format!("Knob {} device", index + 1), &format!("Aparato de la rueda {}", index + 1)),
            "hint": label("Turning changes its value; pressing switches or mutes it.", "Girar cambia su valor; pulsar lo enciende, apaga o silencia."),
            "picker": "polarisDial",
            "maxLength": 100,
            "default": "",
            "paged": true,
        }));
    }
    for index in 0..4 {
        list.push(json!({
            "kind": "action",
            "key": format!("press{}", index + 1),
            "group": "knobs",
            "label": label(&format!("Press knob {}", index + 1), &format!("Pulsar rueda {}", index + 1)),
            "hint": label("Nothing mutes what the knob turns.", "Nada silencia lo que mueve la rueda."),
            "default": Value::Null,
            "paged": true,
            "pageDefault": Value::Null,
            "formerly": { "2": format!("page2Press{}", index + 1) },
        }));
    }
    for (index, action) in defaults.buttons.iter().enumerate() {
        list.push(json!({
            "kind": "action",
            "key": format!("button{}", index + 1),
            "group": "buttons",
            "label": label(&format!("Button {}", index + 1), &format!("Botón {}", index + 1)),
            "default": action,
            "paged": true,
            "pageDefault": Value::Null,
            "formerly": { "2": format!("page2Button{}", index + 1) },
        }));
    }
    for index in 0..4 {
        list.push(json!({
            "kind": "action",
            "key": format!("hold{}", index + 1),
            "group": "buttons",
            "label": label(&format!("Hold button {}", index + 1), &format!("Mantener el botón {}", index + 1)),
            "hint": label("Runs when the button is held half a second. Nothing: holding it runs the button's own action.", "Se ejecuta al mantener el botón medio segundo. Nada: mantenerlo hace lo mismo que pulsarlo."),
            "default": Value::Null,
            "paged": true,
            "pageDefault": Value::Null,
        }));
    }
    list.push(range(
        "percentPerDetent",
        ("Volume per click", "Volumen por paso"),
        1,
        10,
        defaults.tuning.percent_per_detent.into(),
        Some("percent"),
    ));
    list.push(range(
        "maxAcceleration",
        ("Speed-up on a fast turn", "Aceleración al girar rápido"),
        1,
        5,
        defaults.tuning.max_acceleration.into(),
        Some("times"),
    ));
    list.push(range(
        "deadBand",
        ("Ignore tiny movements", "Ignorar movimientos mínimos"),
        0,
        24,
        defaults.tuning.dead_band.into(),
        None,
    ));
    list.push(json!({ "kind": "choice", "key": "lockScreen", "group": "screen", "label": label("When the computer is locked", "Con el equipo bloqueado"), "hint": label("What the screen shows while this computer is locked, so nothing on it is read from the desk.", "Lo que muestra la pantalla mientras el equipo está bloqueado, para que no se lea nada desde la mesa."), "options": [
        { "value": "polaris", "label": label("The Polaris logo", "El logo de Polaris") },
        { "value": "image", "label": label("My image", "Mi imagen") },
        { "value": "off", "label": label("Keep showing the page", "Seguir mostrando la página") }
    ], "default": "polaris" }));
    list.push(json!({ "kind": "image", "key": "lockImage", "group": "screen", "label": label("Lock screen image", "Imagen de bloqueo"), "hint": label("Shown at 480 x 272 when \"My image\" is chosen.", "Se muestra a 480 x 272 con \"Mi imagen\" elegida."), "width": crate::display::WIDTH, "height": crate::display::HEIGHT, "default": "" }));
    list.push(json!({ "kind": "choice", "key": "display", "group": "screen", "label": label("Screen shows", "La pantalla muestra"), "hint": label("With no call or nothing playing it shows the knobs. macOS does not let apps read what is playing.", "Sin llamada o sin nada sonando muestra las ruedas. macOS no deja a las apps leer lo que suena."), "options": options(DISPLAY_CHOICES), "default": "mixer" }));
    list.push(json!({ "kind": "range", "key": "idleAfter", "group": "screen", "label": label("Show this computer's stats after (seconds, 0 = never)", "Mostrar datos del ordenador tras (segundos, 0 = nunca)"), "hint": label("Clock, CPU, memory, disk and Linux network until a control is touched. GPU load is left out: no light way to read it.", "Hora, CPU, memoria, disco y red en Linux hasta tocar un control. Sin carga de GPU: no hay forma ligera de leerla."), "min": 0, "max": 600, "step": 5, "default": 0, "unit": "seconds" }));
    list.push(json!({ "kind": "range", "key": "brightness", "group": "screen", "label": label("Screen brightness", "Brillo de la pantalla"), "min": 10, "max": 100, "step": 5, "default": defaults.brightness, "unit": "percent" }));
    list.push(json!({ "kind": "choice", "key": "labelSize", "group": "screen", "label": label("Knob name size", "Tamaño del nombre de cada rueda"), "options": [
        { "value": "small", "label": label("Small", "Pequeño") },
        { "value": "medium", "label": label("Medium", "Mediano") },
        { "value": "large", "label": label("Large", "Grande") }
    ], "default": "medium" }));
    list.push(json!({ "kind": "choice", "key": "screenFont", "group": "screen", "label": label("Screen font", "Tipo de letra de la pantalla"), "options": [
        { "value": "roboto", "label": label("Roboto (default)", "Roboto (predeterminada)") },
        { "value": "atkinson", "label": label("Atkinson Hyperlegible: easiest to read", "Atkinson Hyperlegible: la más legible") },
        { "value": "bebas", "label": label("Bebas Neue: narrow, long names fit", "Bebas Neue: estrecha, caben nombres largos") },
        { "value": "shareTech", "label": label("Share Tech Mono: fixed width", "Share Tech Mono: ancho fijo") }
    ], "default": "roboto" }));
    list.push(json!({ "kind": "text", "key": "programs", "group": "programs", "label": label("Programs", "Programas"), "hint": label("As 2: Brave Browser, Spotify; 4: VLC", "Como 2: Brave Browser, Spotify; 4: VLC"), "maxLength": crate::settings::MAX_APPS_TEXT, "default": "", "paged": true, "formerly": { "2": "page2Programs" } }));
    list.extend(look_settings());
    list.extend(device_action_settings(&defaults));
    list.extend(stream_settings());
    Value::Array(list)
}

/// The knobs `muteSelected` can name, as the page offers them: every set of
/// two or more knobs, and each one alone.
pub const MUTE_SELECTED_CHOICES: &[&str] = &[
    "1", "2", "3", "4", "12", "13", "14", "23", "24", "34", "123", "124", "134", "234", "1234",
];

fn mute_selected_label(value: &str) -> (String, String) {
    let knobs: Vec<String> = value.chars().map(String::from).collect();
    match knobs.as_slice() {
        [one] => (format!("Knob {one}"), format!("Rueda {one}")),
        [rest @ .., last] => (
            format!("Knobs {} and {last}", rest.join(", ")),
            format!("Ruedas {} y {last}", rest.join(", ")),
        ),
        [] => (String::new(), String::new()),
    }
}

fn mute_selected_value(chosen: [bool; 4]) -> String {
    (0..4)
        .filter(|knob| chosen[*knob])
        .map(|knob| char::from(b'1' + knob as u8))
        .collect()
}

fn device_action_settings(defaults: &Settings) -> Vec<Value> {
    let options: Vec<Value> = MUTE_SELECTED_CHOICES
        .iter()
        .map(|value| {
            let (en, es) = mute_selected_label(value);
            json!({ "value": value, "label": label(&en, &es) })
        })
        .collect();
    vec![
        json!({ "kind": "choice", "key": "muteSelected", "group": "deviceActions", "label": label("\"Mute the selected knobs\" mutes", "\"Silenciar las ruedas elegidas\" silencia"), "options": options, "default": mute_selected_value(defaults.mute_selected) }),
        json!({ "kind": "range", "key": "presetVolume", "group": "deviceActions", "label": label("Preset volume", "Volumen fijado"), "hint": label("What \"to the preset volume\" sets a knob to.", "Lo que pone en una rueda \"al volumen fijado\"."), "min": 0, "max": 100, "step": 5, "default": defaults.preset_volume, "unit": "percent" }),
    ]
}

/// The streaming app the `device:stream.*` actions drive, read by the plugin's JavaScript.
fn stream_settings() -> Vec<Value> {
    let text = |key: &str,
                en: &str,
                es: &str,
                max: u32,
                secret: bool,
                hint: Option<(&str, &str)>| {
        let mut setting = json!({ "kind": "text", "key": key, "group": "stream", "label": label(en, es), "maxLength": max, "default": "" });
        if secret {
            setting["secret"] = json!(true);
        }
        if let Some((en, es)) = hint {
            setting["hint"] = label(en, es);
        }
        setting
    };
    vec![
        json!({ "kind": "choice", "key": "streamApp", "group": "stream", "label": label("App", "Aplicación"), "options": [
            { "value": "obs", "label": label("OBS Studio", "OBS Studio") },
            { "value": "streamlabs", "label": label("Streamlabs Desktop", "Streamlabs Desktop") }
        ], "default": "obs" }),
        text(
            "streamAddress",
            "Address on this computer or network",
            "Dirección en este equipo o la red",
            120,
            false,
            Some((
                "Empty: this computer, OBS on port 4455, Streamlabs on 59650.",
                "Vacía: este equipo, OBS en el puerto 4455, Streamlabs en el 59650.",
            )),
        ),
        text(
            "streamSecret",
            "Password or API token",
            "Contraseña o token de la API",
            200,
            true,
            Some((
                "OBS: Tools > WebSocket Server Settings. Streamlabs: Settings > Remote Control, the API token.",
                "OBS: Herramientas > Ajustes del servidor WebSocket. Streamlabs: Ajustes > Control remoto, el token.",
            )),
        ),
        text("streamScene1", "Scene 1", "Escena 1", 100, false, None),
        text("streamScene2", "Scene 2", "Escena 2", 100, false, None),
        text(
            "streamSource",
            "Source to mute",
            "Fuente que silenciar",
            100,
            false,
            Some((
                "As OBS or Streamlabs names it, like Mic/Aux.",
                "Como la llama OBS o Streamlabs, por ejemplo Mic/Aux.",
            )),
        ),
    ]
}

/// Today's colors as `#rrggbb`, shown by the page while nothing is picked.
fn default_color(role: usize) -> String {
    let (red, green, blue) = crate::theme::DEFAULT_COLORS[role];
    format!("#{red:02x}{green:02x}{blue:02x}")
}

/// The screen's look (`look_from_plugin`): every value empty or today's by default.
fn look_settings() -> Vec<Value> {
    use crate::theme::{BACKGROUND, FILL, KNOB_IMAGE_SIDE, TEXT};
    let fit = |key: &str, en: &str, es: &str, default: &str| {
        json!({ "kind": "choice", "key": key, "group": "look", "label": label(en, es), "options": [
            { "value": "cover", "label": label("Fill the space", "Llenar el espacio") },
            { "value": "contain", "label": label("Show it whole", "Mostrarla entera") }
        ], "default": default })
    };
    let mut list = vec![
        json!({ "kind": "color", "key": "backgroundColor", "group": "look", "label": label("Background color", "Color de fondo"), "fallback": default_color(BACKGROUND), "default": "" }),
        json!({ "kind": "color", "key": "textColor", "group": "look", "label": label("Text color", "Color del texto"), "fallback": default_color(TEXT), "default": "" }),
        json!({ "kind": "color", "key": "accentColor", "group": "look", "label": label("Volume bar color", "Color de la barra de volumen"), "fallback": default_color(FILL), "default": "" }),
        json!({ "kind": "image", "key": "backgroundImage", "group": "look", "label": label("Background image", "Imagen de fondo"), "hint": label("Drawn behind everything at 480 x 272, like Stream Control's background.", "Se dibuja detrás de todo a 480 x 272, como el fondo de Stream Control."), "width": crate::display::WIDTH, "height": crate::display::HEIGHT, "default": "" }),
        fit(
            "backgroundFit",
            "Background image fit",
            "Ajuste de la imagen de fondo",
            "cover",
        ),
    ];
    for knob in 1..=4 {
        list.push(json!({ "kind": "image", "key": format!("knob{knob}Image"), "group": "look", "label": label(&format!("Knob {knob} icon"), &format!("Icono de la rueda {knob}")), "width": KNOB_IMAGE_SIDE, "height": KNOB_IMAGE_SIDE, "default": "" }));
    }
    for knob in 1..=4 {
        list.push(json!({ "kind": "image", "key": format!("knob{knob}OffImage"), "group": "look", "label": label(&format!("Knob {knob} icon while muted"), &format!("Icono de la rueda {knob} silenciada")), "width": KNOB_IMAGE_SIDE, "height": KNOB_IMAGE_SIDE, "default": "" }));
    }
    for knob in 1..=4 {
        list.push(json!({ "kind": "text", "key": format!("knob{knob}Name"), "group": "look", "label": label(&format!("Knob {knob} name"), &format!("Nombre de la rueda {knob}")), "hint": label("Up to 10 characters. Empty shows what it follows.", "Hasta 10 caracteres. Vacío muestra lo que sigue."), "maxLength": crate::settings::MAX_KNOB_NAME, "default": "" }));
    }
    list.push(json!({ "kind": "choice", "key": "barFill", "group": "look", "label": label("Volume bars", "Barras de volumen"), "options": [
        { "value": "solid", "label": label("Solid", "Sólidas") },
        { "value": "gradient", "label": label("Gradient, bar color to red", "Degradado, del color de la barra al rojo") }
    ], "default": "solid" }));
    list.push(fit(
        "knobImageFit",
        "Knob icon fit",
        "Ajuste de los iconos",
        "contain",
    ));
    list.push(json!({ "kind": "choice", "key": "actionZoneStyle", "group": "look", "label": label("Button names", "Nombres de los botones"), "options": [
        { "value": "plain", "label": label("Plain", "Sencillos") },
        { "value": "boxed", "label": label("On tiles", "En recuadros") },
        { "value": "bar", "label": label("Under a line", "Bajo una línea") }
    ], "default": "plain" }));
    list.push(json!({ "kind": "choice", "key": "meterStyle", "group": "look", "label": label("Level meters", "Medidores de nivel"), "hint": label("What each channel plays now, beside its volume.", "Lo que suena en cada canal, junto a su volumen."), "options": [
        { "value": "bar", "label": label("Bar", "Barra") },
        { "value": "segments", "label": label("Segments", "Segmentos") },
        { "value": "peak", "label": label("Bar with peak", "Barra con pico") },
        { "value": "off", "label": label("None", "Ninguno") }
    ], "default": "bar" }));
    list
}

fn number(values: &Map<String, Value>, key: &str) -> Option<u8> {
    values
        .get(key)?
        .as_f64()
        .filter(|n| n.is_finite())
        .map(|n| n.round().clamp(0.0, 255.0) as u8)
}

/// Stored flat values to [`Settings`]. Each value is read on its own: one that
/// is missing or does not fit keeps its default, and the rest still apply.
pub fn settings_from_plugin(values: &Map<String, Value>) -> Settings {
    let defaults = Settings::default();
    let apps = crate::audio::knob_apps(text_value(values, "programs").unwrap_or_default());
    let mut knobs = default_targets();
    for (index, knob) in knobs.iter_mut().enumerate() {
        if let Some(target) = values
            .get(&format!("knob{}", index + 1))
            .and_then(Value::as_str)
            .and_then(|value| knob_target(value, &apps[index]))
        {
            *knob = target;
        }
    }
    let mut buttons = defaults.buttons.clone();
    for (index, button) in buttons.iter_mut().enumerate() {
        match values.get(&format!("button{}", index + 1)) {
            Some(Value::String(id)) if id.len() <= 64 => *button = id.clone(),
            Some(Value::Null) => button.clear(),
            _ => {}
        }
    }
    let mut button_hold: [String; 4] = Default::default();
    for (index, hold) in button_hold.iter_mut().enumerate() {
        if let Some(Value::String(id)) = values.get(&format!("hold{}", index + 1)) {
            if id.len() <= 64 {
                *hold = id.clone();
            }
        }
    }
    let mut knob_press: [String; 4] = Default::default();
    for (index, press) in knob_press.iter_mut().enumerate() {
        if let Some(Value::String(id)) = values.get(&format!("press{}", index + 1)) {
            if id.len() <= 64 {
                *press = id.clone();
            }
        }
    }
    let page_count = values
        .get("@pages")
        .and_then(Value::as_u64)
        .filter(|count| (1..=MAX_DEVICE_PAGES as u64).contains(count))
        .map_or(1, |count| count as u8);
    let display = match values.get("display").and_then(Value::as_str) {
        Some("call") => DisplayMode::Call,
        Some("nowPlaying") => DisplayMode::NowPlaying,
        Some("off") => DisplayMode::Off,
        Some("mixer") => DisplayMode::Mixer,
        _ => defaults.display,
    };
    let tuning = Tuning {
        percent_per_detent: number(values, "percentPerDetent")
            .unwrap_or(defaults.tuning.percent_per_detent),
        max_acceleration: number(values, "maxAcceleration")
            .unwrap_or(defaults.tuning.max_acceleration),
        dead_band: number(values, "deadBand").unwrap_or(defaults.tuning.dead_band),
        ..defaults.tuning
    }
    .clamped();
    Settings {
        enabled: values
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(defaults.enabled),
        knobs,
        buttons,
        button_hold,
        knob_press,
        tuning,
        display,
        brightness: number(values, "brightness")
            .unwrap_or(defaults.brightness)
            .clamp(10, 100),
        // Pages and profiles have no flat form; they come from the imported
        // layout (`Settings::from_json`).
        pages: Vec::new(),
        profiles: Vec::new(),
        look: look_from_plugin(values),
        knob_names: std::array::from_fn(|knob| {
            values
                .get(&format!("knob{}Name", knob + 1))
                .and_then(Value::as_str)
                .map(crate::settings::knob_name)
                .unwrap_or_default()
        }),
        page_count,
        later_pages: (2..=page_count)
            .map(|page| later_page(values, page))
            .collect(),
        mute_selected: values
            .get("muteSelected")
            .and_then(Value::as_str)
            .filter(|value| MUTE_SELECTED_CHOICES.contains(value))
            .map(|value| std::array::from_fn(|knob| value.contains(char::from(b'1' + knob as u8))))
            .unwrap_or(defaults.mute_selected),
        preset_volume: number(values, "presetVolume")
            .unwrap_or(defaults.preset_volume)
            .min(100),
        overrides: crate::audio::overrides(text_value(values, "programs").unwrap_or_default()),
    }
}

/// A stored text value, or none when it is missing or not text.
fn text_value<'a>(values: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    values.get(key).and_then(Value::as_str)
}

/// A later page's action, or none when it is missing, nothing or too long.
fn page_action(values: &Map<String, Value>, key: &str) -> Option<String> {
    match values.get(key) {
        Some(Value::String(id)) if id.len() <= 64 => Some(id.clone()),
        _ => None,
    }
}

/// Page `page` (2 or later) from its `key@page` values. Its programs line
/// is its own when it has one, else page 1's, as core reads a paged value.
fn later_page(values: &Map<String, Value>, page: u8) -> PageControls {
    let line = text_value(values, &format!("programs@{page}"))
        .or_else(|| text_value(values, "programs"))
        .unwrap_or_default();
    let apps = crate::audio::knob_apps(line);
    PageControls {
        buttons: std::array::from_fn(|index| {
            page_action(values, &format!("button{}@{page}", index + 1))
        }),
        button_hold: std::array::from_fn(|index| {
            page_action(values, &format!("hold{}@{page}", index + 1))
        }),
        knob_press: std::array::from_fn(|index| {
            page_action(values, &format!("press{}@{page}", index + 1))
        }),
        knobs: std::array::from_fn(|index| {
            values
                .get(&format!("knob{}@{page}", index + 1))
                .and_then(Value::as_str)
                .and_then(|value| knob_target(value, &apps[index]))
        }),
    }
}

/// The screen's look from its flat values (`backgroundColor`, `textColor`,
/// `accentColor`, `labelSize`, `screenFont`, `backgroundImage`, `backgroundFit`,
/// `knob1Image`..`knob4Image`, `knobImageFit`); anything missing or that
/// does not read keeps today's look.
pub fn look_from_plugin(values: &Map<String, Value>) -> crate::theme::Look {
    use crate::theme::{ActionZone, Fit, LabelSize, Look, MeterStyle};
    let text = |key: &str| {
        values
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    let defaults = Look::default();
    Look {
        background_color: text("backgroundColor"),
        text_color: text("textColor"),
        accent_color: text("accentColor"),
        label_size: LabelSize::from_value(&text("labelSize")).unwrap_or(defaults.label_size),
        background_image: text("backgroundImage"),
        background_fit: Fit::from_value(&text("backgroundFit")).unwrap_or(defaults.background_fit),
        knob_images: std::array::from_fn(|knob| text(&format!("knob{}Image", knob + 1))),
        knob_image_fit: Fit::from_value(&text("knobImageFit")).unwrap_or(defaults.knob_image_fit),
        knob_off_images: std::array::from_fn(|knob| text(&format!("knob{}OffImage", knob + 1))),
        bar_fill: crate::theme::BarFill::from_value(&text("barFill")).unwrap_or(defaults.bar_fill),
        action_zone: ActionZone::from_value(&text("actionZoneStyle"))
            .unwrap_or(defaults.action_zone),
        meter_style: MeterStyle::from_value(&text("meterStyle")).unwrap_or(defaults.meter_style),
        font: crate::theme::ScreenFont::from_value(&text("screenFont")).unwrap_or(defaults.font),
        lock_screen: crate::theme::LockScreen::from_value(&text("lockScreen"))
            .unwrap_or(defaults.lock_screen),
        lock_image: text("lockImage"),
    }
    .clamped()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn any_spanish_tag_is_spanish_and_anything_else_english() {
        for tag in ["es-ES", "es", "es_MX", "ES-419", " es-AR "] {
            assert_eq!(Locale::from_tag(tag), Locale::EsEs, "{tag}");
        }
        for tag in ["en-US", "en-GB", "fr-FR", "", "est", "-es"] {
            assert_eq!(Locale::from_tag(tag), Locale::EnUs, "{tag}");
        }
        assert_eq!(Locale::EsEs.pick("Music", "Música"), "Música");
        assert_eq!(Locale::EnUs.pick("Music", "Música"), "Music");
    }

    #[test]
    fn every_knob_choice_has_a_screen_name_that_fits_its_column() {
        for value in KNOB_CHOICES {
            let (en, es) = screen_name(value);
            assert!(
                en.chars().count() <= 9 && es.chars().count() <= 9,
                "{value}"
            );
            assert_eq!(en.is_empty(), *value == "none", "{value}");
        }
        // The page's own words where they fit.
        assert_eq!(screen_name("music"), choice_label("music"));
    }

    fn defaults_of(list: &Value) -> Map<String, Value> {
        list.as_array()
            .unwrap()
            .iter()
            .map(|field| {
                (
                    field["key"].as_str().unwrap().to_owned(),
                    field["default"].clone(),
                )
            })
            .collect()
    }

    #[test]
    fn the_declared_defaults_are_the_crate_defaults() {
        assert_eq!(
            settings_from_plugin(&defaults_of(&plugin_settings())),
            Settings::default()
        );
    }

    #[test]
    fn keys_fit_the_manifest_schema() {
        for field in plugin_settings().as_array().unwrap() {
            let key = field["key"].as_str().unwrap();
            assert!(
                key.len() <= 40
                    && key.chars().next().unwrap().is_ascii_lowercase()
                    && key.chars().all(|c| c.is_ascii_alphanumeric()),
                "{key}"
            );
        }
    }

    #[test]
    fn one_bad_value_keeps_only_its_own_default() {
        let values = json!({ "knob1": "games", "knob2": "spotify", "brightness": 900, "button3": null, "deadBand": "x" });
        let settings = settings_from_plugin(values.as_object().unwrap());
        assert_eq!(
            settings.knobs[0],
            Target::Category {
                category: Category::Games
            }
        );
        assert_eq!(settings.knobs[1], Settings::default().knobs[1]);
        assert_eq!(settings.brightness, 100);
        assert_eq!(settings.buttons[2], "");
        assert_eq!(
            settings.tuning.dead_band,
            Settings::default().tuning.dead_band
        );
    }

    #[test]
    fn an_install_from_before_pages_keeps_one_page_and_its_knobs() {
        let old = json!({ "knob1": "music", "button1": "call.mic", "page2Button1": null });
        let settings = settings_from_plugin(old.as_object().unwrap());
        assert_eq!(settings.page_count, 1);
        assert!(settings.later_pages.is_empty());
        assert_eq!(
            settings.knobs[0],
            Target::Category {
                category: Category::Music
            }
        );
    }

    #[test]
    fn category_overrides_ride_on_the_programs_line() {
        let values =
            json!({ "knob2": "apps", "programs": "2: Spotify; games-: CurseForge; games+: javaw" });
        let settings = settings_from_plugin(values.as_object().unwrap());
        assert_eq!(
            settings.knobs[1],
            Target::Apps {
                apps: vec!["Spotify".into()]
            }
        );
        assert_eq!(
            settings.overrides,
            crate::audio::overrides("games-: CurseForge; games+: javaw")
        );
        assert_eq!(settings.overrides.exclude.len(), 1);
        assert_eq!(settings.overrides.include.len(), 1);
        let none = settings_from_plugin(json!({}).as_object().unwrap());
        assert_eq!(none.overrides, crate::audio::Overrides::default());
    }

    #[test]
    fn programs_and_later_page_knobs_read_from_their_paged_keys() {
        let values = json!({
            "@pages": 3,
            "knob2": "apps", "knob3": "apps", "programs": "2: Brave Browser, Spotify; x: y; 2: ignored",
            "knob2@2": "apps", "programs@2": " 2 = Unreal Engine ",
            "knob3@2": "output", "knob4@2": "bogus",
            "knob2@3": "apps", "button1@3": "device:page.goto.1", "press2@3": null
        });
        let settings = settings_from_plugin(values.as_object().unwrap());
        assert_eq!(
            settings.knobs[1],
            Target::Apps {
                apps: vec!["Brave Browser".into(), "Spotify".into()]
            }
        );
        assert_eq!(settings.page_count, 3);
        let two = &settings.later_pages[0];
        assert_eq!(two.knobs[0], None);
        assert_eq!(
            two.knobs[1],
            Some(Target::Apps {
                apps: vec!["Unreal Engine".into()]
            })
        );
        assert_eq!(two.knobs[2], Some(Target::Output));
        assert_eq!(two.knobs[3], None, "an unknown choice keeps page 1's knob");
        let three = &settings.later_pages[1];
        assert_eq!(
            three.knobs[1],
            Some(Target::Apps {
                apps: vec!["Brave Browser".into(), "Spotify".into()]
            }),
            "a page with no programs line of its own uses page 1's"
        );
        assert_eq!(three.buttons[0].as_deref(), Some("device:page.goto.1"));
        assert_eq!(three.buttons[1], None);
        assert_eq!(three.knob_press[1], None);
        assert_eq!(knob_value(&settings.knobs[1]), "apps");
        assert_eq!(
            settings.knobs[2],
            Target::Apps { apps: Vec::new() },
            "a knob on programs with none typed follows nothing"
        );
        assert!(
            plugin_settings().as_array().unwrap().len() <= 64,
            "the manifest holds at most 64 settings"
        );
    }
}
