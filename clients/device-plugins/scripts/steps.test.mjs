// What a Stream 100 control runs: an ordered list of steps (steps.cjs), read from
// the old single action too, and run by the plugin one step after the other.

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const steps = require("../hercules-stream100/any/steps.cjs");
const entry = require("../hercules-stream100/any/main.cjs");

test("an old single action reads as a list of one, and nothing as an empty list", () => {
    assert.deepEqual(steps.readSteps("device:discord.mute"), [{ action: "device:discord.mute" }]);
    assert.deepEqual(steps.readSteps(null), []);
    assert.deepEqual(steps.readSteps(""), []);
    assert.deepEqual(steps.readSteps(undefined), []);
    assert.deepEqual(steps.readSteps(42), []);
});

test("a list keeps its order and drops only the damaged entries", () => {
    const read = steps.readSteps([{ action: "call.mic" }, { action: 7 }, null, { action: "device:discord.mute", delay: 250 }, { action: "call.deafen", delay: -5 }, { action: "x".repeat(65) }]);
    assert.deepEqual(read, [{ action: "call.mic" }, { action: "device:discord.mute", delay: 250 }, { action: "call.deafen" }]);
    assert.equal(steps.readSteps(Array.from({ length: 20 }, () => ({ action: "call.mic" }))).length, steps.MAX_STEPS);
    assert.equal(steps.readSteps([{ action: "call.mic", delay: 10 ** 9 }])[0].delay, steps.MAX_DELAY_MS);
});

test("the controller is told one action for one step and one id for a list, on any page", () => {
    const told = steps.nativeValues({
        button1: [{ action: "call.mic" }],
        button2: [{ action: "call.mic" }, { action: "device:discord.mute" }],
        "button3@2": [{ action: "call.mic", delay: 100 }],
        hold1: null,
        press1: "device:muteAll",
        knob1: "calls",
        display: "call"
    });
    assert.deepEqual(told, { button1: "call.mic", button2: "custom:stack.button2", "button3@2": "custom:stack.button3@2", hold1: null, press1: "device:muteAll", knob1: "calls", display: "call" });
    assert.equal(steps.stackKeyOf("custom:stack.button2"), "button2");
    assert.equal(steps.stackKeyOf("custom:stack.nonsense"), null);
    assert.equal(steps.stackKeyOf("custom:obs"), null);
});

test("a list is named by its first action and how many follow, or by its count", () => {
    const values = { button1: [{ action: "custom:obs" }, { action: "call.mic" }, { action: "call.deafen" }], button2: [{ action: "call.mic" }, { action: "call.deafen" }], button3: "call.mic" };
    assert.deepEqual(steps.stackNames(values, { "custom:obs": "Start stream" }, "en-US"), { "custom:stack.button1": "Start stream +2", "custom:stack.button2": "2 actions" });
    assert.deepEqual(steps.stackNames(values, {}, "es-ES"), { "custom:stack.button1": "3 acciones", "custom:stack.button2": "2 acciones" });
});

test("a Discord, stream or app action in any step counts as held", () => {
    assert.deepEqual(steps.heldActions({ button1: [{ action: "call.mic" }, { action: "device:discord.mute" }], hold2: "device:stream.record", knob1: "device:x" }), ["call.mic", "device:discord.mute", "device:stream.record"]);
    assert.equal(entry.holdsOwnAction({ button1: [{ action: "call.mic" }, { action: "custom:obs" }] }), true);
    assert.equal(entry.holdsOwnAction({ button1: [{ action: "call.mic" }] }), false);
    assert.equal(entry.holdsOwnAction({ button1: "launcher:system:lock" }), true);
});

test("steps run in order, each awaited and each delay waited, and a failing step does not stop the rest", async () => {
    const log = [];
    const sleep = async (ms) => void log.push(`wait ${ms}`);
    const run = async (action) => {
        log.push(`start ${action}`);
        await new Promise((done) => setImmediate(done));
        log.push(`end ${action}`);
        if (action === "bad") throw new Error("nope");
        return action !== "refused";
    };
    const heard = [];
    const failures = await steps.runSteps([{ action: "a" }, { action: "bad", delay: 300 }, { action: "refused" }, { action: "c", delay: 50 }], run, sleep, (step, index) => heard.push([step.action, index]));
    assert.equal(failures, 2);
    assert.deepEqual(log, ["start a", "end a", "wait 300", "start bad", "end bad", "start refused", "end refused", "wait 50", "start c", "end c"]);
    assert.deepEqual(heard, [["bad", 1], ["refused", 2]]);
    assert.equal(steps.failureNote("button1", 0, 3, "en-US"), null);
    assert.deepEqual(steps.failureNote("hold2", 2, 4, "en-US"), { tone: "warn", text: "Hold button 2: 2 of 4 actions did not run. The rest did." });
    assert.match(steps.failureNote("press3", 1, 2, "es-ES").text, /^Pulsar rueda 3: 1 de 2 acciones/);
    assert.equal(steps.failureNote("button1", 3, 3, "en-US").text, "Button 1: none of the 3 actions ran.");
    assert.equal(steps.failureNote("button1", 1, 1, "en-US").text, "Button 1: the action did not run.");
    assert.equal(steps.failureNote("press3", 2, 2, "es-ES").text, "Pulsar rueda 3: ninguna de las 2 acciones se ejecutó.");
    assert.equal(steps.failureNote("press3", 1, 1, "es-ES").text, "Pulsar rueda 3: la acción no se ejecutó.");
});

