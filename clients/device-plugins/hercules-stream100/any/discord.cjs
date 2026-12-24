/**
 * The Stream 100's Discord buttons (docs/discord-local-rpc.md): each is run by
 * the app through Discord's local RPC (`discord.run`), with the Discord
 * application the person connected in Polaris. While none is connected, or
 * with an app older than `discord.run`, the mute and deafen toggles press the
 * keys of Discord's own "Toggle Mute" and "Toggle Deafen" keybinds instead
 * (the native module's `pressDiscordKeys`); the rest have no keybind and do
 * nothing. The settings page says which of the two is in use, under the
 * buttons group.
 */

"use strict";

const { heldActions } = require("./steps.cjs");

const PREFIX = "device:discord.";
/** How often the connection is looked at while a control holds a Discord action. */
const STATE_EVERY_MS = 10_000;
const ID = /^\d{1,20}$/;

/** The `discord.run` action a `device:discord.*` id names, or null. */
function discordActionOf(id) {
    if (typeof id !== "string" || !id.startsWith(PREFIX)) return null;
    const rest = id.slice(PREFIX.length);
    switch (rest) {
        case "mute":
            return { op: "mute", to: "toggle" };
        case "mute.on":
            return { op: "mute", to: "on" };
        case "mute.off":
            return { op: "mute", to: "off" };
        case "deafen":
            return { op: "deafen", to: "toggle" };
        case "deafen.on":
            return { op: "deafen", to: "on" };
        case "deafen.off":
            return { op: "deafen", to: "off" };
        case "ptt":
            return { op: "pushToTalk", active: true };
        case "ptt.release":
            return { op: "pushToTalk", active: false };
        case "leave":
            return { op: "leave" };
    }
    if (rest.startsWith("join.") && ID.test(rest.slice(5))) return { op: "join", channelId: rest.slice(5) };
    if (rest.startsWith("sound.")) {
        const [guildId, soundId, extra] = rest.slice(6).split(".");
        if (extra === undefined && ID.test(guildId ?? "") && ID.test(soundId ?? "")) return { op: "sound", soundId, guildId };
    }
    return null;
}

/** The keybind a fallback can press for `action`: only the two toggles have one. */
function keybindOf(action) {
    return action && action.to === "toggle" && (action.op === "mute" || action.op === "deafen") ? action.op : null;
}

/** Whether any control holds a Discord action, so the connection is worth watching. */
function holdsDiscord(values) {
    return heldActions(values).some((action) => action.startsWith(PREFIX));
}

/** The line under the buttons group: how Discord's buttons run now, in `locale`'s words. */
function discordNote(mode, locale) {
    const spanish = /^es\b/i.test(locale);
    switch (mode) {
        case "connected":
            return { tone: "ok", text: spanish ? "Discord conectado: los botones de Discord van directos a Discord." : "Discord connected: the Discord buttons go straight to Discord." };
        case "waiting":
            return { tone: "busy", text: spanish ? "Discord no responde: silenciar y ensordecer pulsan los atajos de teclado." : "Discord is not answering: mute and deafen press the keyboard shortcuts." };
        case "off":
            return { tone: "warn", text: spanish ? "Atajos de teclado: conecta Discord en esta página para el resto de acciones." : "Keyboard shortcuts: connect Discord on this page for the other actions." };
        default:
            return { tone: "warn", text: spanish ? "Atajos de teclado: actualiza Polaris para escritorio para conectar Discord." : "Keyboard shortcuts: update Polaris for desktop to connect Discord." };
    }
}

/**
 * The Discord buttons of one plugin run: `call` is the plugin's host call,
 * `pressKeys` the native fallback (absent on a module older than it).
 */
function createDiscord({ call, pressKeys, log, now = Date.now }) {
    let mode = null;
    let stateAt = -Infinity;

    async function run(id) {
        const action = discordActionOf(id);
        if (!action) return false;
        const reply = await call("discord.run", { action });
        if (reply.ok && reply.value === true) {
            mode = "connected";
            return true;
        }
        if (!reply.ok && reply.error === "unknown-method") mode = "old";
        const keybind = keybindOf(action);
        if (keybind && typeof pressKeys === "function") return pressKeys(keybind) === true;
        if (!keybind && action.op !== "pushToTalk") log("warn", `Discord is not connected, so ${id} did nothing`);
        return false;
    }

    /**
     * Looks at the connection every STATE_EVERY_MS while `values` hold a
     * Discord action: a promise of whether the note changed, or false at once
     * when there is nothing to look at (so the rest of a watch is not delayed).
     */
    function look(values) {
        if (!holdsDiscord(values) || now() - stateAt < STATE_EVERY_MS) return false;
        stateAt = now();
        return call("discord.state").then((reply) => {
            const next = reply.ok ? (reply.value?.state === "connected" ? "connected" : reply.value?.state === "off" || !reply.value ? "off" : "waiting") : "old";
            const changed = next !== mode;
            mode = next;
            return changed;
        });
    }

    /** The note for the page, or null while no control holds a Discord action. */
    function note(values, locale) {
        return holdsDiscord(values) && mode ? { group: "buttons", ...discordNote(mode, locale) } : null;
    }

    return { run, look, note };
}

module.exports = { PREFIX, discordActionOf, keybindOf, holdsDiscord, discordNote, createDiscord };
