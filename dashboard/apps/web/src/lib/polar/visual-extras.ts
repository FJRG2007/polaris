/**
 * The views beyond the everyday catalog (`visuals.ts`), kept apart so a turn
 * that needs none of them does not pay for their schema:
 *
 * - `canvas`: a picture or a small interactive piece the model draws itself,
 *   as HTML, for what no fixed view fits. It runs in a sandboxed frame with no
 *   network at all (`visual-frame.ts`).
 * - `places`, `recipe`, `match`, `quote` and `timeline`: answer cards for a
 *   question of that shape. A score or a price always names its source and
 *   when it was read: one that nobody can date is not drawn.
 *
 * Shared by the server (tool input) and the browser (drawing a stored part).
 */

import { z } from "zod";

/** Draws the model's own picture: `tool-polar_draw`. */
export const POLAR_DRAW_TOOL = "polar_draw";
/** Draws one of the cards here: `tool-polar_card`. */
export const POLAR_CARD_TOOL = "polar_card";

export const CANVAS_HTML_MAX = 60_000;

const name = z.string().trim().min(1).max(120);
const line = z.string().trim().min(1).max(300);
const link = z
    .string()
    .max(2_000)
    .url()
    .refine((value) => /^https?:\/\//i.test(value), "http or https only");
const sourced = {
    source: name,
    /** When the source was read or says it is from, as it should be shown. */
    asOf: z.string().trim().min(1).max(60)
};

export const canvasView = z.object({
    kind: z.literal("canvas"),
    html: z.string().min(1).max(CANVAS_HTML_MAX),
    /** What it shows, in words: read aloud, copied, exported and shared. */
    alt: z.string().trim().min(1).max(1_000)
});

const placesView = z.object({
    kind: z.literal("places"),
    items: z
        .array(
            z.object({
                name,
                detail: line.optional(),
                address: z.string().trim().max(200).optional(),
                rating: z.number().min(0).max(5).optional(),
                /** Price level, opening hours, distance: short facts. */
                facts: z.array(z.string().trim().min(1).max(60)).max(4).optional(),
                lat: z.number().min(-90).max(90).optional(),
                lon: z.number().min(-180).max(180).optional(),
                url: link.optional()
            })
        )
        .min(1)
        .max(12)
});

const recipeView = z.object({
    kind: z.literal("recipe"),
    servings: z.number().int().min(1).max(100),
    minutes: z.number().int().min(1).max(10_000).optional(),
    ingredients: z
        .array(
            z.object({
                name,
                /** Left out for "to taste". */
                amount: z.number().positive().max(100_000).optional(),
                unit: z.string().trim().max(24).optional()
            })
        )
        .min(1)
        .max(60),
    steps: z
        .array(
            z.object({
                text: z.string().trim().min(1).max(600),
                minutes: z.number().positive().max(2_880).optional()
            })
        )
        .min(1)
        .max(30)
});

const side = z.object({ name, score: z.string().trim().max(24).optional() });
const matchView = z.object({
    kind: z.literal("match"),
    games: z
        .array(
            z.object({
                home: side,
                away: side,
                /** "Final", "67'", "Sat 21:00". */
                status: z.string().trim().min(1).max(60),
                live: z.boolean().optional(),
                detail: line.optional()
            })
        )
        .min(1)
        .max(12),
    ...sourced
});

const quoteView = z.object({
    kind: z.literal("quote"),
    symbol: z.string().trim().min(1).max(24),
    name: name.optional(),
    price: z.number().finite(),
    currency: z.string().trim().min(1).max(12),
    /** Change over the period, in the same currency and in percent. */
    change: z.number().finite().optional(),
    percent: z.number().finite().optional(),
    /** Its last values, oldest first. */
    points: z.array(z.number().finite()).min(2).max(120).optional(),
    facts: z
        .array(z.object({ label: name, value: z.string().trim().min(1).max(40) }))
        .max(8)
        .optional(),
    ...sourced
});

const timelineView = z.object({
    kind: z.literal("timeline"),
    events: z
        .array(
            z.object({
                when: z.string().trim().min(1).max(60),
                title: name,
                detail: line.optional()
            })
        )
        .min(1)
        .max(40)
});

export const cardViews = [placesView, recipeView, matchView, quoteView, timelineView] as const;
export const cardInputSchema = z.object({
    title: z.string().max(120).optional(),
    view: z.discriminatedUnion("kind", [...cardViews])
});
export const drawInputSchema = z.object({
    title: z.string().max(120).optional(),
    alt: canvasView.shape.alt,
    html: canvasView.shape.html
});

export type CanvasView = z.infer<typeof canvasView>;
export type PlacesView = z.infer<typeof placesView>;
export type RecipeView = z.infer<typeof recipeView>;
export type MatchView = z.infer<typeof matchView>;
export type QuoteView = z.infer<typeof quoteView>;
export type TimelineView = z.infer<typeof timelineView>;
export type ExtraView = CanvasView | PlacesView | RecipeView | MatchView | QuoteView | TimelineView;

/** The view `polar_draw` was called with, as it is stored; `html` alone is
 *  enough while the call is still being written. */
export function canvasOf(input: unknown, writing = false): unknown {
    const value = input as { title?: unknown; alt?: unknown; html?: unknown } | null;
    if (typeof value?.html !== "string") return null;
    return {
        ...(typeof value.title === "string" ? { title: value.title } : {}),
        view: {
            kind: "canvas",
            html: value.html,
            alt: typeof value.alt === "string" && value.alt ? value.alt : writing ? "..." : ""
        }
    };
}

/** Whether a question reads like one a card answers. English and Spanish; any
 *  other turn still finds the tool by searching. */
const CARD_WORDS =
    /\b(recipes?|cook|bake|ingredients?|restaurants?|cafes?|bars?|hotels?|museums?|places?|where (?:can|do|should) (?:i|we)|near(?:by)?|itinerary|trip|visit|scores?|match(?:es)?|league|standings|who (?:won|plays)|stocks?|shares?|price of|crypto|bitcoin|timeline|history of|chronology|recetas?|cocinar?|ingredientes?|restaurantes?|cafeter[ií]as?|bares|hoteles|museos?|sitios?|lugares?|d[oó]nde (?:puedo|podemos|comer|dormir|ir)|cerca|itinerario|viaje|visitar|partidos?|resultados?|liga|clasificaci[oó]n|qui[eé]n (?:gan[oó]|juega)|acciones|cotizaci[oó]n|bolsa|precio de|cripto|cronolog[ií]a|historia de|l[ií]nea de tiempo)\b/i;

export function wantsCard(question: string): boolean {
    return CARD_WORDS.test(question);
}

/** An amount for another number of servings, rounded as a kitchen reads it. */
export function scaled(amount: number, from: number, to: number): number {
    const value = (amount * to) / from;
    return value >= 100
        ? Math.round(value)
        : value >= 10
          ? Math.round(value * 2) / 2
          : Math.round(value * 100) / 100;
}

const flat = (value: string) => value.replace(/\s+/g, " ").trim();
const joined = (...parts: (string | undefined | null | false)[]) =>
    parts
        .filter(Boolean)
        .map((part) => flat(part as string))
        .join(" - ");

/** One of these views as Markdown, without its title. */
export function extraMarkdown(view: ExtraView): string {
    switch (view.kind) {
        case "canvas":
            return flat(view.alt);
        case "places":
            return view.items
                .map(
                    (item, index) =>
                        `${index + 1}. **${flat(item.name)}**${[
                            item.rating !== undefined && `${item.rating}/5`,
                            ...(item.facts ?? []),
                            item.address,
                            item.detail,
                            item.url
                        ]
                            .filter(Boolean)
                            .map((part) => ` - ${flat(String(part))}`)
                            .join("")}`
                )
                .join("\n");
        case "recipe":
            return [
                `Servings: ${view.servings}${view.minutes ? ` - ${view.minutes} min` : ""}`,
                "",
                ...view.ingredients.map(
                    (item) =>
                        `- ${[item.amount, item.unit, flat(item.name)].filter(Boolean).join(" ")}`
                ),
                "",
                ...view.steps.map(
                    (step, index) =>
                        `${index + 1}. ${flat(step.text)}${step.minutes ? ` (${step.minutes} min)` : ""}`
                )
            ].join("\n");
        case "match":
            return [
                ...view.games.map(
                    (game) =>
                        `- **${flat(game.home.name)}** ${game.home.score ?? ""} - ${game.away.score ?? ""} **${flat(game.away.name)}** (${joined(game.status, game.detail)})`
                ),
                "",
                `${flat(view.source)}, ${flat(view.asOf)}`
            ].join("\n");
        case "quote":
            return [
                `**${joined(view.symbol, view.name)}**: ${view.price} ${view.currency}${view.percent !== undefined ? ` (${view.percent > 0 ? "+" : ""}${view.percent}%)` : ""}`,
                ...(view.facts ?? []).map((fact) => `- ${flat(fact.label)}: ${flat(fact.value)}`),
                "",
                `${flat(view.source)}, ${flat(view.asOf)}`
            ].join("\n");
        case "timeline":
            return view.events
                .map((event) => `- **${flat(event.when)}**: ${joined(event.title, event.detail)}`)
                .join("\n");
    }
}
