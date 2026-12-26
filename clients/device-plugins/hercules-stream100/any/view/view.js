/**
 * A preview of the Stream 100's screen, shown in a sandboxed frame on the
 * plugin's page in Polaris (docs/device-plugins.md, Views): what the screen is
 * set to show, at its brightness, with the name of what each knob turns. Every
 * control is a declared setting that Polaris draws with its own components
 * around it. The page's `hello` and `settings` messages bring the look, the
 * language and every change.
 *
 * Above the preview, on Windows, a line about Polaris' own WinUSB driver: where
 * it stands, and why its last setup did not go through (`driver.look`,
 * answered by the desktop app's `plugins/official.ts`). The driver is set up by
 * the app as the plugin's requirement (`requires` in the manifest), by itself:
 * a missing one is being set up, and only one whose setup was declined or
 * failed has the page's "Set up the driver" action next to it. The view never
 * asks for a manual step. Text only, like the rest of the view. Nothing is
 * drawn where the app answers null (another system, or an older app).
 */

"use strict";

const KNOBS = ["knob1", "knob2", "knob3", "knob4"];
const BUTTONS = ["button1", "button2", "button3", "button4"];
const CATEGORIES = ["calls", "music", "games", "browser", "system", "other", "apps", "output", "none"];
const ACTIONS = ["none", "call.mic", "call.deafen", "call.camera", "call.share", "call.hangup"];
const DISPLAYS = ["mixer", "call", "nowPlaying", "off"];
const DEFAULTS = {
    knob1: "calls",
    knob2: "music",
    knob3: "games",
    knob4: "output",
    button1: "call.mic",
    button2: "call.deafen",
    button3: "call.camera",
    button4: "call.hangup",
    display: "mixer",
    brightness: 80
};
/** Levels drawn on the screen preview; the real ones are the volumes of what each knob turns. */
const SAMPLE_LEVELS = [0.7, 0.45, 0.6, 0.85];

