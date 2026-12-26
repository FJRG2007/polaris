/** Collecting presses, running them at once, and saying how each went. */

import { describe, expect, it } from "vitest";
import { createBatch } from "@polaris-app/places/src/lib/press-batch";
import * as selection from "@polaris-app/places/src/lib/quick-selection";
import type { DeviceView } from "@polaris-app/places/src/lib/device-kinds";

const device = (id: string) => ({ id, name: id }) as DeviceView;
const press = (id: string, action: selection.QuickPress["action"]) => ({
    device: device(id),
    action
});
const toggle = (state: selection.Selection, one: selection.QuickPress, held = false) =>
    selection.selectionReducer(state, { type: "toggle", press: one, held });

describe("the selection", () => {
    it("adds, removes on a second press and replaces the opposite one", () => {
        let state = toggle(selection.EMPTY_SELECTION, press("a", "turn-on"));
        state = toggle(state, press("b", "turn-on"));
        state = toggle(state, press("a", "turn-off"));
        expect(state.presses.map((one) => `${one.device.id}:${one.action}`)).toEqual([
            "a:turn-off",
            "b:turn-on"
        ]);
        state = toggle(state, press("a", "turn-off"));
        expect(state.presses).toHaveLength(1);
    });

    it("keeps tapping after a long press until it is empty or cleared", () => {
        const held = toggle(selection.EMPTY_SELECTION, press("a", "turn-on"), true);
        expect(held.tapping).toBe(true);
        expect(toggle(held, press("b", "turn-on")).tapping).toBe(true);
        expect(toggle(held, press("a", "turn-on"))).toEqual(selection.EMPTY_SELECTION);
        expect(selection.selectionReducer(held, { type: "clear" })).toEqual(
            selection.EMPTY_SELECTION
        );
    });
});

describe("running them", () => {
    it("starts all before any answers, and keeps each result", async () => {
        const started: string[] = [];
        let release = () => undefined as void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const running = selection.runPresses(
            [press("a", "turn-on"), press("b", "turn-on")],
            async (one) => {
                started.push(one.device.id);
                await gate;
                if (one.device.id === "b") throw new Error("Not answering");
            }
        );
        expect(started).toEqual(["a", "b"]);
        release();
        const results = await running;
        expect(results.map((one) => one.error)).toEqual([undefined, "Not answering"]);
    });

    it("sends presses asked for together as one call", async () => {
        const calls: string[][] = [];
        const send = createBatch(async (batch: string[]) => {
            calls.push(batch);
            return batch.map((one) => `${one}!`);
        });
        expect(await Promise.all([send("a"), send("b")])).toEqual(["a!", "b!"]);
        expect(calls).toEqual([["a", "b"]]);
    });

    it("fails every press of a call that did not get through", async () => {
        const send = createBatch(async () => {
            throw new Error("offline");
        });
        const results = await Promise.allSettled([send("a"), send("b")]);
        expect(results.map((one) => one.status)).toEqual(["rejected", "rejected"]);
    });
});
