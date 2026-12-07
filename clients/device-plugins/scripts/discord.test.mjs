// The Stream 100's Discord buttons: the local RPC through the app, and the
// keybind keys as the fallback while Discord is not connected.

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createDiscord, discordActionOf, keybindOf, discordNote } = require("../hercules-stream100/any/discord.cjs");

test("each device id names the action the app runs", () => {
    assert.deepEqual(discordActionOf("device:discord.mute"), { op: "mute", to: "toggle" });
    assert.deepEqual(discordActionOf("device:discord.deafen.off"), { op: "deafen", to: "off" });
    assert.deepEqual(discordActionOf("device:discord.ptt"), { op: "pushToTalk", active: true });
    assert.deepEqual(discordActionOf("device:discord.ptt.release"), { op: "pushToTalk", active: false });
    assert.deepEqual(discordActionOf("device:discord.join.199737254929760257"), { op: "join", channelId: "199737254929760257" });
    assert.deepEqual(discordActionOf("device:discord.sound.0.42"), { op: "sound", soundId: "42", guildId: "0" });
    for (const id of ["device:discord.join.x", "device:discord.sound.1", "device:discord.sound.1.2.3", "device:discord.", "call.mic", "device:stream.record"]) {
        assert.equal(discordActionOf(id), null, id);
    }
    assert.equal(keybindOf({ op: "mute", to: "toggle" }), "mute");
    assert.equal(keybindOf({ op: "mute", to: "on" }), null);
});

function harness(replies, withKeys = true) {
    const calls = [];
    const pressed = [];
    const pressKeys = withKeys ? (which) => (pressed.push(which), true) : null;
    const discord = createDiscord({
        call: async (method, params) => {
            calls.push({ method, params });
            return replies[method] ?? { ok: false, error: "unknown-method" };
        },
        pressKeys,
        log: () => undefined,
        now: () => 1_000_000
    });
    return { discord, calls, pressed };
}

test("a connected Discord runs the action and presses no key", async () => {
    const { discord, calls, pressed } = harness({ "discord.run": { ok: true, value: true } });
    assert.equal(await discord.run("device:discord.mute"), true);
    assert.deepEqual(calls, [{ method: "discord.run", params: { action: { op: "mute", to: "toggle" } } }]);
    assert.deepEqual(pressed, []);
});

test("not connected, the toggles fall back to the keybind keys and the rest do nothing", async () => {
    const { discord, pressed } = harness({ "discord.run": { ok: true, value: false } });
    assert.equal(await discord.run("device:discord.deafen"), true);
    assert.equal(await discord.run("device:discord.mute.on"), false);
    assert.equal(await discord.run("device:discord.leave"), false);
    assert.deepEqual(pressed, ["deafen"]);
});

test("an app older than discord.run falls back too, and the page says to update", async () => {
    const { discord, pressed } = harness({});
    assert.equal(await discord.run("device:discord.mute"), true);
    assert.deepEqual(pressed, ["mute"]);
    assert.match(discord.note({ button1: "device:discord.mute" }, "en-US").text, /update Polaris for desktop/);
});

test("a module without the fallback export presses nothing", async () => {
    const { discord } = harness({ "discord.run": { ok: true, value: false } }, false);
    assert.equal(await discord.run("device:discord.mute"), false);
});

test("the note follows the connection, only while a control holds a Discord action", async () => {
    const { discord } = harness({ "discord.state": { ok: true, value: { state: "connected" } } });
    assert.equal(await discord.look({ button1: "call.mic" }), false);
    assert.equal(discord.note({ button1: "call.mic" }, "en-US"), null);
    assert.equal(await discord.look({ button2: "device:discord.mute" }), true);
    assert.deepEqual(discord.note({ button2: "device:discord.mute" }, "es-ES"), { group: "buttons", ...discordNote("connected", "es-ES") });
    // Not looked at again until STATE_EVERY_MS has passed.
    assert.equal(await discord.look({ button2: "device:discord.mute" }), false);
});

test("every note fits the page's line and reads in both languages", () => {
    for (const mode of ["connected", "waiting", "off", "old"]) {
        const en = discordNote(mode, "en-US").text;
        const es = discordNote(mode, "es-ES").text;
        assert.ok(en.length <= 200 && es.length <= 200, mode);
        assert.notEqual(en, es, mode);
        // Similar length in both languages, as the app's own copy keeps it.
        assert.ok(es.length <= en.length * 1.4 && en.length <= es.length * 1.4, `${mode}: ${en} / ${es}`);
    }
});
