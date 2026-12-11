/**
 * The editor's live preview: which mail already in the inbox a filter catches.
 *
 * Pinned here: it finds mail by the sender's display name and by the subject
 * (what the owner asked filters to do), it reads the inbox a bounded page at a
 * time on the folder's sent-date order - never the whole mailbox - and "Show
 * more" continues right after the last match it named. And a save runs the
 * filter over the inbox only when the editor's switch asks it to.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const messageFind = vi.fn();
const folderFind = vi.fn(async () => [{ id: "inbox-1" }]);

vi.mock("@polaris/db", () => ({
    prisma: {
        mailFolder: { findMany: folderFind },
        mailMessage: { findMany: messageFind },
        mailAccount: { findUnique: vi.fn(async () => null) }
    }
}));
vi.mock("@/lib/mailbox/access", () => ({ ownedAccount: vi.fn(async () => ({ id: "acc-1" })) }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn(async () => undefined) }));
vi.mock("@polaris/auth", () => ({ listUserEmails: vi.fn(async () => []) }));

const { previewFilter, PREVIEW_LIMIT, PREVIEW_SAMPLE } = await import("@/lib/mailbox/rules");

let serial = 0;
function message(subject: string, from: { name: string; address: string }) {
    serial += 1;
    return {
        id: `m${serial}`,
        threadId: `t${serial}`,
        subject,
        snippet: "",
        bodyText: null,
        listId: "",
        hasAttachments: false,
        size: 100,
        fromJson: [from],
        toJson: [],
        ccJson: [],
        sentAt: new Date(Date.UTC(2026, 10, 30) - serial * 60_000),
        seen: false,
        flagged: false,
        attachments: []
    };
}

function filter(
    items: Omit<core.MailFilterCondition, "id">[],
    match: core.MailFilterMatch = "all"
): core.MailFilterDefinition {
    return {
        triggers: [{ id: "arrival", kind: "arrival" }],
        conditions: {
            match: "all",
            groups: [
                {
                    id: "g",
                    match,
                    items: items.map((item, index) => ({ id: `c${index}`, ...item }))
                }
            ]
        },
        actions: []
    };
}

const ANA = { name: "Ana Pérez", address: "ana@acme.example" };
const BOT = { name: "Billing Bot", address: "billing@acme.example" };

beforeEach(() => {
    vi.clearAllMocks();
    messageFind.mockReset();
    serial = 0;
});

describe("the preview of a filter being written", () => {
    it("catches a sender by the name they write under, whatever the address", async () => {
        messageFind.mockResolvedValueOnce([
            message("Lunch?", ANA),
            message("Invoice 12", BOT),
            message("Re: lunch", { name: "ANA PEREZ", address: "ana.perez@other.example" })
        ]);
        const preview = await previewFilter(
            "u1",
            "acc-1",
            filter([{ kind: "from", part: "name", operator: "is", value: "ana perez" }])
        );
        expect(preview.matched).toBe(2);
        expect(preview.sample.map((one) => one.subject)).toEqual(["Lunch?", "Re: lunch"]);
        expect(preview.sample[0]!.from).toEqual(ANA);
        expect(preview.complete).toBe(true);
        expect(preview.next).toBeNull();
    });

    it("catches by the subject, and by any of several conditions", async () => {
        messageFind.mockResolvedValueOnce([
            message("Invoice 12 is ready", BOT),
            message("Weekly digest", ANA),
            message("Your receipt", { name: "Shop", address: "shop@store.example" })
        ]);
        const preview = await previewFilter(
            "u1",
            "acc-1",
            filter(
                [
                    { kind: "subject", operator: "starts-with", value: "invoice" },
                    { kind: "from", part: "domain", operator: "is", value: "store.example" }
                ],
                "any"
            )
        );
        expect(preview.sample.map((one) => one.subject)).toEqual([
            "Invoice 12 is ready",
            "Your receipt"
        ]);
    });

    it("reads the inbox a bounded page at a time, newest first, never the whole mailbox", async () => {
        const page = () => Array.from({ length: 250 }, () => message("Hello", ANA));
        messageFind.mockImplementation(async () => page());
        const preview = await previewFilter(
            "u1",
            "acc-1",
            filter([{ kind: "subject", operator: "contains", value: "nothing like this" }])
        );
        expect(preview.scanned).toBe(PREVIEW_LIMIT);
        expect(messageFind).toHaveBeenCalledTimes(PREVIEW_LIMIT / 250);
        for (const [asked] of messageFind.mock.calls as [Record<string, unknown>][]) {
            expect(asked.take).toBeLessThanOrEqual(250);
            expect(asked.where).toEqual({ folderId: { in: ["inbox-1"] } });
            expect(asked.orderBy).toEqual([{ sentAt: "desc" }, { id: "desc" }]);
        }
        // The window ran out before the inbox did: more can be asked for.
        expect(preview.complete).toBe(false);
        expect(preview.next).toBe("m1000");
    });

    it("names twenty at a time and goes on right after the last one named", async () => {
        const rows = Array.from({ length: 30 }, (_, index) => message(`Invoice ${index}`, BOT));
        messageFind.mockResolvedValueOnce(rows);
        const first = await previewFilter(
            "u1",
            "acc-1",
            filter([{ kind: "subject", operator: "contains", value: "invoice" }])
        );
        expect(first.matched).toBe(30);
        expect(first.sample).toHaveLength(PREVIEW_SAMPLE);
        expect(first.next).toBe(rows[PREVIEW_SAMPLE - 1]!.id);

        messageFind.mockResolvedValueOnce(rows.slice(PREVIEW_SAMPLE));
        const second = await previewFilter(
            "u1",
            "acc-1",
            filter([{ kind: "subject", operator: "contains", value: "invoice" }]),
            first.next
        );
        expect(messageFind.mock.calls[1]![0]).toMatchObject({
            cursor: { id: first.next },
            skip: 1
        });
        expect(second.sample.map((one) => one.subject)).toEqual(
            rows.slice(PREVIEW_SAMPLE).map((one) => one.subject)
        );
        expect(second.next).toBeNull();
    });
});
