/** A controller's pointer and keys, batched per frame and always let go of. */

import { describe, expect, it } from "vitest";
import {
    createSupportInputQueue,
    readSupportEndReason,
    supportInputBatchSchema,
    supportKey,
    supportPointerButton,
    supportWheelNotches,
    type SupportInputEvent
} from "../src/support-protocol";

function queue() {
    const sent: SupportInputEvent[][] = [];
    let run: (() => void) | null = null;
    const input = createSupportInputQueue(
        (events) => void sent.push([...events]),
        (next) => {
            run = next;
            return () => {
                run = null;
            };
        }
    );
    return {
        sent,
        input,
        frame() {
            const next = run;
            run = null;
            next?.();
        }
    };
}

describe("the input queue", () => {
    it("sends one batch per frame, with only the last position of a burst", () => {
        const h = queue();
        h.input.move(0.1, 0.1);
        h.input.move(0.2, 0.2);
        h.input.button(0, true);
        h.input.move(0.3, 0.3);
        expect(h.sent).toEqual([]);
        h.frame();
        expect(h.sent).toEqual([
            [
                { t: "move", x: 0.2, y: 0.2 },
                { t: "button", b: 0, down: true },
                { t: "move", x: 0.3, y: 0.3 }
            ]
        ]);
        h.frame();
        expect(h.sent).toHaveLength(1);
    });

    it("sends a key again while held only when it moves or deletes", () => {
        const h = queue();
        h.input.key("KeyA", true);
        h.input.key("KeyA", true, true);
        h.input.key("ArrowUp", true);
        h.input.key("ArrowUp", true, true);
        h.frame();
        expect(h.sent[0]!.map((event) => event.t === "key" && event.code)).toEqual([
            "KeyA",
            "ArrowUp",
            "ArrowUp"
        ]);
    });

    it("lets go of what is held, once, without waiting for a frame", () => {
        const h = queue();
        h.input.button(2, true);
        h.input.key("ShiftLeft", true);
        h.input.release();
        expect(h.sent.flat().slice(2)).toEqual([
            { t: "button", b: 2, down: false },
            { t: "key", code: "ShiftLeft", down: false }
        ]);
        const before = h.sent.length;
        h.input.button(2, false);
        h.input.key("ShiftLeft", false);
        h.input.release();
        h.frame();
        expect(h.sent).toHaveLength(before);
    });

    it("never sends a batch the other end refuses", () => {
        const h = queue();
        for (let at = 0; at < 100; at += 1) h.input.key(`Key${at}`, true);
        h.input.wheel(0, 0);
        h.input.release();
        expect(h.sent.flat()).toHaveLength(200);
        for (const batch of h.sent)
            expect(supportInputBatchSchema.safeParse(batch).success).toBe(true);
    });
});

describe("the mapping", () => {
    it("counts wheel movement in notches", () => {
        expect(supportWheelNotches(120, 0)).toBe(1);
        expect(supportWheelNotches(-360, 0)).toBe(-3);
        expect(supportWheelNotches(3, 1)).toBe(1);
        expect(supportWheelNotches(1, 0)).toBe(0);
        expect(supportWheelNotches(1e9, 0)).toBe(20);
    });

    it("knows the keys, buttons and end reasons it can pass on", () => {
        expect(supportKey("KeyA")).toBe("KeyA");
        expect(supportKey("")).toBeNull();
        expect(supportPointerButton(1)).toBe(1);
        expect(supportPointerButton(3)).toBeNull();
        expect(readSupportEndReason("revoked")).toBe("revoked");
        for (const other of ["replaced", "going away", "", undefined])
            expect(readSupportEndReason(other)).toBeNull();
    });
});
