/**
 * A browser already past every New Year: on the night itself the countdown card
 * and the full-screen greeting sit over the very buttons a scenario presses.
 */

import type { BrowserContext } from "playwright";

export async function pastNewYear(context: BrowserContext): Promise<BrowserContext> {
    await context.addInitScript(() => window.localStorage.setItem("polaris.newYearSeen", "9999"));
    return context;
}
