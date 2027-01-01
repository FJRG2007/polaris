/**
 * A session's machine used from the API: where a path may point, what reaches
 * the shell, how output cut mid-character is handed over, and what each refusal
 * is over HTTP. The scripts themselves need a Linux shell and are not run here.
 */

import * as sdk from "@polaris/sdk";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    containerOf: vi.fn(),
    runIn: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    authenticate: vi.fn(),
    session: vi.fn()
}));

vi.mock("@/lib/agents/session-ports", () => ({
    containerPorts: async () => ({ runIn: mocks.runIn, readFile: mocks.readFile }),
    withContainerPorts: (_host: unknown, work: (ports: unknown) => unknown) =>
        work({ runIn: mocks.runIn, readFile: mocks.readFile, writeFile: mocks.writeFile })
}));
vi.mock("@/lib/agents/session-files", () => ({
    containerOf: mocks.containerOf,
    readAll: async (stream: ReadableStream<Uint8Array>) =>
        Buffer.from(await new Response(stream).arrayBuffer())
}));
vi.mock("@/lib/agents/session-service", () => ({
    SessionRefusal: class extends Error {},
    getSession: mocks.session,
    readableFailure: () => "failed"
}));
vi.mock("@/lib/agents/session-runtime", () => ({}));
vi.mock("@/lib/agents/session-queue", () => ({}));
vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: mocks.authenticate }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: true, retryAfterMs: 0 })
}));
vi.mock("@/lib/api-usage/recorder", () => ({ withKeyUsage: <T>(handler: T) => handler }));

const machine = await import("@/lib/agents/session-machine");
const exec = await import("@/app/api/v1/sessions/[id]/exec/route");
const files = await import("@/app/api/v1/sessions/[id]/files/route");
const content = await import("@/app/api/v1/sessions/[id]/files/content/route");

const ID = "00000000-0000-4000-8000-000000000001";
const URL_BASE = `https://polaris.test/api/v1/sessions/${ID}`;
const segment = { params: Promise.resolve({ id: ID }) };
const stream = (text: string) => new Blob([text]).stream();

beforeEach(() => {
    vi.resetAllMocks();
    mocks.containerOf.mockResolvedValue({ hostId: null, containerId: "c", workdir: "/work/repo" });
    mocks.authenticate.mockResolvedValue({ userId: "u", keyId: "k", scopes: ["agents.manage"] });
    mocks.session.mockResolvedValue({ id: ID });
});

describe("a path on the machine", () => {
    it.each([
        ["", "/work/repo"],
        ["src/./a.ts", "/work/repo/src/a.ts"],
        ["../x", "/work/x"],
        ["/etc//hosts", "/etc/hosts"],
        ["/../../..", "/"]
    ])("reads %j as %s", (path, full) => {
        expect(machine.machinePath(path, "/work/repo")).toBe(full);
    });

    it("refuses control characters", () => {
        expect(() => machine.machinePath("a\nb", "/work/repo")).toThrow();
    });
});

describe("what reaches the shell", () => {
    it("never carries the caller's text as written", () => {
        const script = machine.execScript({
            id: "a".repeat(24),
            command: "echo $(reboot)'",
            cwd: "/work/it's $(here)",
            env: { TOKEN: "'; reboot #" },
            timeoutSeconds: 5
        });
        expect(script).not.toContain("reboot");
        expect(script).not.toContain("(here)");
    });

    it("refuses a variable whose name is not one", () => {
        expect(sdk.execBody.safeParse({ command: "x", env: { "A;reboot": "1" } }).success).toBe(false);
    });
});

describe("output in pieces", () => {
    const text = "a\u00f1\u20ac\u{1f600}z";
    const bytes = Buffer.from(text);

    it("never cuts a character, wherever the piece ends", () => {
        for (let cut = 0; cut <= bytes.length; cut++) {
            const first = machine.wholeText(bytes.subarray(0, cut), false);
            const rest = machine.wholeText(bytes.subarray(first.used), true);
            expect(first.text + rest.text, `cut at ${cut}`).toBe(text);
        }
    });

    it("still moves on past bytes that are not text", () => {
        expect(machine.wholeText(Buffer.from([0x80, 0x80, 0x80, 0x80]), false).used).toBe(4);
    });
});

describe("over HTTP", () => {
    it("needs the scope the terminal's owner has", async () => {
        mocks.authenticate.mockResolvedValue({ userId: "u", keyId: "k", scopes: ["agents.read"] });
        const answer = await files.GET(new Request(`${URL_BASE}/files`), segment);
        expect(answer.status).toBe(403);
        expect(mocks.runIn).not.toHaveBeenCalled();
    });

    it("does not find somebody else's session", async () => {
        mocks.session.mockResolvedValue(null);
        const answer = await exec.POST(
            new Request(`${URL_BASE}/exec`, { method: "POST", body: '{"command":"id"}' }),
            segment
        );
        expect(answer.status).toBe(404);
        expect(mocks.runIn).not.toHaveBeenCalled();
    });

    it("says when the session has no machine to reach", async () => {
        mocks.containerOf.mockResolvedValue(null);
        const answer = await files.GET(new Request(`${URL_BASE}/files`), segment);
        expect(answer.status).toBe(409);
    });

    it("never removes the checkout or what holds it", async () => {
        for (const path of [".", "/", "/work", "/work/repo/", "src/.."]) {
            const answer = await files.DELETE(
                new Request(`${URL_BASE}/files?path=${encodeURIComponent(path)}`, { method: "DELETE" }),
                segment
            );
            expect(answer.status, path).toBe(409);
        }
        expect(mocks.runIn).not.toHaveBeenCalled();
    });

    it("answers a file as a download, never as a page", async () => {
        mocks.runIn.mockResolvedValue({ code: 0, output: "9\n" });
        mocks.readFile.mockResolvedValue(stream("<script/>"));
        const answer = await content.GET(
            new Request(`${URL_BASE}/files/content?path=a.html`),
            segment
        );
        expect(answer.headers.get("content-type")).toBe("application/octet-stream");
        expect(answer.headers.get("content-disposition")).toBe("attachment");
        expect(answer.headers.get("content-length")).toBe("9");
        expect(await answer.text()).toBe("<script/>");
    });

    it("needs the size before it writes, and holds the file to it", async () => {
        const put = (headers: Record<string, string>) =>
            content.PUT(
                new Request(`${URL_BASE}/files/content?path=a.txt`, {
                    method: "PUT",
                    body: "hello",
                    headers
                }),
                segment
            );
        expect((await put({})).status).toBe(411);
        expect((await put({ "content-length": "99999999999" })).status).toBe(413);
        expect(mocks.writeFile).not.toHaveBeenCalled();

        mocks.runIn.mockResolvedValue({ code: 0, output: "" });
        mocks.writeFile.mockImplementation(async (_c, _p, body: Readable) => {
            for await (const _ of body);
        });
        expect((await put({ "content-length": "9" })).status).toBe(502);
        const done = await put({ "content-length": "5" });
        expect(await done.json()).toEqual({ path: "/work/repo/a.txt", size: 5 });
    });
});
