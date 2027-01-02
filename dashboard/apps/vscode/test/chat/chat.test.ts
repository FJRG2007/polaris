import { follow, groupOf } from "../../src/code/sessions";
import { segments } from "../../src/view/segments";
import { PolarisClient } from "../../src/api/client";
import { listModels, streamChat } from "../../src/api/gateway";
import { Chat, KEPT_MESSAGES, wireHistory } from "../../src/chat/chat";
import { Accounts } from "../../src/auth/accounts";
import { Sidebar } from "../../src/view/provider";
import { fakeContext } from "../support/context";
import { Uri } from "../support/vscode";
import { viewHtml } from "../../src/view/html";
import { reply, stubServer } from "../support/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    // The page's own script asks the editor for its channel as it loads.
    (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({ postMessage: () => {} });
});

let close: (() => Promise<void>) | undefined;
afterEach(async () => close?.());

describe("streaming", () => {
    it("joins an answer split anywhere across chunks, and asks the other address once", async () => {
        const wire =
            'data: {"choices":[{"delta":{"content":"Hola "}}]}\n\ndata: {"choices":[{"delta":{"content":"se\u00f1or"}}]}\n\ndata: [DONE]\n\n';
        const server = await stubServer((request, response) => {
            if (request.url.startsWith("/api/polar/")) return reply(response, 404, "<html></html>");
            response.writeHead(200, { "content-type": "text/event-stream" });
            const bytes = Buffer.from(wire);
            let at = 0;
            const next = () => {
                if (at >= bytes.length) return void response.end();
                response.write(bytes.subarray(at, (at += 7)));
                setImmediate(next);
            };
            next();
        });
        close = server.close;
        let text = "";
        for await (const piece of streamChat(new PolarisClient(server.origin, "k"), "auto", [], new AbortController().signal))
            text += piece;
        expect(text).toBe("Hola se\u00f1or");
        expect(server.seen.map((entry) => entry.url)).toEqual(["/api/polar/v1/chat/completions", "/api/v1/chat/completions"]);
    });

    it("lists Automatic first and says when a limit resets", async () => {
        const server = await stubServer((request, response) =>
            request.url.endsWith("/models")
                ? reply(response, 200, { data: [{ id: "a/b", display_name: "B" }, { id: "auto" }] })
                : reply(response, 429, { error: { message: "Out of credit." } }, { "retry-after": "60" })
        );
        close = server.close;
        const client = new PolarisClient(server.origin, "k");
        expect((await listModels(client)).map((model) => model.id)).toEqual(["auto", "a/b"]);
        await expect(streamChat(client, "auto", [], new AbortController().signal).next()).rejects.toThrow(/Out of credit.*resets at/);
    });
});

describe("what is sent of a conversation", () => {
    const message = (role: "user" | "assistant", text: string) => ({ id: text, role, text });

    it("keeps the newest that fit, always the last question, and never starts on an answer", () => {
        const history = [message("user", "x".repeat(40)), message("assistant", "y".repeat(40)), message("user", "z".repeat(40))];
        expect(wireHistory(history, "", 90).map((entry) => entry.content[0])).toEqual(["z"]);
        expect(wireHistory(history, "sys", 1000).map((entry) => entry.role)).toEqual(["system", "user", "assistant", "user"]);
        expect(wireHistory(history, "", 1)).toHaveLength(1);
    });
});

describe("the page", () => {
    it("runs only its own script under a nonce, and loads nothing else", () => {
        const html = viewHtml({ cspSource: "vscode-resource:", script: "s.js", style: "s.css", language: "en", strings: { a: '"><script>' }, nonce: "N" });
        expect(html).toContain("default-src &#39;none&#39;");
        expect(html).toContain("script-src &#39;nonce-N&#39;");
        expect(html).not.toContain("unsafe-");
        expect(html.match(/<script/g)).toHaveLength(1);
    });

    it("cuts code blocks out of text without reading HTML", () => {
        expect(segments("a <b>\n```ts file=x.ts\n1\n```\nz")).toEqual([
            { code: false, text: "a <b>", info: "" },
            { code: true, text: "1", info: "ts file=x.ts" },
            { code: false, text: "z", info: "" }
        ]);
    });
});

describe("following a session", () => {
    it("picks up after the last frame when the connection drops", async () => {
        let calls = 0;
        const server = await stubServer((_request, response) => {
            response.writeHead(200, { "content-type": "text/event-stream" });
            if (++calls === 1) return void response.end("retry: 1\nid: a~b\nevent: message\ndata: {}\n\n");
            response.end("event: end\ndata: {}\n\n");
        });
        close = server.close;
        const types: string[] = [];
        await follow(new PolarisClient(server.origin, "k"), "s", (type) => types.push(type), new AbortController().signal);
        expect(types).toEqual(["message", "end"]);
        expect(server.seen).toHaveLength(2);
    });

    it("puts a waiting one first in line", () => {
        expect([groupOf("waiting"), groupOf("working"), groupOf("idle"), groupOf("failed")]).toEqual(["needsYou", "working", "done", "done"]);
    });
});

describe("the kept conversation", () => {
    it("is read back from the workspace, bounded, and emptied by a new chat", async () => {
        const { context, state } = fakeContext();
        const messages = Array.from({ length: KEPT_MESSAGES + 5 }, (_, index) => ({ id: String(index), role: "user", text: "t" }));
        state.set("polaris.chat", messages);
        const sidebar = new Sidebar(Uri.file("/x") as never);
        const chat = new Chat(context, new Accounts(context), sidebar);
        expect(sidebar.state.messages).toHaveLength(messages.length);
        await chat.save();
        expect(state.get("polaris.chat")).toHaveLength(KEPT_MESSAGES);
        await chat.clear();
        expect(state.get("polaris.chat")).toEqual([]);
    });
});