const WORDS = {
    en: {
        screen: "Preview of the Stream 100 screen",
        screenTitle: "What the device screen shows",
        caption: "{display}, {brightness}% brightness. Sample volumes: on the device each bar follows its knob.",
        captionOff: "The screen is off.",
        knob: "Knob {number}",
        callNote: "The people in the call show here.",
        nowPlayingNote: "What is playing shows here.",
        offNote: "The screen is off.",
        driver: {
            settingUp: "Setting up the Polaris driver for the Stream 100. Windows asks once; choose Yes.",
            repair: "Another driver took the Stream 100. Polaris is putting its own back; Windows asks once.",
            stopped: "Polaris' driver is not on the Stream 100 yet, so its knobs and buttons do nothing here.",
            unplugged: "Polaris sets up its driver when the Stream 100 is plugged in.",
            installed: "Stream 100 driver is set up on this PC.",
            pending: "The driver is on the Stream 100. Restart Windows to finish setting it up.",
            failed: {
                declined: "Windows' permission was not given. Choose Set up the driver, then Yes.",
                unplugged: "The Stream 100 was unplugged. Plug it in and choose Set up the driver.",
                certificate: "Windows did not create the driver's certificate. Choose Set up the driver to try again.",
                signing: "Windows did not accept the driver's signature. Choose Set up the driver to try again.",
                binding: "Windows did not put the driver on the Stream 100. Plug it in again and choose Set up the driver.",
                restart: "Windows needs a restart to finish. If it still does not work after that, choose Set up the driver.",
                removing: "The driver could not be removed. Choose Set up the driver to try again.",
                failed: "The driver setup did not finish. Choose Set up the driver to try again."
            }
        },
        categories: { calls: "Calls", music: "Music", games: "Games", browser: "Browser", system: "System sounds", other: "Other apps", apps: "Programs I pick", output: "Whole output", polaris: "A Polaris device", none: "Nothing" },
        displays: { mixer: "Volume of each knob", call: "People in the call", nowPlaying: "What is playing", off: "Off" },
        labelSizes: { small: "Small", medium: "Medium", large: "Large" },
        fits: { cover: "Fill the space", contain: "Show it whole" },
        programs: {
            title: "Programs",
            hint: "Drag a program onto a category, or select it and choose Put here.",
            none: "No programs are running.",
            unavailable: "Running programs show here in the Polaris desktop app.",
            playing: "Playing sound",
            silent: "Silent",
            added: "Added by you",
            automatic: "Automatic",
            excluded: "Taken out",
            remove: "Take {name} out",
            restore: "Put {name} back",
            putHere: "Put here",
            dropOut: "Drop here to take it out",
            empty: "Nothing here yet.",
            knob: "Knob {number}",
            turns: "Turns: {what}",
            gamesNote: "To show a game in your status, add it in Account > Privacy.",
            full: "That does not fit. Take a program out first.",
            failed: "That change was not saved. Try again."
        }
    },
    es: {
        screen: "Vista previa de la pantalla del Stream 100",
        screenTitle: "Lo que muestra la pantalla del dispositivo",
        caption: "{display}, brillo al {brightness}%. Volúmenes de ejemplo: en el dispositivo cada barra sigue a su rueda.",
        captionOff: "La pantalla está apagada.",
        knob: "Rueda {number}",
        callNote: "Aquí aparecen las personas de la llamada.",
        nowPlayingNote: "Aquí aparece lo que suena.",
        offNote: "La pantalla está apagada.",
        driver: {
            settingUp: "Configurando el driver de Polaris para el Stream 100. Windows pide permiso una vez; elige Sí.",
            repair: "Otro driver se quedó el Stream 100. Polaris está poniendo el suyo; Windows pide permiso una vez.",
            stopped: "El driver de Polaris aún no está en el Stream 100: sus ruedas y botones no hacen nada aquí.",
            unplugged: "Polaris configura su driver en cuanto conectes el Stream 100.",
            installed: "El driver del Stream 100 está configurado en este PC.",
            pending: "El driver ya está en el Stream 100. Reinicia Windows para terminar de configurarlo.",
            failed: {
                declined: "No se dio el permiso de Windows. Elige Configurar el driver y luego Sí.",
                unplugged: "Se desconectó el Stream 100. Conéctalo y elige Configurar el driver.",
                certificate: "Windows no creó el certificado del driver. Elige Configurar el driver para reintentar.",
                signing: "Windows no aceptó la firma del driver. Elige Configurar el driver para reintentar.",
                binding: "Windows no puso el driver en el Stream 100. Reconéctalo y elige Configurar el driver.",
                restart: "Windows necesita reiniciarse para terminar. Si después sigue sin ir, elige Configurar el driver.",
                removing: "No se pudo quitar el driver. Elige Configurar el driver para reintentar.",
                failed: "La configuración del driver no terminó. Elige Configurar el driver para reintentar."
            }
        },
        categories: { calls: "Llamadas", music: "Música", games: "Juegos", browser: "Navegador", system: "Sonidos del sistema", other: "Otras apps", apps: "Programas que elijo", output: "Toda la salida", polaris: "Un aparato de Polaris", none: "Nada" },
        displays: { mixer: "Volumen de cada rueda", call: "Personas en la llamada", nowPlaying: "Lo que suena", off: "Apagada" },
        labelSizes: { small: "Pequeño", medium: "Mediano", large: "Grande" },
        fits: { cover: "Llenar el espacio", contain: "Mostrarla entera" },
        programs: {
            title: "Programas",
            hint: "Arrastra un programa a una categoría, o selecciónalo y elige Poner aquí.",
            none: "No hay programas abiertos.",
            unavailable: "Los programas abiertos salen aquí en la app de escritorio Polaris.",
            playing: "Con sonido",
            silent: "Sin audio",
            added: "Añadido por ti",
            automatic: "Automático",
            excluded: "Quitado",
            remove: "Quitar {name}",
            restore: "Devolver {name}",
            putHere: "Poner aquí",
            dropOut: "Suelta aquí para quitarlo",
            empty: "Aún no hay nada.",
            knob: "Rueda {number}",
            turns: "Controla: {what}",
            gamesNote: "Para mostrar un juego en tu estado, añádelo en Cuenta > Privacidad.",
            full: "No cabe. Quita antes un programa.",
            failed: "El cambio no se guardó. Inténtalo de nuevo."
        }
    }
};

