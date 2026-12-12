/**
 * Where a message receipt rides on the formats that are not plain text: each
 * webhook format a person reads shows the line, a script gets the bare token,
 * and a push keeps it beside what the device draws.
 */

import { describe, expect, it } from "vitest";
import { pushBody } from "@/lib/notifications/web-push";
import { bodyFor, type WebhookPayload } from "@/lib/notifications/webhook-sender";

const token = "T".repeat(87);
const payload: WebhookPayload = {
    event: "watch.alarm",
    level: "warning",
    title: "Disk almost full",
    body: "92% used",
    url: null,
    at: "2026-12-12T10:00:00.000Z",
    receipt: { token, line: `Receipt: ${token}` }
};

describe("a receipt on a webhook", () => {
    it("is a line in every format a person reads", () => {
        for (const format of ["discord", "slack", "teams"] as const) {
            expect(JSON.stringify(bodyFor(format, payload))).toContain(`Receipt: ${token}`);
        }
    });

    it("is the bare token for a script", () => {
        expect(bodyFor("generic", payload)).toMatchObject({
            receipt: token,
            title: "Disk almost full"
        });
    });

    it("is left out when there is none", () => {
        const { receipt: _none, ...plain } = payload;
        expect(bodyFor("generic", plain)).not.toHaveProperty("receipt");
        expect(JSON.stringify(bodyFor("discord", plain))).not.toContain("Receipt");
    });
});

describe("a receipt on a push", () => {
    it("travels with the notification and never in its visible text", () => {
        const sent = JSON.parse(
            pushBody({ title: "Disk almost full", body: "92% used", receipt: token })
        );
        expect(sent.receipt).toBe(token);
        expect(sent.body).toBe("92% used");
        expect(JSON.parse(pushBody({ title: "x" }))).not.toHaveProperty("receipt");
    });
});
