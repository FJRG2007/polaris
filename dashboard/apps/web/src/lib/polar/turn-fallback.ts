/**
 * Whether a chat turn hands itself to the next model when the one answering it
 * cannot: out of credit, a refused key, a rate limit, an outage, a model gone
 * (`isRoutable` in `router/chain.ts`).
 *
 * A model Polar chose - Automatic, Polar's or an agent's own list, the first
 * model offered when the one picked was retired - is a means to an answer, so
 * the turn walks on to the next one that fits. A model the person picked by
 * hand is asked on its own keys (and the same model elsewhere) and nothing
 * else, unless they switched `pinnedFallsBack` on: then the fallback list
 * they configured, the free stand-in and Automatic follow, and the answer
 * names who answered. Off is the default, the way Claude Code, Cursor,
 * OpenCode and OpenRouter treat a model named on purpose; with it on the
 * technique is OpenRouter's `models` fallback list: the same request, retried
 * down an ordered list on a provider error.
 *
 * Pure and isomorphic.
 */

import { isAutomatic, type ModelChoice } from "@/lib/polar/shared";

type Named = Pick<ModelChoice, "provider" | "model">;

/** Whether the person picked the model answering this turn by hand. */
export function pinnedByHand(picked: Named, answering: Named): boolean {
    if (isAutomatic(picked)) return false;
    return picked.provider === answering.provider && picked.model === answering.model;
}

/**
 * Whether a model named by hand may hand its turn to another model: never for
 * an exact pick (a caller that cannot show who answered), always when the
 * caller asks for its configured routing (`fallBack`), else as the person's
 * `pinnedFallsBack` says. Governs the fallback list and the free stand-in
 * alike, so "off" means the picked model or nothing.
 */
export function pickedStandsIn(options: { exact?: boolean; fallBack?: boolean }, pinnedFallsBack: boolean): boolean {
    if (options.exact) return false;
    return pinnedFallsBack || options.fallBack === true;
}

/**
 * The choice the composer moves to once another model answered a turn the
 * person had pinned to one: the model that answered, so the next message goes
 * where the last answer came from and the picker never names a model that did
 * not answer. Null to stay: Automatic (standing in is what it does), nothing
 * answered in its place, or the composer already shows that model.
 */
export function choiceAfterAnswer(current: ModelChoice | null, answeredWith: unknown): ModelChoice | null {
    if (!current || isAutomatic(current)) return null;
    if (!answeredWith || typeof answeredWith !== "object") return null;
    const { provider, model } = answeredWith as { provider?: unknown; model?: unknown };
    if (typeof provider !== "string" || typeof model !== "string" || !provider || !model) return null;
    if (provider === current.provider && model === current.model) return null;
    if (isAutomatic({ provider, model })) return null;
    return { ...current, provider, model, payer: null };
}

/**
 * The choices a turn moves on to after the one answering it, in order: the
 * rest of the list it was resolved from, then Automatic unless the list is all
 * the turn may use. Only Automatic for a model picked by hand.
 */
export function turnStandIns(
    picked: ModelChoice,
    tries: readonly ModelChoice[],
    answering: ModelChoice,
    keepsToList: boolean,
    automatic: ModelChoice,
    pinnedFallsBack = true
): ModelChoice[] {
    if (pinnedByHand(picked, answering)) return pinnedFallsBack && !keepsToList ? [automatic] : [];
    const at = tries.findIndex(
        (entry) => entry.provider === answering.provider && entry.model === answering.model
    );
    const later = (at >= 0 ? tries.slice(at + 1) : []).filter((entry) => !isAutomatic(entry));
    return keepsToList || isAutomatic(answering) ? later : [...later, automatic];
}
