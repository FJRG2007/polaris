/**
 * The tool Polar draws a view with (`visuals.ts`). It changes nothing, so it
 * never asks for an approval; its input is the view, checked against the
 * catalog before the call counts, and its answer only tells the model the
 * view is on screen, so it carries on in words instead of repeating it.
 *
 * Server-only by use.
 */

import { tool, type ToolSet } from "ai";
import { polarInputSchema } from "@/lib/polar/tool-input";
import * as extras from "@/lib/polar/visual-extras";
import type { CatalogEntry } from "@/lib/polar/tool-relevance";
import { POLAR_VISUAL_TOOL, polarVisualSchema } from "@/lib/polar/visuals";

const DESCRIPTION = [
    "Show the person a table, chart, row of figures, steps, comparison, small diagram, calculator or answer card inside your answer, drawn by Polaris.",
    "Use it when a picture is clearer than prose: options compared across several criteria, numbers over time or across items, 4+ items that share fields, an ordered procedure, how parts connect, or a sum the person will want to try with their own numbers.",
    "Do not use it for a single fact, a short list, or anything a sentence says as well. One view per idea; keep labels short.",
    "Kinds: table (columns + rows of cells), chart (type bar, line, area, stacked, or pie for shares of a whole; categories on the x axis - dates as YYYY-MM-DD for a line over time - and up to 4 series with one value per category), stats (up to 8 figures), steps, comparison (2-5 options, rows of one value per option, optional pick = index of the recommended option), diagram (nodes with ids and edges between them), calculator (number fields with ids, and outputs whose formula uses those ids with + - * / % ^, parentheses, min max round floor ceil abs sqrt log exp pow).",
    'Answer cards, used instead of plain text whenever the question is one of these: translation (asked to translate text: from = BCP 47 tag of the source, or "detected", to = target tag, source, your translation, up to 3 alternatives, notes for formality or nuance); weather (only for a forecast you were given outside polar_weather, whose own result is already drawn: copy place, asOf, units, current and days exactly; never invented figures); time (the time now in another city or zone, or a time converted between zones: places with a label and an IANA zone such as Europe/Madrid, the first being the reference; at = YYYY-MM-DDTHH:mm wall time in the first place when converting, left out for now); conversion (type unit: from and to with value and unit symbol, and a one-line formula such as 1 mi = 1.609344 km; type currency: ISO 4217 codes, rate, and the source and asOf date of a rate you were given - never draw a currency rate you do not have from a source).',
    "Write the surrounding explanation as normal text; do not restate every value of the view in words."
].join(" ");

const DRAW_DESCRIPTION = [
    "Draw your own picture or small interactive piece inside the answer: an explanation that is easier to see or to play with than to read, such as how something moves or is built, a labeled drawing, a simulation with sliders, a map of ideas.",
    "Use polar_show first when one of its views fits. Never for plain text, a whole app or a file the person asked for.",
    "html is a fragment, not a page: markup, then <style>, then <script> last. Everything inline: no address can be loaded, so no libraries, web fonts or remote images. It must fit any width from 320px, without vh units or fixed positions.",
    "Colors only from these variables, which follow the person's theme: --text, --muted, --border, --surface, --accent, --good, --warning, --bad and --series-1 to --series-6. Transparent background, no outer frame or title: the chat draws those.",
    "polar.ask('...') called from a button sends that question as the person's next message.",
    "Write title and alt (what it shows, in words) before html, then explain in normal text."
].join(" ");

const CARD_DESCRIPTION =
    "Show an answer card: places (what to visit, eat at or book, with lat/lon when a source gave them), recipe (amounts as numbers for the stated servings; minutes on a step that needs a timer), match (scores or fixtures), quote (a stock, fund or currency price; points = its recent values, oldest first), timeline (dated events in order). Only facts you know or were given by a source; a match or a quote always comes from a source read now, named in source with its time in asOf, never from memory.";

/** How the cards are listed for `find_tools`. */
export const POLAR_CARD_ENTRY = {
    name: extras.POLAR_CARD_TOOL,
    description:
        "Show places on a map, a recipe, match scores, a stock price or a timeline as a card.",
    category: "polaris"
} as const satisfies CatalogEntry;

const shown = { ok: true, text: "Shown to the person." };

/** The model's own drawing: always at hand, since its schema is three fields. */
export function polarDrawTools(): ToolSet {
    return {
        [extras.POLAR_DRAW_TOOL]: tool({
            description: DRAW_DESCRIPTION,
            inputSchema: polarInputSchema(extras.drawInputSchema),
            execute: async () => shown
        })
    };
}

/** The cards, offered to a question they answer (`wantsCard`). */
export function polarCardTools(): ToolSet {
    return {
        [extras.POLAR_CARD_TOOL]: tool({
            description: CARD_DESCRIPTION,
            inputSchema: polarInputSchema(extras.cardInputSchema),
            execute: async () => shown
        })
    };
}

export function polarVisualTools(): ToolSet {
    return {
        [POLAR_VISUAL_TOOL]: tool({
            description: DESCRIPTION,
            inputSchema: polarInputSchema(polarVisualSchema),
            async execute() {
                return shown;
            }
        })
    };
}
