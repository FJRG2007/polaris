/** The access key a computer shows, as the handshake it checks (`support-session`). */

import { describe, expect, it } from "vitest";
import {
    formatSupportAccessKey,
    randomSupportKey,
    readSupportAccessKey,
    SUPPORT_UNATTENDED_RENDEZVOUS
} from "../../../../packages/core/src/support-protocol";
import {
    answerViewerHandshake,
    beginViewerHandshake
} from "../../../../packages/chat-crypto/src/support-session";

describe("the access key", () => {
    const binding = {
        session: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
        rendezvous: SUPPORT_UNATTENDED_RENDEZVOUS,
        origin: "https://x.polaris.invalid"
    };

    it("is read however it was typed", () => {
        const key = randomSupportKey();
        expect(readSupportAccessKey(formatSupportAccessKey(key).toLowerCase())).toBe(key);
        expect(readSupportAccessKey("0000-1111-OOOO")).toBeNull();
    });

    it("completes the handshake only with the computer's own key", async () => {
        const key = randomSupportKey();
        for (const typed of [key, randomSupportKey()]) {
            const viewer = await beginViewerHandshake(typed, binding);
            const host = await answerViewerHandshake(key, binding, viewer.hello);
            const finished = viewer.finish(host.reply);
            if (typed === key) await expect(host.finish((await finished).confirm)).resolves.toBeDefined();
            else await expect(finished).rejects.toMatchObject({ reason: "confirm_failed" });
        }
    });
});
