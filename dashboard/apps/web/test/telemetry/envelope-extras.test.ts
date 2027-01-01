/** Attachments and user feedback on an envelope, read by byte length. */

import * as core from "@polaris/core";
import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { eventKey, readFeedback } = await import("@/lib/telemetry/attachments");

function envelope(items: [Record<string, unknown>, Buffer][]): Buffer {
    const parts = [Buffer.from(`${JSON.stringify({ event_id: "a".repeat(32) })}\n`)];
    for (const [header, payload] of items) {
        parts.push(Buffer.from(`${JSON.stringify({ ...header, length: payload.length })}\n`), payload);
        parts.push(Buffer.from("\n"));
    }
    return Buffer.concat(parts);
}

describe("an envelope", () => {
    it("is not read forever: a body of nothing but line breaks costs nothing", () => {
        const from = performance.now();
        expect(core.parseEnvelope(Buffer.alloc(10 * 1024 * 1024, 10)).items).toEqual([]);
        const many = Array.from({ length: 5000 }, () => '{"type":"event"}\n{"message":"x"}').join("\n");
        expect(core.parseEnvelope(`{}\n${many}`).items).toHaveLength(200);
        expect(performance.now() - from).toBeLessThan(500);
    });

    it("keeps an attachment's bytes and reads what follows text that is not ASCII", () => {
        const file = Buffer.from([0, 10, 255, 10, 128]);
        const event = Buffer.from(JSON.stringify({ message: "fallo en la petición ñññ" }));
        const read = core.parseEnvelope(
            envelope([
                [{ type: "event" }, event],
                [{ type: "attachment", filename: "dump.bin" }, file],
                [{ type: "user_report" }, Buffer.from(JSON.stringify({ comments: "se cerró" }))]
            ])
        );
        expect(read.items.map((item) => item.type)).toEqual(["event", "attachment", "user_report"]);
        expect(Buffer.from(read.items[1]!.payload as Uint8Array).equals(file)).toBe(true);
        expect(read.items[2]!.payload).toEqual({ comments: "se cerró" });
    });
});

describe("feedback", () => {
    it("reads both shapes and drops one with nothing said", () => {
        const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        expect(
            readFeedback("feedback", {
                contexts: { feedback: { message: " broke ", contact_email: "a@example.com", associated_event_id: id } }
            })
        ).toEqual({ message: "broke", email: "a@example.com", name: "", eventId: eventKey(id) });
        expect(readFeedback("user_report", { event_id: "nope", comments: "x" })?.eventId).toBeNull();
        expect(readFeedback("user_report", { comments: "  " })).toBeNull();
    });
});
