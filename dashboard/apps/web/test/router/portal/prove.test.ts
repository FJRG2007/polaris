/**
 * What the portal's password screen puts on the wire: the password goes nowhere
 * unless the server says the account is not on OPAQUE, and even then this module
 * only reports it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const PASSWORD = "hunter2-hunter2";

const worker = vi.hoisted(() => ({ start: "ok", finish: "ok" }));

vi.mock("@/lib/chat/e2ee/password-worker-client", () => ({
    startPasswordLogin: async () => {
        if (worker.start !== "ok") throw new Error("The password worker did not start");
        return { state: "s", startLoginRequest: "request" };
    },
    finishPasswordLogin: async () => {
        if (worker.finish === "ok") return { finishLoginRequest: "proof" };
        const error = new Error("no");
        error.name = worker.finish === "wrong" ? "PasswordRejectedError" : "Error";
        throw error;
    }
}));

const { prove } = await import("@/app/oauth/guest-network/prove");

let sent: string[] = [];
let answers: object[] = [];
const run = () => prove("ticket", "ana@example.com", PASSWORD, false);
const step = { loginId: "l", loginResponse: "r", userId: "u", legacy: false };

beforeEach(() => {
    worker.start = "ok";
    worker.finish = "ok";
    sent = [];
    answers = [step, { next: "/next" }];
    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
        sent.push(`${url} ${init.body}`);
        return Response.json(answers.shift() ?? {});
    });
});

describe("the portal's password screen", () => {
    it.each([
        ["a wrong password", "ok", "wrong", "credentials"],
        ["a worker that breaks mid-proof", "ok", "broken", "noProof"],
        ["a worker that cannot start", "broken", "ok", "noProof"]
    ])("ends in a refusal on %s, with the password in no request", async (_, start, finish, problem) => {
        worker.start = start;
        worker.finish = finish;
        expect(await run()).toEqual({ problem });
        expect(sent.join("\n")).not.toContain(PASSWORD);
    });

    it("refuses a proof the server turns down without sending anything else", async () => {
        answers = [step, { problem: "credentials" }];
        expect(await run()).toEqual({ problem: "credentials" });
        expect(sent).toHaveLength(2);
        expect(sent.join("\n")).not.toContain(PASSWORD);
    });

    it("says to post the old way only when the server says so", async () => {
        answers = [{ ...step, legacy: true }];
        expect(await run()).toEqual({ legacy: true });
        expect(sent).toHaveLength(1);
        expect(sent.join("\n")).not.toContain(PASSWORD);
    });
});