/** The plugin's process with a scripted controller: the host answers each call by `answer`, and a press reports `pressed`. */
function press(values, pressed, answer) {
    const sent = [];
    const waits = [];
    let listener = () => {};
    const port = {
        postMessage(message) {
            sent.push(message);
            if (message.type === "call") queueMicrotask(() => listener({ data: { type: "reply", id: message.id, ...answer(message.method, message.params) } }));
        },
        on: (_, next) => (listener = next)
    };
    let reads = [{ report: Uint8Array.of(1) }];
    const native = {
        Reader: class {
            next() {
                const read = reads.shift();
                return read ? Promise.resolve(read) : new Promise(() => {});
            }
            close() {}
        },
        Controller: class {
            feed() {
                const out = pressed;
                pressed = [];
                return out;
            }
            setSettings() {}
            reset() {}
            setLocale() {}
            setCall() {}
            setNowPlaying() {}
            setGames() {}
            setActionNames() {}
            setLocked() {}
        },
        nowPlaying: async () => "null",
        settingsFromPlugin: (json) => json,
        latestScreenJson: () => JSON.stringify({ knobs: [] }),
        ownershipJson: () => JSON.stringify({ observed: {}, ownership: { state: "herculesSdk" } })
    };
    entry.run({ port, native, now: () => 1_000, sleep: async (ms) => void waits.push(ms), every: () => null, stopEvery: () => undefined, exit: () => undefined });
    listener({ data: { type: "start", id: "hercules-stream100", version: "0.1.0", permissions: ["polaris-actions"], devices: [], settings: values, live: true, locale: "en-US" } });
    return { sent, waits };
}

const settle = async () => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise((done) => setImmediate(done));
};

test("pressing a button with two actions runs both in order, and Polaris still runs when the first cannot", async () => {
    const run = press(
        { button1: [{ action: "device:discord.mute" }, { action: "call.mic", delay: 250 }] },
        ["custom:stack.button1"],
        (method) => (method === "discord.run" ? { ok: false, error: "unknown-method" } : { ok: true, value: true })
    );
    await settle();
    const calls = run.sent.filter((message) => message.type === "call" && (message.method === "discord.run" || message.method === "polaris.action"));
    assert.deepEqual(calls.map((message) => [message.method, message.params]), [["discord.run", { action: { op: "mute", to: "toggle" } }], ["polaris.action", { action: "call.mic" }]]);
    assert.deepEqual(run.waits, [250]);
    const states = run.sent.filter((message) => message.type === "state");
    assert.ok(states.some((state) => state.notes.some((note) => note.group === "buttons" && /1 of 2 actions did not run/.test(note.text))), "the page says one did not run");
});

test("a button with one action runs as it always did, from the old text or a list of one", async () => {
    for (const held of ["call.mic", [{ action: "call.mic" }]]) {
        const run = press({ button1: held }, ["call.mic"], () => ({ ok: true, value: true }));
        await settle();
        assert.deepEqual(run.sent.filter((message) => message.type === "call" && message.method === "polaris.action").map((message) => message.params), [{ action: "call.mic" }]);
        assert.deepEqual(run.waits, []);
    }
});

test("holding a button runs its own list", async () => {
    const run = press(
        { button1: "call.mic", hold1: [{ action: "call.deafen" }, { action: "call.camera" }] },
        ["custom:stack.hold1"],
        () => ({ ok: true, value: true })
    );
    await settle();
    assert.deepEqual(run.sent.filter((message) => message.type === "call" && message.method === "polaris.action").map((message) => message.params.action), ["call.deafen", "call.camera"]);
});

test("only push to talk and hold to mute last while held, so a list refuses them", () => {
    for (const action of ["device:discord.ptt", "device:hold1", "device:hold4"]) assert.equal(steps.isHeld(action), true, action);
    for (const action of ["device:discord.mute", "device:hold5", "device:media.playPause", "device:page.next", "call.mic", "device:discord.ptt.release"]) assert.equal(steps.isHeld(action), false, action);
});
