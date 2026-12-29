"use strict";

// Knobs set to a Polaris device: the detents the controller reports are added
// up and sent through the app's `polaris.dial`, one request at a time per knob,
// so a fast spin is one command and never a queue of stale ones. The screen
// shows where the value is heading at once and goes back to the last confirmed
// one when Polaris refuses. The app reads which device a knob holds from the
// saved settings; this only names the setting.

/** Turns are gathered this long before they are sent, and sends are at least this far apart. */
const GAP_MS = 250;
/** A shown value older than this is read again, for changes made elsewhere. */
const STALE_MS = 15_000;
/** The most detents one request carries; the rest of a longer spin goes in the next. */
const MAX_TICKS = 10;
/** How long a failure stays on the settings page. */
const NOTE_MS = 15_000;
const DIAL_EVENT = /^device:(dial|dialpush):([1-4](?:@\d{1,2})?)(?::(-?\d{1,4}))?$/;

const WORDS = {
    "en-US": {
        outdated: "Update Polaris on this computer to control devices with a knob.",
        failed: "The device did not take the change.",
        unset: "Choose the device this knob controls."
    },
    "es-ES": {
        outdated: "Actualiza Polaris en este equipo para controlar aparatos con una rueda.",
        failed: "El aparato no aceptó el cambio.",
        unset: "Elige el aparato que controla esta rueda."
    }
};

/** A dial event the controller reported, or null for any other action id. */
function readDialEvent(id) {
    const match = DIAL_EVENT.exec(id);
    if (!match) return null;
    const push = match[1] === "dialpush";
    const ticks = push ? 0 : Number(match[3]);
    if (!push && (!Number.isInteger(ticks) || ticks === 0)) return null;
    return { slot: match[2], push, ticks };
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** A value as the screen's figure (0-100) and name show it. */
function faceOf(state, pending) {
    if (!state || typeof state.value !== "number") return { label: state?.name ?? "", value: null, degrees: false, off: false };
    const value = Math.round(clamp(state.value + pending * state.step, state.min, state.max) * 10) / 10;
    const degrees = state.unit === "°";
    const figure = degrees ? Math.round(value) : state.max > 0 ? Math.round((100 * value) / state.max) : 0;
    // The figure has no decimal point, sign or third digit: a temperature it
    // cannot show (a half degree, a freezer's -18) is said beside the name.
    const label = degrees && (!Number.isInteger(value) || value < 0 || value > 100) ? `${value}° ${state.name}` : state.name;
    return { label, value: clamp(figure, 0, 100), degrees, off: state.off === true };
}

/** What Polaris answered about one dial, or null when it is not a reading. */
function readReply(value) {
    if (!value || typeof value !== "object" || value.ok !== true) return null;
    const { min, max, step } = value;
    if (![min, max, step].every(Number.isFinite) || max <= min || step <= 0) return null;
    return {
        name: typeof value.name === "string" ? value.name.slice(0, 40) : "",
        value: Number.isFinite(value.value) ? value.value : null,
        min,
        max,
        step,
        unit: typeof value.unit === "string" ? value.unit : "",
        off: value.off === true
    };
}

/**
 * `values` answers the plugin's settings now, `page` the page shown (0 the
 * first), `show` draws the four knobs' faces, `call` reaches the app.
 */
function createDials({ call, values, page, show, locale = () => "en-US", now = Date.now, later = (fn, ms) => setTimeout(fn, ms), onNote = () => undefined }) {
    const slots = new Map();
    let note = null;
    let noteAt = -Infinity;

    const words = () => WORDS[/^es\b/i.test(locale()) ? "es-ES" : "en-US"];

    function say(text) {
        note = text;
        noteAt = now();
        onNote();
    }

    /** The setting slot each knob reads on the page shown, or null for a knob not on a device. */
    function shownSlots() {
        const settings = values();
        const index = page();
        return [1, 2, 3, 4].map((knob) => {
            const paged = index > 0 ? settings[`knob${knob}@${index + 1}`] : undefined;
            if (paged !== undefined && paged !== null) return paged === "polaris" ? `${knob}@${index + 1}` : null;
            return settings[`knob${knob}`] === "polaris" ? String(knob) : null;
        });
    }

    /** The device saved for a slot; a later page's knob with none of its own uses page 1's. */
    function targetOf(slot) {
        const settings = values();
        const own = settings[`dial${slot}`];
        const held = typeof own === "string" && own ? own : settings[`dial${slot.split("@")[0]}`];
        return typeof held === "string" ? held : "";
    }

    function entry(slot) {
        const target = targetOf(slot);
        let held = slots.get(slot);
        // Another device chosen for the knob: nothing read or turned for the old one applies.
        if (!held || held.target !== target) {
            held = { target, state: null, pending: 0, sent: 0, push: false, busy: false, readAt: -Infinity, sentAt: -Infinity, scheduled: false };
            slots.set(slot, held);
        }
        return held;
    }

    function draw() {
        show(
            shownSlots().map((slot) => {
                if (!slot) return null;
                const held = entry(slot);
                return faceOf(held.state, held.pending + held.sent);
            })
        );
    }

    function schedule(slot) {
        const held = entry(slot);
        if (held.scheduled || held.busy) return;
        held.scheduled = true;
        later(() => {
            held.scheduled = false;
            void send(slot);
        }, Math.max(0, held.sentAt + GAP_MS - now(), held.pending && !held.push ? GAP_MS : 0));
    }

    async function send(slot) {
        const held = entry(slot);
        if (held.busy) return;
        const push = held.push;
        const ticks = push ? 0 : clamp(held.pending, -MAX_TICKS, MAX_TICKS);
        held.push = false;
        held.pending -= ticks;
        held.sent = ticks;
        held.busy = true;
        held.sentAt = now();
        const reply = await call("polaris.dial", { setting: `dial${slot}`, ticks, ...(push ? { push: true } : {}) });
        held.busy = false;
        held.sent = 0;
        // The knob was given another device while this one was on its way.
        if (slots.get(slot) !== held) return;
        const read = reply.ok ? readReply(reply.value) : null;
        if (read) {
            held.state = read;
            held.readAt = now();
        } else {
            // Back to the last confirmed value: turns made on a guess that failed are dropped with it.
            held.pending = 0;
            held.push = false;
            held.readAt = now();
            const message = reply.ok && typeof reply.value?.message === "string" ? reply.value.message.slice(0, 200) : null;
            say(!reply.ok && reply.error === "unknown-method" ? words().outdated : message ?? words().failed);
        }
        draw();
        if (held.pending || held.push) schedule(slot);
    }

    return {
        /** A dial event from the controller; false for any other action id. */
        handle(id) {
            const event = readDialEvent(id);
            if (!event) return false;
            const held = entry(event.slot);
            if (!held.target) {
                say(words().unset);
                return true;
            }
            if (event.push) held.push = true;
            else held.pending += event.ticks;
            draw();
            schedule(event.slot);
            return true;
        },
        /** Draws what is known and reads what is missing or old, for the knobs shown now. */
        refresh() {
            const shown = shownSlots().filter(Boolean);
            if (shown.length === 0 && slots.size === 0) return;
            draw();
            for (const slot of shown) {
                const held = entry(slot);
                if (held.target && !held.busy && !held.scheduled && now() - held.readAt >= STALE_MS) void send(slot);
            }
        },
        /** The line for the knobs' settings group, or null. */
        note() {
            return note && now() - noteAt < NOTE_MS ? { group: "knobs", tone: "warn", text: note } : null;
        }
    };
}

module.exports = { createDials, readDialEvent, faceOf, GAP_MS, STALE_MS, MAX_TICKS };
