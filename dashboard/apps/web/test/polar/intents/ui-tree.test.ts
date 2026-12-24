import { describe, expect, it } from "vitest";
import { calcVisual } from "@/lib/polar/intents/views";
import { detectIntent } from "@/lib/polar/intents/detect";
import { listTreeOf, SHOWN_NOTE, weatherVisualOf } from "@/lib/polar/tool-results";
import { actionMessage, readUiTree, UI_NODES_MAX, uiTreeMarkdown, wantsLayout } from "@/lib/polar/ui-tree";

describe("readUiTree", () => {
    it("keeps valid nodes and drops unknown or malformed ones", () => {
        const tree = readUiTree({
            v: 1,
            n: [
                { t: "title", v: "Plan" },
                { t: "iframe", src: "https://example.test" },
                { t: "image", src: "javascript:alert(1)", alt: "x" },
                { t: "image", src: "http://example.test/a.png", alt: "x" },
                { t: "button", l: "Open", a: { url: "https://example.test" } },
                { t: "list", c: [{ t: "li", v: "One" }, { t: "text", v: "not an item" }] }
            ]
        });
        expect(tree?.n).toEqual([
            { t: "title", v: "Plan" },
            { t: "list", c: [{ t: "li", v: "One" }] }
        ]);
    });

    it("refuses a version it does not know and an empty tree", () => {
        expect(readUiTree({ v: 2, n: [{ t: "text", v: "a" }] })).toBeNull();
        expect(readUiTree({ n: [{ t: "nope" }] })).toBeNull();
        expect(readUiTree(null)).toBeNull();
    });

    it("stops at the node limit and the depth limit", () => {
        const many = readUiTree({ n: Array.from({ length: 60 }, () => ({ t: "list", c: Array.from({ length: 20 }, () => ({ t: "li", v: "x" })) })) });
        const count = many!.n.reduce((sum, node) => sum + 1 + ("c" in node ? node.c.length : 0), 0);
        expect(count).toBeLessThanOrEqual(UI_NODES_MAX);
        let deep: unknown = { t: "text", v: "bottom" };
        for (let level = 0; level < 10; level += 1) deep = { t: "col", c: [deep] };
        expect(readUiTree({ n: [deep] })).toBeNull();
    });

    it("reads a tree still being written", () => {
        expect(readUiTree({ n: [{ t: "title", v: "Half" }, { t: "table", cols: ["A"] }] })?.n).toEqual([{ t: "title", v: "Half" }]);
    });

    it("reads as Markdown", () => {
        const tree = readUiTree({ n: [{ t: "kv", items: [["CPU", "M3"], ["RAM", 16]] }] })!;
        expect(uiTreeMarkdown(tree)).toBe("- CPU: M3\n- RAM: 16");
    });

    it("turns an action into a message, a tool into a request the turn runs", () => {
        expect(actionMessage({ send: "More" })).toBe("More");
        expect(actionMessage({ tool: "tasks_list", args: { mine: true } })).toBe('Run tasks_list with {"mine":true}');
    });

    it("is offered for questions a layout helps", () => {
        expect(wantsLayout("compare 3 laptops under 1000")).toBe(true);
        expect(wantsLayout("hazme un resumen semanal de mis tareas")).toBe(true);
        expect(wantsLayout("what is the capital of France")).toBe(false);
    });
});

describe("tool results drawn as they are", () => {
    it("draws a list of records and tells the model not to repeat it", () => {
        expect(listTreeOf({ data: { tasks: [{ name: "A", status: "Open" }, { name: "B" }] } })?.n).toEqual([
            { t: "list", c: [{ t: "li", v: "A", b: "Open" }, { t: "li", v: "B" }] }
        ]);
        expect(listTreeOf({ data: { tasks: [{ name: "Only one" }] } })).toBeNull();
        expect(listTreeOf({ data: { at: "2026-12-11" } })).toBeNull();
        expect(SHOWN_NOTE).toMatch(/do not repeat/);
    });

    it("draws the forecast polar_weather read", () => {
        const visual = weatherVisualOf({
            ok: true,
            place: "Madrid, Spain",
            units: "metric",
            current: { temperature: 12, code: 1 },
            days: []
        });
        expect(visual?.view.kind).toBe("weather");
        expect(weatherVisualOf({ ok: false, text: "no" })).toBeNull();
    });
});

describe("calculation widgets", () => {
    const context = { locale: "en-US", timeZone: "Europe/Madrid", now: Date.UTC(2026, 11, 11, 10) };
    const rates = { base: "EUR", date: "2026-12-10", rates: { EUR: 1, USD: 1.08 } };
    const calc = (question: string) => {
        const found = detectIntent(question, { ...context, rates });
        if (!found || !("intent" in found) || found.intent.kind !== "calc") throw new Error(question);
        return calcVisual(found.intent, context);
    };

    it("draws each shape as the card it is", () => {
        expect(calc("100 usd in eur").view).toMatchObject({ kind: "conversion", type: "currency", asOf: "2026-12-10" });
        expect(calc("5 km in mi").view).toMatchObject({ kind: "conversion", type: "unit" });
        expect(calc("what time is it in Tokyo").view).toMatchObject({
            kind: "time",
            places: [{ zone: "Asia/Tokyo" }, { zone: "Europe/Madrid" }]
        });
        expect(calc("15% of 200").view).toMatchObject({ kind: "stats", items: [{ value: "30" }] });
        expect(calc("days until 25 dec").view.kind).toBe("stats");
    });
});
