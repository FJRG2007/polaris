/**
 * The failures one real conversation showed, pinned: a question about the
 * house's lights read mail and tasks; a read waited on a card; a turn carried
 * every graph twice; and it ended with nothing said.
 */

import type { UIMessageChunk } from "ai";
import { describe, expect, it, vi } from "vitest";
import { namedApps } from "@/lib/mcp/search-intent";
import { modelView } from "@/lib/polar/tool-results";
import { finalAnswer } from "@/lib/polar/unanswered";
import { usedInMessages } from "@/lib/polar/tool-relevance";
import { browserNeedsCard } from "@/lib/polar/browser-tools";
import { EARLIER_RESULT_MAX, trimEarlierResults, withCachedHistory } from "@/lib/polar/history-trim";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { searchEverywhere } = await import("@/lib/mcp/search");

describe("a search is asked of the apps the question is about", () => {
    const search = async (query: string) => {
        const asked: string[] = [];
        const provider = (app: string, category: string, name: string) => ({
            id: `${app}.x`,
            app,
            category: category as never,
            scope: "s" as never,
            async search() {
                asked.push(app);
                return [{ id: app, name, kind: app === "places" ? "device" : app, next: [] }];
            }
        });
        const answer = await searchEverywhere({
            query,
            caller: { userId: "u", isAdmin: false, scopes: ["s"] as never },
            providers: [
                provider("places", "home", "Backlight"),
                provider("mail", "mail", "Recordatorio sobre el Derecho de Desistimiento"),
                provider("tasks", "productivity", "Limpiar la cocina")
            ],
            tools: [],
            limit: 10
        });
        return { asked: asked.sort(), names: answer.refs.map((ref) => ref.app) };
    };

    it("never reads mail or tasks for a question about the lights", async () => {
        const found = await search("las backlights del salon y la cocina que no lo hiciste");
        expect(found.asked).toEqual(["places"]);
    });

    it("reads the app the question names", async () => {
        expect((await search("the email about my order")).asked).toEqual(["mail"]);
        expect((await search("mi tarea de la cocina")).asked).toEqual(["places", "tasks"]);
    });

    it("names no app for words that could be any of them", () => {
        expect(namedApps("factura de octubre").size).toBe(0);
    });
});

describe("looking at a page never waits on a card", () => {
    it("asks for no read, find or scroll, with no site named", () => {
        for (const action of ["read", "find", "scroll"])
            expect(browserNeedsCard({ action }, [], [])).toBe(false);
    });

    it("still asks before a click on a new site", () => {
        const click = { action: "click", ref: "e1", element: "Send", site: "x.com" };
        expect(browserNeedsCard(click, [], [])).toBe(true);
    });
});

describe("what a turn carries", () => {
    it("sends a record written out in text once", () => {
        const data = { draft: { nodes: Array(40).fill({ id: "n", config: { a: "b".repeat(40) } }) } };
        expect(modelView({ ok: true, text: "x".repeat(2000), data })).toEqual({
            ok: true,
            text: "x".repeat(2000)
        });
        expect(modelView({ ok: true, text: "Done.", data })).toHaveProperty("data");
        expect(modelView({ ok: true, text: "Done.", data: { id: "1" } })).toHaveProperty("data");
    });

    it("cuts earlier turns' results and leaves this turn's whole", () => {
        const result = () => ({
            role: "tool" as const,
            content: [
                {
                    type: "tool-result" as const,
                    toolCallId: "1",
                    toolName: "t",
                    output: {
                        type: "json" as const,
                        value: { ok: true, site: "x.com", text: "a".repeat(9000) }
                    }
                }
            ]
        });
        const sent = trimEarlierResults([
            result(),
            { role: "user", content: "and the kitchen?" },
            result()
        ]);
        const read = (at: number) => (sent[at] as ReturnType<typeof result>).content[0]!.output.value;
        expect(read(0).text.length).toBeLessThan(EARLIER_RESULT_MAX + 100);
        expect(read(0).site).toBe("x.com");
        expect(read(2).text.length).toBe(9000);
    });

    it("keeps one cache breakpoint as the steps go by", () => {
        const first = withCachedHistory([{ role: "user" as const, content: "a" }]);
        const next = withCachedHistory([...first, { role: "user" as const, content: "b" }]);
        const marked = next.map((message) => !!message.providerOptions?.anthropic?.cacheControl);
        expect(marked).toEqual([false, true]);
    });

    it("drops a search's guesses after the turn that made them", () => {
        const searched = {
            type: "tool-polaris_search",
            output: { data: { results: [{ next: [{ tool: "tasks_get" }] }] } }
        };
        const loaded = { type: "tool-find_tools", output: { tools: [{ name: "notes_get" }] } };
        const used = usedInMessages([
            { role: "assistant", parts: [searched, loaded] },
            { role: "user", parts: [] }
        ]);
        expect(used.has("notes_get")).toBe(true);
        expect(used.has("tasks_get")).toBe(false);
    });
});

describe("a turn never ends in silence", () => {
    const run = async (chunks: unknown[], extra: unknown[]) => {
        const stream = (list: unknown[]) =>
            new ReadableStream<UIMessageChunk>({
                start(controller) {
                    for (const chunk of list) controller.enqueue(chunk as UIMessageChunk);
                    controller.close();
                }
            });
        const more = vi.fn(async () => stream(extra));
        const out: { type: string; data?: unknown }[] = [];
        const reader = stream(chunks)
            .pipeThrough(finalAnswer(more, undefined, async () => "length"))
            .getReader();
        for (;;) {
            const next = await reader.read();
            if (next.done) break;
            out.push(next.value as never);
        }
        return { out, more };
    };
    const automatic = [
        { type: "tool-input-start", toolCallId: "1", toolName: "read_page" },
        { type: "tool-approval-request", approvalId: "a", toolCallId: "1", isAutomatic: true },
        { type: "finish", finishReason: "tool-calls" }
    ];

    it("does not take an automatic approval for a card", async () => {
        expect((await run(automatic, [])).more).toHaveBeenCalled();
    });

    it("says why when asking again brings nothing", async () => {
        const { out } = await run(automatic, []);
        expect(out.find((chunk) => chunk.type === "data-polar-failure")?.data).toEqual({
            code: "no_answer",
            reason: "length"
        });
    });

    it("asks again after words that were followed by unanswered calls", async () => {
        const chunks = [{ type: "text-delta", id: "t", delta: "Let me look." }, ...automatic];
        expect((await run(chunks, [])).more).toHaveBeenCalled();
    });

    it("leaves a real card waiting", async () => {
        const card = automatic.map((chunk) => ({ ...chunk, isAutomatic: false }));
        expect((await run(card, [])).more).not.toHaveBeenCalled();
    });
});
