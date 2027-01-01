/**
 * The failures one real conversation showed, pinned: a question about the
 * house's lights read mail and tasks; a read waited on a card; a turn carried
 * every graph twice; and it ended with nothing said.
 */

import type { UIMessageChunk } from "ai";
import { describe, expect, it, vi } from "vitest";
import { namedApps } from "@/lib/mcp/search-intent";
import { modelView } from "@/lib/polar/tool-results";
import { fenceUntrusted } from "@/lib/polar/web";
import { polarWeatherTools } from "@/lib/polar/weather";
import { polarVisualTools } from "@/lib/polar/visual-tool";
import { finalAnswer, showsFailure } from "@/lib/polar/unanswered";
import {
    activeToolNames,
    findToolsTool,
    toolEntries,
    usedInMessages
} from "@/lib/polar/tool-relevance";
import { browserNeedsCard } from "@/lib/polar/browser-tools";
import {
    EARLIER_RESULT_MAX,
    trimEarlierResults,
    withCachedHistory
} from "@/lib/polar/history-trim";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/deploy/api/surface", () => ({}));

const { searchEverywhere } = await import("@/lib/mcp/search");
const { MCP_SEARCH_PROVIDERS } = await import("@/lib/mcp/tools");

describe("a search is asked of the apps the question is about", () => {
    const words: Record<string, string[]> = { mail: ["email"], tasks: ["task", "tarea"] };
    const search = async (query: string, apps = ["places", "mail", "tasks"], scopes = ["s"]) => {
        const asked: string[] = [];
        const provider = (app: string, category: string, name: string) => ({
            id: `${app}.x`,
            app,
            category: category as never,
            scope: (app === "places" ? ["s", "house"] : "s") as never,
            words: words[app],
            answersHouse: app === "places",
            async search() {
                asked.push(app);
                return [{ id: app, name, kind: app === "places" ? "device" : app, next: [] }];
            }
        });
        const answer = await searchEverywhere({
            query,
            caller: { userId: "u", isAdmin: false, scopes: scopes as never },
            providers: [
                provider("places", "home", "Backlight"),
                provider("mail", "mail", "Recordatorio sobre el Derecho de Desistimiento"),
                provider("tasks", "productivity", "Limpiar la cocina")
            ].filter((one) => apps.includes(one.app)),
            tools: [],
            limit: 10
        });
        return { asked: asked.sort(), answer };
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
        expect(namedApps("factura de octubre", MCP_SEARCH_PROVIDERS).size).toBe(0);
        for (const query of [
            "todo sobre la boda",
            "todos los dispositivos de la cocina",
            "apaga todo en el salon",
            "el servicio del coche",
            "evento de la semana que viene"
        ])
            expect([...namedApps(query, MCP_SEARCH_PROVIDERS)], query).toEqual([]);
        expect([...namedApps("mis notas de la boda", MCP_SEARCH_PROVIDERS)]).toEqual(["notes"]);
    });

    it("reads only the house when everything in a room is asked about", async () => {
        expect((await search("apaga todo en el salon")).asked).toEqual(["places"]);
        expect((await search("todo sobre la boda")).asked).toEqual(["mail", "places", "tasks"]);
    });

    it("reads no other app when the one it is about is not there", async () => {
        const missing = await search("las luces del salon", ["mail", "tasks"]);
        expect(missing.asked).toEqual([]);
        expect(missing.answer).toMatchObject({ refs: [], only: [], unavailable: ["smart home"] });
        const house = await search("the email about the wedding", ["places"], ["house"]);
        expect(house.asked).toEqual(["places"]);
        const unheld = await search("the email about the wedding", undefined, ["house"]);
        expect(unheld.asked).toEqual([]);
        expect(unheld.answer.unavailable).toEqual(["mail"]);
    });

    it("says which apps it asked when the words narrowed it", async () => {
        const narrowed = await search("kitchen renovation budget");
        expect(narrowed.answer.only).toEqual(["places"]);
        expect((await search("renovation budget")).answer.only).toEqual([]);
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
        const data = {
            draft: { nodes: Array(40).fill({ id: "n", config: { a: "b".repeat(40) } }) }
        };
        const output = { ok: true, text: "x".repeat(2000), data };
        expect(modelView(output, true)).toEqual({ ok: true, text: output.text });
        expect(modelView(output)).toEqual(output);
        expect(modelView({ ...output, hookFeedback: "Lint failed." }, true)).toEqual({
            ok: true,
            text: output.text,
            hookFeedback: "Lint failed."
        });
    });

    it("closes the fence a cut leaves open, before its own note", () => {
        const trimmed = (text: string) => {
            const [first] = trimEarlierResults([
                {
                    role: "tool" as const,
                    content: [
                        {
                            type: "tool-result" as const,
                            toolCallId: "1",
                            toolName: "read_page",
                            output: { type: "json" as const, value: { ok: true, text } }
                        }
                    ]
                },
                { role: "user", content: "next" }
            ]);
            return (first as { content: { output: { value: { text: string } } }[] }).content[0]!
                .output.value.text;
        };
        const page = (length: number) => fenceUntrusted("https://x.com", "a".repeat(length));
        const close = "</untrusted_web_content>";
        const opened = page(0).indexOf(close);
        for (const length of [9000, ...Array.from({ length: 30 }, (_, i) => 1505 - opened - i)]) {
            const text = trimmed(page(length));
            expect(text.split(close), String(length)).toHaveLength(2);
            if (page(length).length > EARLIER_RESULT_MAX)
                expect(text).toMatch(/a\n*<\/untrusted_web_content>\n\[cut: /);
        }
        const twice = `${page(10)}\n${page(9000)}`;
        expect(trimmed(twice).split(close)).toHaveLength(3);
        expect(trimmed("a < b ".repeat(900))).not.toContain("untrusted");
    });

    it("finds the drawing tools again once they are not sent", async () => {
        const catalog = toolEntries({ ...polarVisualTools(), ...polarWeatherTools() });
        const found = (await findToolsTool(catalog).find_tools!.execute!(
            { query: "weather forecast" },
            {} as never
        )) as { tools: { name: string }[] };
        expect(found.tools.map((entry) => entry.name)).toContain("polar_weather");
        expect(activeToolNames(catalog, ["a"], new Set(["polar_show"]))).toEqual([
            "a",
            "polar_show"
        ]);
        expect(activeToolNames(catalog, ["polar_show"], new Set(["polar_show"]))).toEqual([
            "polar_show"
        ]);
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
        const read = (at: number) =>
            (sent[at] as ReturnType<typeof result>).content[0]!.output.value;
        expect(read(0).text.length).toBeLessThan(EARLIER_RESULT_MAX + 100);
        expect(read(0).site).toBe("x.com");
        expect(read(2).text.length).toBe(9000);
    });

    it("cuts a result once, and the turns after send the same bytes", () => {
        const long = {
            role: "tool" as const,
            content: [
                {
                    type: "tool-result" as const,
                    toolCallId: "1",
                    toolName: "read_page",
                    output: { type: "text" as const, value: fenceUntrusted("https://x.com", "a".repeat(9000)) }
                }
            ]
        };
        const next = trimEarlierResults([long, { role: "user" as const, content: "one" }]);
        expect(trimEarlierResults(next)).toEqual(next);
        const later = trimEarlierResults([long, ...next.slice(1), { role: "user" as const, content: "two" }]);
        expect(JSON.stringify(later.slice(0, next.length))).toBe(JSON.stringify(next));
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
        const { out, more } = await run(chunks, []);
        expect(more).toHaveBeenCalled();
        const failure = out.find((chunk) => chunk.type === "data-polar-failure");
        expect(failure?.data).toEqual({ code: "no_answer", reason: "length" });
        const parts = [{ type: "text", text: "Let me look." }, { type: "data-polar-failure" }];
        expect(showsFailure({ code: "no_answer" }, parts)).toBe(true);
        expect(showsFailure({ code: "provider" }, parts)).toBe(false);
        const said = await run(chunks, [{ type: "text-delta", id: "u", delta: "It is on." }]);
        expect(said.out.some((chunk) => chunk.type === "data-polar-failure")).toBe(false);
    });

    it("leaves a real card waiting", async () => {
        const card = automatic.map((chunk) => ({ ...chunk, isAutomatic: false }));
        expect((await run(card, [])).more).not.toHaveBeenCalled();
    });
});
