/**
 * What "Run test" starts a trigger with: the pinned sample first, then the
 * last real firing, then the example the trigger's node declares, then a bare
 * test mark - and the editable text only starts a run when it is a JSON object
 * that fits.
 */

import { describe, expect, it } from "vitest";
import { TRIGGER_SAMPLES, eventSample } from "@/lib/automations/nodes/trigger-samples";
import { parseTestData, pinnedCause, resolveTestInput } from "@/lib/automations/test-input";

describe("the sample fallback order", () => {
    const sample = { kind: "webhook", body: { a: 1 } };
    const lastFiring = { kind: "webhook", body: { real: true } };

    it("prefers the pinned sample over everything", () => {
        expect(resolveTestInput({ pinned: { pinned: 1 }, lastFiring, sample })).toEqual({
            source: "pinned",
            data: { pinned: 1 }
        });
    });

    it("keeps a pinned value that is not an object under `value`", () => {
        expect(resolveTestInput({ pinned: "text", lastFiring, sample })).toEqual({
            source: "pinned",
            data: { value: "text" }
        });
        expect(pinnedCause(null)).toEqual({ value: null });
        expect(pinnedCause([1])).toEqual({ value: [1] });
    });

    it("uses the last real firing when nothing is pinned", () => {
        expect(resolveTestInput({ lastFiring, sample })).toEqual({
            source: "lastRun",
            data: lastFiring
        });
    });

    it("falls to the declared sample when there was never a real firing", () => {
        expect(resolveTestInput({ lastFiring: null, sample })).toEqual({
            source: "sample",
            data: sample
        });
        // An empty or non-object cause is no firing worth reusing.
        expect(resolveTestInput({ lastFiring: {}, sample }).source).toBe("sample");
        expect(resolveTestInput({ lastFiring: "x", sample }).source).toBe("sample");
    });

    it("starts a bare test when nothing is known", () => {
        expect(resolveTestInput({})).toEqual({ source: "bare", data: { kind: "test" } });
    });

    it("hands out copies, never the declared sample itself", () => {
        expect(resolveTestInput({ sample }).data).not.toBe(sample);
    });
});

describe("the declared trigger samples", () => {
    type Draw = (config: unknown) => Record<string, unknown>;

    it("gives the common core triggers an example of their data", () => {
        for (const type of ["core.manual", "core.schedule", "core.webhook", "core.called"])
            expect(TRIGGER_SAMPLES[type], type).toMatchObject({ kind: expect.any(String) });
        expect(TRIGGER_SAMPLES["core.webhook"]).toMatchObject({ method: "POST", body: {} });
    });

    it("draws an event's sample from its name and fields", () => {
        const draw = TRIGGER_SAMPLES["core.onEvent"] as Draw;
        const created = draw({ name: "task.created" });
        expect(created).toMatchObject({ kind: "event", name: "task.created" });
        expect(Object.keys(created.payload as object).sort()).toEqual(
            ["actorId", "listId", "name", "spaceId", "taskId"].sort()
        );
        expect(eventSample("automation.finished").payload).toMatchObject({
            outcome: "succeeded"
        });
        expect(draw({})).toMatchObject({ kind: "event", name: "" });
    });

    it("draws a connectivity sample by the event the trigger waits for", () => {
        const draw = TRIGGER_SAMPLES["core.connectivity"] as Draw;
        expect(draw({ event: "down" })).toMatchObject({ event: "down", kind: "line" });
        expect(draw({ event: "up" })).toMatchObject({
            event: "up",
            durationSeconds: 300,
            duration: "5 minutes"
        });
        expect(draw({ event: "ipChanged" })).toMatchObject({
            previous: "203.0.113.10",
            current: "203.0.113.11"
        });
        expect(draw({ event: "unreachable" })).toMatchObject({
            event: "unreachable",
            publicIp: "203.0.113.10"
        });
        expect(draw({})).toMatchObject({ event: "down" });
    });

    it("gives an alert trigger the fields the alert's firing carries", () => {
        expect(Object.keys(TRIGGER_SAMPLES["core.alertIn"] as object).sort()).toEqual(
            [
                "actions",
                "at",
                "click",
                "dedupKey",
                "markdown",
                "message",
                "priority",
                "source",
                "tags",
                "title"
            ].sort()
        );
    });

    it("draws a threshold's sample from its settings", () => {
        const draw = TRIGGER_SAMPLES["core.threshold"] as Draw;
        expect(draw({ value: 80, comparator: "above" })).toMatchObject({
            kind: "threshold",
            threshold: 80,
            value: 81
        });
    });
});

describe("the editable test data", () => {
    it("accepts a JSON object", () => {
        expect(parseTestData('{"a":1}', 100)).toEqual({ ok: true, data: { a: 1 } });
    });

    it("refuses what is not JSON, not an object, or too large", () => {
        expect(parseTestData("{", 100)).toEqual({ ok: false, reason: "invalid" });
        expect(parseTestData("[1]", 100)).toEqual({ ok: false, reason: "notObject" });
        expect(parseTestData("null", 100)).toEqual({ ok: false, reason: "notObject" });
        expect(parseTestData(`{"a":"${"x".repeat(200)}"}`, 100)).toEqual({
            ok: false,
            reason: "tooLarge"
        });
    });
});