/** The words for a locale such as "es-ES", English when there are none. */
function wordsFor(locale) {
    const language = String(locale || "").split("-")[0].toLowerCase();
    return Object.prototype.hasOwnProperty.call(WORDS, language) ? WORDS[language] : WORDS.en;
}

/** The values as this editor draws them: what is stored, with the default for what is missing or unknown. */
function readValues(values) {
    const given = values && typeof values === "object" ? values : {};
    const out = { ...DEFAULTS };
    for (const key of KNOBS) if (CATEGORIES.includes(given[key])) out[key] = given[key];
    for (const key of BUTTONS) {
        const value = given[key] === "call.leave" ? "call.hangup" : given[key];
        if (value === null) out[key] = "none";
        else if (ACTIONS.includes(value)) out[key] = value;
    }
    if (DISPLAYS.includes(given.display)) out.display = given.display;
    if (typeof given.brightness === "number" && Number.isFinite(given.brightness)) out.brightness = Math.min(100, Math.max(10, given.brightness));
    return out;
}

/** Only the tokens the page hands over that are custom properties; anything else is dropped. */
function tokenEntries(tokens) {
    if (!tokens || typeof tokens !== "object") return [];
    return Object.entries(tokens).filter(([name, value]) => /^--[a-z0-9-]{1,40}$/.test(name) && typeof value === "string" && value.length <= 400);
}

function fill(text, values) {
    return text.replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match));
}

const DRIVER_STATES = ["notNeeded", "installed", "needed", "repair", "unplugged"];
const DRIVER_FAILURES = ["declined", "unplugged", "certificate", "signing", "binding", "restart", "removing", "failed"];

/** The app's answer to `driver.look`, checked field by field, or null to draw nothing. */
function readDriver(value) {
    if (!value || typeof value !== "object" || !DRIVER_STATES.includes(value.state)) return null;
    // Once the driver is on the device, an earlier setup's failure no longer applies.
    const failure = value.state === "installed" || value.failure === undefined || value.failure === null ? null : DRIVER_FAILURES.includes(value.failure) ? value.failure : "failed";
    return { state: value.state, hercules: value.hercules === true, installed: value.installed === true, pending: value.pending === true, failure };
}

/**
 * The key under `driver` of the line to show, or null for none. A missing
 * driver with no failure is one the app is setting up by itself; after a
 * declined or failed setup the line says what does not work, and the failure
 * line beside it points at the page's action.
 */
function driverSentence(driver) {
    if (!driver) return null;
    switch (driver.state) {
        case "needed":
            return driver.failure ? "stopped" : "settingUp";
        case "repair":
            return driver.failure ? "stopped" : "repair";
        case "unplugged":
            return driver.installed ? null : "unplugged";
        case "installed":
            return driver.pending ? "pending" : "installed";
        default:
            return null;
    }
}

if (typeof module !== "undefined") module.exports = { wordsFor, readValues, tokenEntries, fill, readDriver, driverSentence, DEFAULTS, DRIVER_FAILURES };

