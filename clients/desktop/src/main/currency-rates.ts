/**
 * Exchange rates for the launcher's calculator ("100 usd in gbp"), read from
 * the same public feed and kept by the same rules as the dashboard's server
 * (`@polaris/core` `rateSource`): asked only once money is typed, kept in
 * memory for hours, the last good rates kept when the feed is down. It works
 * with no Polaris connected, so the launcher answers what the panel does.
 */

import { net } from "electron";
import * as calc from "@polaris/core/calculate";
import { quickAnswer, type QuickAnswer } from "@/shared/quick-answer";

/** How long a keystroke waits for the very first read of the feed. */
const FIRST_READ_WAIT_MS = 1500;

const source = calc.rateSource((url, init) => net.fetch(url, init), "launcher");

/** The answer to what was typed, reading the rates first when money is in it
 *  and none are in memory yet; a read already tried and failed is not waited on. */
export async function answerWithRates(text: string): Promise<QuickAnswer | null> {
    const ans = lastAnswer;
    const answer = await answerFor(text, ans);
    // `ans` stays the answer it was while it is being used: editing "ans*2"
    // must not move `ans` under the reader's hands.
    if (answer && !answer.unavailable && !/\bans\b/i.test(text)) lastAnswer = answer.copy ?? answer.value;
    return answer;
}

/** The last answer shown, as plain digits: what `ans` means. */
let lastAnswer: string | null = null;

async function answerFor(text: string, ans: string | null): Promise<QuickAnswer | null> {
    const first = quickAnswer(text, { now: Date.now(), rates: source.current(), ans });
    if (!first?.money) return first;
    const had = source.current();
    // At once when rates are in memory (old ones are refreshed behind); only
    // the first read is waited on, and briefly: a slow feed answers the next keystroke.
    const rates = await Promise.race([source.rates(), new Promise<null>((resolve) => setTimeout(resolve, FIRST_READ_WAIT_MS, null))]);
    return rates === had ? first : quickAnswer(text, { now: Date.now(), rates, ans });
}
