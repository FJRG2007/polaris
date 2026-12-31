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

const source = calc.rateSource((url, init) => net.fetch(url, init), "launcher");

/** The answer to what was typed, reading the rates first when money is in it
 *  and none are in memory yet. Never waited on: the answer says so, and
 *  `onRates` hears when they land. */
export function answerWithRates(text: string, onRates: () => void = () => undefined): QuickAnswer | null {
    const ans = lastAnswer;
    const answer = answerFor(text, ans, onRates);
    // `ans` stays the answer it was while it is being used: editing "ans*2"
    // must not move `ans` under the reader's hands.
    if (answer && !answer.unavailable && !/\bans\b/i.test(text)) lastAnswer = answer.copy ?? answer.value;
    return answer;
}

/** The last answer shown, as plain digits: what `ans` means. */
let lastAnswer: string | null = null;

function answerFor(text: string, ans: string | null, onRates: () => void): QuickAnswer | null {
    const first = quickAnswer(text, { now: Date.now(), rates: source.current(), ans });
    if (first?.money) {
        const had = source.current();
        // Reads the feed only when it is due; old rates answer now and are refreshed behind.
        void source.rates().then((rates) => {
            if (rates && rates !== had) onRates();
        }, () => undefined);
    }
    return first;
}
