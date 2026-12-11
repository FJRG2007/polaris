import { z } from "zod";

/** How long a calculation is kept: Raycast's calculator history keeps three months. */
export const HISTORY_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
/** The most calculations kept, so the stored list stays small however much is calculated. */
export const HISTORY_MAX = 200;
/** Where the launcher page keeps it (its own origin's storage, on this device only). */
export const HISTORY_STORAGE_KEY = "polaris.launcher.calculator-history";

const entrySchema = z.object({ question: z.string().min(1).max(500), answer: z.string().min(1).max(500), at: z.number().int().nonnegative() });
export type CalculationEntry = z.infer<typeof entrySchema>;

/** The entries still inside their three months, newest first, at most `HISTORY_MAX`. */
export function pruneHistory(entries: readonly CalculationEntry[], now: number): CalculationEntry[] {
    return entries
        .filter((entry) => entry.at <= now && now - entry.at < HISTORY_KEEP_MS)
        .sort((a, b) => b.at - a.at)
        .slice(0, HISTORY_MAX);
}

/** `entries` with a calculation added on top; the same question and answer asked again moves up rather than repeating. */
export function recordCalculation(entries: readonly CalculationEntry[], question: string, answer: string, now: number): CalculationEntry[] {
    const asked = question.trim().slice(0, 500);
    const shown = answer.trim().slice(0, 500);
    if (!asked || !shown) return pruneHistory(entries, now);
    const rest = entries.filter((entry) => entry.question !== asked || entry.answer !== shown);
    return pruneHistory([{ question: asked, answer: shown, at: now }, ...rest], now);
}

/** The stored text read back; anything that is not a list of entries is an empty history, a bad entry is dropped. */
export function parseHistory(raw: string | null, now: number): CalculationEntry[] {
    if (!raw) return [];
    let data: unknown;
    try {
        data = JSON.parse(raw);
    } catch {
        return [];
    }
    if (!Array.isArray(data)) return [];
    const kept: CalculationEntry[] = [];
    for (const item of data) {
        const parsed = entrySchema.safeParse(item);
        if (parsed.success) kept.push(parsed.data);
    }
    return pruneHistory(kept, now);
}

/** The entries whose question or answer holds `text`, in the order given. */
export function searchHistory(entries: readonly CalculationEntry[], text: string): CalculationEntry[] {
    const needle = text.trim().toLowerCase();
    return needle ? entries.filter((entry) => `${entry.question} ${entry.answer}`.toLowerCase().includes(needle)) : [...entries];
}

/** "2+3 = 5": the question and its answer as one line, what Raycast's Copy Question and Answer puts on the clipboard. */
export function questionAndAnswer(question: string, answer: string): string {
    return `${question.trim()} = ${answer.trim()}`;
}
