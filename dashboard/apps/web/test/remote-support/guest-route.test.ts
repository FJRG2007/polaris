// @vitest-environment node
/** The public guest route: how much of a body it reads, and what it hands on. */

import { readCappedBody } from "@/lib/request-body";
import { beforeEach, describe, expect, it, vi } from "vitest";

const redeem = vi.hoisted(() => vi.fn(async () => ({ sessionId: "fixture" })));

vi.mock("@polaris/app-host", () => ({
    host: {
        requestBody: {
            readCappedBody: (request: Request, most: number) => readCappedBody(request, most)
        }
    }
}));
vi.mock("../../../remote-desktops/src/lib/i18n", () => ({
    remoteDesktopsT: async () => (key: string) => key
}));
vi.mock("../../../remote-desktops/src/lib/support", () => ({ redeemSupportCodeAsGuest: redeem }));

const { POST } =
    await import("../../../remote-desktops/src/routes/api/apps/remote-desktops/support/guest/route");

function ask(body: BodyInit) {
    return POST(
        new Request("https://polaris.example/api/apps/remote-desktops/support/guest", {
            method: "POST",
            headers: { "x-polaris-support": "2" },
            body,
            duplex: "half"
        } as RequestInit)
    );
}

beforeEach(() => redeem.mockClear());

describe("the guest route", () => {
    it("stops reading a body past its limit", async () => {
        let pulled = 0;
        const endless = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulled += 1;
                if (pulled > 1000) controller.close();
                else controller.enqueue(new Uint8Array(512));
            }
        });
        expect((await ask(endless)).status).toBe(400);
        expect(pulled).toBeLessThan(10);
        expect(redeem).not.toHaveBeenCalled();
    });

    it("passes the link's invite on, and takes digits alone", async () => {
        const invite = `0190b9f6-0000-7000-8000-0000000000b1.${"a".repeat(43)}`;
        expect(
            (await ask(JSON.stringify({ op: "redeem", rendezvous: "1234", invite }))).status
        ).toBe(200);
        expect(redeem).toHaveBeenLastCalledWith("1234", invite);
        expect((await ask(JSON.stringify({ op: "redeem", rendezvous: "1234" }))).status).toBe(200);
        expect(redeem).toHaveBeenLastCalledWith("1234", undefined);
        expect(
            (await ask(JSON.stringify({ op: "redeem", rendezvous: "1234", invite: "x" }))).status
        ).toBe(400);
        expect((await ask("")).status).toBe(400);
    });
});
