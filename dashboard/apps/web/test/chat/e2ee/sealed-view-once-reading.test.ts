/**
 * A sealed view-once file on the reader's page and on the server (BUG-0108):
 * drawn closed and never fetched, its seal reference kept for the phone app,
 * and the attachment rows marked the way the plain send marks them.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {}, Prisma: {} }));
vi.mock("@polaris/auth", () => ({ can: async () => true }));

import { mlsBody } from "@/lib/chat/e2ee/schemas";
import { viewOnceRef } from "@/lib/chat/e2ee/sealed-files";
import type { ChatMessageView } from "@/lib/chat/messages";
import type { StoredAttachment } from "@/lib/chat/attachments";
import { unopenedFiles, withOpened } from "@/app/(app)/chat/opened-sealed";
import { sealedViewOnce, viewOnceFits } from "@/lib/chat/e2ee/sealed-messages";

const fileId = "33333333-3333-4333-8333-333333333333";
const ref = { id: fileId, key: "k".repeat(43), sha256: "d".repeat(43), name: "photo.jpg", type: "image/jpeg", size: 5, shape: { w: 4, h: 3, th: "abc" } };
const message = {
    id: "m1",
    channelId: "c1",
    sealed: true,
    body: "",
    attachments: [{ id: fileId, name: "file", contentType: "", size: 40, sealed: true, width: null, height: null, thumbhash: null, spoiler: false, inline: false, hasPoster: false, durationMs: null, waveform: null, borrowed: false, viewOnce: { seconds: 5, captured: null, opened: false, openedCount: 0, gone: false } }]
} as unknown as ChatMessageView;
const opened = () => ({ body: "", files: [ref] }) as never;

describe("a sealed view-once file on the reader's page", () => {
    it("is drawn as what it is, with nothing of how it looks and no bytes", () => {
        const [shown] = withOpened([message], opened, () => "blob:never");
        const file = shown!.attachments[0]!;
        expect(file.contentType).toBe("image/jpeg");
        expect(file.openedUrl).toBeUndefined();
        expect([file.width, file.thumbhash, file.inline]).toEqual([null, null, false]);
        expect(file.viewOnce).toBeDefined();
        expect(viewOnceRef(fileId)?.key).toBe(ref.key);
    });

    it("is never fetched to be opened here", () => {
        expect(unopenedFiles([message], opened)).toEqual([]);
    });
});

describe("a sealed view-once file on the server", () => {
    const stored = [{ name: "file", spoiler: true }, { name: "file", spoiler: false }] as unknown as StoredAttachment[];

    it("marks only the chosen upload, with the timer and the watermark, and a camera only from the phone app", () => {
        const choice = [{ index: 0, seconds: 5, captured: "camera" as const }];
        const [once, plain] = sealedViewOnce(stored, choice, { watermark: false, fromPhone: false });
        expect(once).toMatchObject({ viewOnce: true, viewSeconds: 5, captured: null, watermark: false, spoiler: false });
        expect(plain).toBe(stored[1]);
        expect(sealedViewOnce(stored, choice, { watermark: true, fromPhone: true })[0]).toMatchObject({ captured: "camera", watermark: true });
    });

    it("refuses choices that name no upload or the same one twice", () => {
        expect(viewOnceFits([{ index: 1, seconds: null }], 2)).toBe(true);
        expect(viewOnceFits([{ index: 2, seconds: null }], 2)).toBe(false);
        expect(viewOnceFits([{ index: 0, seconds: null }, { index: 0, seconds: 5 }], 2)).toBe(false);
    });

    it("takes the choices on a sealed send and refuses a malformed one", () => {
        const send = {
            op: "send-sealed",
            channelId: "11111111-1111-4111-8111-111111111111",
            device: "22222222-2222-4222-8222-222222222222",
            clientKey: "44444444-4444-4444-8444-444444444444",
            uploads: [fileId],
            epoch: "1",
            senderLeaf: 0,
            ciphertext: "A".repeat(40),
            signature: "A".repeat(86)
        };
        const good = mlsBody.safeParse({ ...send, viewOnce: [{ index: 0, seconds: 10, captured: null }] });
        expect(good.success).toBe(true);
        expect(mlsBody.safeParse({ ...send, viewOnce: [{ index: 0, seconds: 7 }] }).success).toBe(false);
    });
});