if (typeof document !== "undefined") {
    const Programs = globalThis.StreamPrograms;
    // `programs` is the stored rule line, `running` what programs.look last
    // answered (null when the app gave none), `selected` the chip picked to be
    // put somewhere without dragging, and `notice` why the last change did not stick.
    const state = { words: WORDS.en, values: null, driver: null, programs: "", running: undefined, selected: null, notice: null };
    const replies = new Map();
    let nextCall = 1;
    const parentWindow = window.parent;
    const byId = (id) => document.getElementById(id);
    // The frame is as tall as what it draws: measured from the content, never from
    // the document, whose height is at least the frame's and so could never shrink.
    let sentHeight = 0;
    const resize = () => {
        const height = Math.ceil(byId("root").getBoundingClientRect().height);
        if (height === sentHeight) return;
        sentHeight = height;
        parentWindow.postMessage({ type: "resize", height }, "*");
    };

    function drawScreen(values) {
        const screen = byId("screen");
        screen.replaceChildren();
        screen.setAttribute("aria-label", `${state.words.screen}: ${state.words.displays[values.display]}`);
        screen.style.opacity = values.display === "off" ? "0.35" : String(0.45 + (values.brightness / 100) * 0.55);
        if (values.display === "mixer") {
            KNOBS.forEach((key, index) => {
                const bar = document.createElement("div");
                bar.className = "bar";
                const percent = Math.round(SAMPLE_LEVELS[index] * 100);
                const value = document.createElement("div");
                value.className = "value";
                value.textContent = `${percent}%`;
                const level = document.createElement("div");
                level.className = "fill";
                level.style.height = `${Math.round(SAMPLE_LEVELS[index] * 70)}%`;
                const knob = document.createElement("div");
                knob.className = "knob";
                knob.textContent = fill(state.words.knob, { number: index + 1 });
                const name = document.createElement("div");
                name.className = "name";
                name.textContent = state.words.categories[values[key]];
                name.title = name.textContent;
                bar.append(value, level, knob, name);
                screen.append(bar);
            });
            return;
        }
        const note = document.createElement("p");
        note.className = "note";
        note.textContent = state.words[values.display === "call" ? "callNote" : values.display === "nowPlaying" ? "nowPlayingNote" : "offNote"];
        screen.append(note);
    }

    /** One call through the page to the app; resolves with its value, or null when it refused or failed. */
    function call(method, params) {
        const id = nextCall++;
        return new Promise((resolve) => {
            replies.set(id, resolve);
            parentWindow.postMessage({ type: "call", id, method, params }, "*");
        });
    }

    async function lookDriver() {
        const driver = readDriver(await call("driver.look"));
        // Asked after every settings message: only an answer that differs is drawn again.
        if (JSON.stringify(driver) === JSON.stringify(state.driver)) return;
        state.driver = driver;
        draw();
    }

    function drawDriver() {
        const words = state.words.driver;
        const sentence = driverSentence(state.driver);
        const reason = state.driver?.failure ?? null;
        const box = byId("driver");
        box.hidden = sentence === null && reason === null;
        if (box.hidden) return;
        const line = byId("driver-line");
        line.hidden = sentence === null;
        line.textContent = sentence ? words[sentence] : "";
        const failure = byId("driver-failure");
        failure.hidden = reason === null;
        failure.textContent = reason ? words.failed[reason] : "";
    }

    /** The running programs, asked again while the view is on screen; the app keeps the list for a few seconds. */
    async function lookPrograms() {
        const running = Programs.readPrograms(await call("programs.look"));
        // Asked every 2.5 s: the panel is rebuilt only when the list changed, so a
        // chip being dragged or picked is not replaced under the pointer (BUG-0375).
        if (state.running !== undefined && JSON.stringify(running) === JSON.stringify(state.running)) return;
        state.running = running;
        // Mid-drag the new list waits for the drop; the drop draws it.
        if (dragged !== null) return;
        drawPrograms();
        resize();
    }

    /** A change to the rules: drawn at once, written through settings.set, and put back when the app refuses it. */
    async function change(next) {
        if (!Programs.fits(next)) {
            state.notice = "full";
            drawPrograms();
            return;
        }
        const text = Programs.serializeRules(next);
        state.selected = null;
        state.notice = null;
        if (text === state.programs) {
            drawPrograms();
            return;
        }
        const before = state.programs;
        state.programs = text;
        drawPrograms();
        const saved = await call("settings.set", { key: "programs", value: text });
        if (saved === null) {
            if (state.programs === text) state.programs = before;
            state.notice = "failed";
            drawPrograms();
            return;
        }
        void lookPrograms();
    }

    /** Where a drop on a zone lands: the category, the knob's own list, the category the knob turns, or nowhere. */
    function zoneTarget(zone) {
        if (zone.type === "category") return zone;
        const turns = (state.values ?? DEFAULTS)[KNOBS[zone.index]];
        if (turns === "apps") return zone;
        return Programs.RULE_CATEGORIES.includes(turns) ? { type: "category", key: turns } : null;
    }

    /** A program put on a zone, dragged or chosen; one moved off a knob's own list leaves it. */
    function putOn(zone, item) {
        const target = zoneTarget(zone);
        if (!target || !item) return;
        let rules = Programs.parseRules(state.programs);
        if (item.from?.type === "knob" && !(target.type === "knob" && target.index === item.from.index)) rules = Programs.removeFromKnob(rules, item.name, item.from.index);
        rules = target.type === "knob" ? Programs.dropOnKnob(rules, item, target.index) : Programs.dropOnCategory(rules, item, target.key);
        void change(rules);
    }

    /** A program taken out of the zone it was shown in. */
    function takeOut(item) {
        if (!item?.from) return;
        const rules = Programs.parseRules(state.programs);
        void change(item.from.type === "knob" ? Programs.removeFromKnob(rules, item.name, item.from.index) : Programs.removeFromCategory(rules, item, item.from.key));
    }

    function sameItem(a, b) {
        return Boolean(a && b) && a.name === b.name && JSON.stringify(a.from) === JSON.stringify(b.from);
    }

    let dragged = null;

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    /** A program as a chip: its initial, its name (whole in the title), and whether it plays sound. */
    function chip(item) {
        const words = state.words.programs;
        const excluded = item.kind === "excluded";
        const row = element("li", excluded ? "program program-excluded" : "program");
        const button = element("button", "program-chip");
        button.type = "button";
        const badge = element("span", "program-badge", Programs.initial(item.name));
        badge.setAttribute("aria-hidden", "true");
        const dot = element("span", item.playing ? "program-sound program-playing" : "program-sound");
        dot.setAttribute("aria-hidden", "true");
        button.append(badge, element("span", "program-name", item.name), dot);
        if (excluded) {
            button.title = fill(words.restore, { name: item.name });
            button.addEventListener("click", () => {
                void change(Programs.restoreToCategory(Programs.parseRules(state.programs), item.name, item.from.key));
            });
        } else {
            button.title = [item.name, item.playing ? words.playing : words.silent, item.kind ? words[item.kind] : null].filter(Boolean).join(" - ");
            button.setAttribute("aria-pressed", sameItem(state.selected, item) ? "true" : "false");
            button.draggable = true;
            button.addEventListener("click", () => {
                state.selected = sameItem(state.selected, item) ? null : item;
                drawPrograms();
            });
            button.addEventListener("dragstart", (event) => {
                dragged = item;
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", item.name);
            });
            button.addEventListener("dragend", () => {
                const wasDragging = dragged !== null;
                dragged = null;
                // Dropped nowhere: draw what arrived while it was held.
                if (wasDragging) drawPrograms();
            });
        }
        button.setAttribute("aria-label", button.title);
        row.append(button);
        if (item.from && !excluded) {
            const remove = element("button", "program-remove", "x");
            remove.type = "button";
            remove.title = fill(words.remove, { name: item.name });
            remove.setAttribute("aria-label", remove.title);
            remove.addEventListener("click", () => takeOut(item));
            row.append(remove);
        }
        return row;
    }

    /** Lets a box take a dragged program: `accept` says whether this one may land, `land` what happens when it does. */
    function dropTarget(box, accept, land) {
        box.addEventListener("dragover", (event) => {
            if (!dragged || !accept(dragged)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            box.classList.add("zone-over");
        });
        box.addEventListener("dragleave", (event) => {
            if (!box.contains(event.relatedTarget)) box.classList.remove("zone-over");
        });
        box.addEventListener("drop", (event) => {
            box.classList.remove("zone-over");
            if (!dragged || !accept(dragged)) return;
            event.preventDefault();
            const item = dragged;
            dragged = null;
            land(item);
        });
    }

    function drawZone(zone, title, members, note) {
        const words = state.words.programs;
        const box = element("section", "zone");
        const head = element("div", "zone-head");
        const name = element("h3", "zone-title", title);
        name.title = title;
        head.append(name);
        const target = zoneTarget(zone);
        if (target) {
            const put = element("button", "zone-put", words.putHere);
            put.type = "button";
            put.disabled = state.selected === null;
            put.addEventListener("click", () => putOn(zone, state.selected));
            head.append(put);
            dropTarget(box, () => true, (item) => putOn(zone, item));
        }
        box.append(head);
        if (note) box.append(element("p", "caption zone-note", note));
        const list = element("ul", "program-list");
        for (const member of members) list.append(chip(member));
        if (members.length === 0 && target) list.append(element("li", "caption", words.empty));
        box.append(list);
        return box;
    }

    function drawPrograms() {
        const words = state.words.programs;
        byId("programs-title").textContent = words.title;
        byId("programs-hint").textContent = words.hint;
        const notice = byId("programs-notice");
        notice.hidden = state.notice === null;
        notice.textContent = state.notice ? words[state.notice] : "";

        const running = byId("programs-running");
        running.replaceChildren();
        running.setAttribute("aria-label", words.dropOut);
        running.title = words.dropOut;
        const list = state.running ?? [];
        for (const program of list) running.append(chip({ name: program.name, playing: program.playing, category: program.category, kind: null, from: null }));
        const empty = byId("programs-empty");
        if (state.running === null) empty.textContent = words.unavailable;
        else if (state.running === undefined) empty.textContent = "";
        else if (list.length === 0) empty.textContent = words.none;
        else empty.textContent = "";
        empty.hidden = empty.textContent === "";

        const rules = Programs.parseRules(state.programs);
        const values = state.values ?? DEFAULTS;
        const zones = byId("programs-zones");
        zones.replaceChildren();
        for (const category of Programs.RULE_CATEGORIES) {
            const from = { type: "category", key: category };
            const members = Programs.zoneMembers(rules, state.running, category).map((member) => ({ ...member, from, category: list.find((program) => Programs.appMatches(member.name, program.name))?.category ?? null }));
            zones.append(drawZone(from, state.words.categories[category], members, category === "games" ? words.gamesNote : null));
        }
        KNOBS.forEach((key, index) => {
            const zone = { type: "knob", index };
            const title = fill(words.knob, { number: index + 1 });
            if (values[key] === "apps") {
                const members = Programs.knobMembers(rules, state.running, index).map((member) => ({ ...member, kind: null, from: zone, category: null }));
                zones.append(drawZone(zone, `${title}: ${state.words.categories.apps}`, members, null));
            } else {
                zones.append(drawZone(zone, title, [], fill(words.turns, { what: state.words.categories[values[key]] ?? values[key] })));
            }
        });
    }

    function draw() {
        const values = state.values ?? DEFAULTS;
        drawDriver();
        byId("root").setAttribute("aria-busy", state.values === null ? "true" : "false");
        byId("screen-title").textContent = state.words.screenTitle;
        drawScreen(values);
        drawPrograms();
        byId("caption").textContent = values.display === "off" ? state.words.captionOff : fill(state.words.caption, { display: state.words.displays[values.display], brightness: values.brightness });
        resize();
    }

    window.addEventListener("message", (event) => {
        if (event.source !== parentWindow) return;
        const message = event.data;
        if (!message || typeof message !== "object") return;
        if (message.type === "reply") {
            const resolve = replies.get(message.id);
            if (!resolve) return;
            replies.delete(message.id);
            resolve(message.ok === true ? message.value : null);
        } else if (message.type === "hello") {
            const root = document.documentElement;
            for (const [name, value] of tokenEntries(message.tokens)) root.style.setProperty(name, value);
            root.dataset.theme = message.theme === "light" ? "light" : "dark";
            root.lang = typeof message.locale === "string" ? message.locale.slice(0, 35) : "en";
            state.words = wordsFor(message.locale);
            draw();
        } else if (message.type === "settings") {
            state.values = readValues(message.values);
            if (typeof message.values?.programs === "string") state.programs = message.values.programs;
            draw();
            // Settings come after ready and after every change, a driver change that did
            // not go through included, so the driver line is looked at again each time.
            void lookDriver();
        }
    });

    // The running list is where a program dragged out of a zone is dropped to take it out.
    dropTarget(byId("programs-running"), (item) => item.from !== null, takeOut);
    setInterval(() => {
        if (document.visibilityState === "visible") void lookPrograms();
    }, 2500);
    new ResizeObserver(resize).observe(byId("root"));
    draw();
    void lookPrograms();
    parentWindow.postMessage({ type: "ready" }, "*");
}
