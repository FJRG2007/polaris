// node --test clients/device-plugins/scripts/dials.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createDials, readDialEvent, faceOf } = require("../hercules-stream100/any/dials.cjs");

const reading = (value) => ({ ok: true, name: "Living room", value, min: 16, max: 30, step: 0.5, unit: "\u00b0", off: false });

function setup(answer) {
    const sent = [];
    const shown = [];
    const timers = [];
    let at = 100_000;
    const settings = { knob1: "polaris", dial1: "places.climate:deviceId=a" };
    const dials = createDials({
        call: (method, params) => {
            sent.push({ method, ...params });
            return new Promise((resolve) => resolve(answer(params)));
        },
        values: () => settings,
        page: () => 0,
        show: (faces) => shown.push(faces[0]),
        now: () => at,
        later: (fn) => timers.push(fn)
    });
    const run = async () => {
        at += 1_000;
        for (const fn of timers.splice(0)) fn();
        await new Promise((resolve) => setImmediate(resolve));
    };
    return { dials, sent, shown, settings, run };
}

test("reads the controller's dial events and nothing else", () => {
    assert.deepEqual(readDialEvent("device:dial:2@3:-4"), { slot: "2@3", push: false, ticks: -4 });
    assert.deepEqual(readDialEvent("device:dialpush:1"), { slot: "1", push: true, ticks: 0 });
    assert.equal(readDialEvent("device:muteAll"), null);
    assert.equal(readDialEvent("device:dial:1:0"), null);
});

test("a fast spin is one request with the sum of its detents", async () => {
    const { dials, sent, run } = setup(() => ({ ok: true, value: reading(23) }));
    for (let tick = 0; tick < 6; tick += 1) dials.handle("device:dial:1:1");
    await run();
    assert.deepEqual(sent, [{ method: "polaris.dial", setting: "dial1", ticks: 6 }]);
});

test("the screen shows the guess at once and goes back when Polaris refuses", async () => {
    let refuse = false;
    const { dials, shown, run } = setup(() => ({ ok: true, value: refuse ? { ok: false, message: "No." } : reading(22) }));
    dials.refresh();
    await run();
    assert.equal(shown.at(-1).value, 22);
    refuse = true;
    dials.handle("device:dial:1:4");
    assert.equal(shown.at(-1).value, 24);
    await run();
    assert.equal(shown.at(-1).value, 22);
    assert.deepEqual(dials.note(), { group: "knobs", tone: "warn", text: "No." });
});

test("an app that cannot turn knobs says to update it", async () => {
    const { dials, run } = setup(() => ({ ok: false, error: "unknown-method" }));
    dials.handle("device:dial:1:1");
    await run();
    assert.match(dials.note().text, /Update Polaris/);
});

test("a knob with no device chosen sends nothing", async () => {
    const { dials, sent, settings, run } = setup(() => ({ ok: true, value: reading(20) }));
    settings.dial1 = "";
    dials.handle("device:dialpush:1");
    await run();
    assert.equal(sent.length, 0);
});

test("a half degree is said beside the name, and a volume is a share of its range", () => {
    assert.deepEqual(faceOf({ name: "AC", value: 22, min: 16, max: 30, step: 0.5, unit: "\u00b0", off: false }, 1), { label: "22.5\u00b0 AC", value: 23, degrees: true, off: false });
    assert.equal(faceOf({ name: "TV", value: 20, min: 0, max: 50, step: 1, unit: "", off: false }, 0).value, 40);
});

test("a temperature the figure cannot show is said beside the name", () => {
    const freezer = { name: "Freezer", value: -18, min: -24, max: -16, step: 1, unit: "\u00b0", off: false };
    assert.equal(faceOf(freezer, 0).label, "-18\u00b0 Freezer");
    assert.equal(faceOf({ ...freezer, value: 180, min: 30, max: 250 }, 0).label, "180\u00b0 Freezer");
    assert.equal(faceOf({ ...freezer, value: 21, min: 16, max: 30 }, 0).label, "Freezer");
});
