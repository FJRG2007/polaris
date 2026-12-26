/**
 * The steps of a Polaris Desktop custom action that run in Polaris itself
 * (docs/device-plugins.md, "Custom actions"): an automation by hand, or one
 * action of the catalog a Stream Deck key can be set to - core's, the
 * installed apps', and every MCP tool that changes something.
 *
 * A press arrives on the person's own session, not with a deck's key, and is
 * held to the same closed list of permissions a deck may ask for (plus
 * running automations), each kept only while the person holds it right now.
 * The catalog the editor offers and the check on every press are the same
 * function as the deck's, so a step reaches nothing its person could not reach
 * from the screen, and nothing a deck key could not.
 *
 * Server-only.
 */

import { DECK_SCOPES } from "./scopes";
import { callTool } from "./tool-call";
import type { Permission } from "@polaris/core";
import { translatorFor } from "@/lib/i18n/translate";
import { getUserLocale } from "@/lib/i18n/locale-service";
import { sessionCan, type SessionUser } from "@/lib/session";
import type { PolarisStep } from "@polaris/core/device-plugins";
import type { DeckActionKind, DeckActionView, DeckCaller } from "./types";
import { deckCatalogue, runDeckAction, turnDial, type DeckWords, type DialTurn } from "./deck-service";

/** What a step may reach: a deck's list, and running automations. */
export const DEVICE_STEP_SCOPES: readonly Permission[] = [...DECK_SCOPES, "automations.use"] as Permission[];

/** The kinds a step can be: one that does something when pressed. A state
 *  only shows, a dial needs a turn and a page opens from the launcher step. */
export const DEVICE_STEP_KINDS: readonly DeckActionKind[] = ["run", "toggle"];

/** The automations one page of the picker carries. */
export const AUTOMATION_PAGE = 50;

/** The session as a deck caller, holding only those of the step scopes its person holds now. */
export async function deviceStepCaller(user: SessionUser): Promise<DeckCaller> {
    const [held, locale] = await Promise.all([
        Promise.all(DEVICE_STEP_SCOPES.map((scope) => sessionCan(user, scope))),
        getUserLocale(user.id)
    ]);
    return {
        userId: user.id,
        isAdmin: user.isAdmin,
        keyId: null,
        scopes: DEVICE_STEP_SCOPES.filter((_, index) => held[index]),
        locale,
        via: "device"
    };
}

/** The words the catalog and the refusals are read in: the deck's, with the
 *  refusals written for a custom action rather than for a deck's key. */
export function deviceStepWords(caller: Pick<DeckCaller, "locale">): DeckWords {
    const words = translatorFor(caller.locale, "api") as unknown as DeckWords;
    return (key, values) => words(key.startsWith("deck.errors.") ? `deviceSteps.errors.${key.slice("deck.errors.".length)}` : key, values);
}

/** Whether the caller may run automations, for the editor to offer the step at all. */
export function mayRunAutomations(caller: DeckCaller): boolean {
    return caller.scopes.includes("automations.use");
}

/** The actions a step can be set to, in the person's words. */
export async function deviceStepActions(caller: DeckCaller): Promise<DeckActionView[]> {
    const all = await deckCatalogue(caller, deviceStepWords(caller));
    return all.filter((action) => DEVICE_STEP_KINDS.includes(action.kind));
}

/** The dials a device's knob can be set to, each with the devices the person may work. */
export async function deviceDialActions(caller: DeckCaller): Promise<DeckActionView[]> {
    return (await deckCatalogue(caller, deviceStepWords(caller))).filter((action) => action.kind === "dial");
}

/** Turn or push a device's knob. Every check runs again here. */
export async function turnDeviceDial(caller: DeckCaller, turn: DialTurn) {
    return turnDial(caller, turn, deviceStepWords(caller));
}

export interface AutomationChoice {
    readonly id: string;
    readonly name: string;
    /** Published and switched on: what a run by hand needs. */
    readonly ready: boolean;
}

/** One page of the automations the person can see, narrowed by `query`. */
export async function deviceStepAutomations(
    caller: DeckCaller,
    query: string,
    offset: number
): Promise<{ items: AutomationChoice[]; next: number | null }> {
    if (!mayRunAutomations(caller)) return { items: [], next: null };
    const outcome = await callTool(caller, "automations_list", { query, offset, limit: AUTOMATION_PAGE });
    if (!outcome.ok) return { items: [], next: null };
    const page = outcome.structured as {
        automations?: { id: string; name: string; published: boolean; enabled: boolean }[];
        nextOffset?: number | null;
    } | null;
    return {
        items: (page?.automations ?? []).map((row) => ({ id: row.id, name: row.name, ready: row.published && row.enabled })),
        next: typeof page?.nextOffset === "number" ? page.nextOffset : null
    };
}

/** What a step answers: done, or the sentence the person is shown. */
export type DeviceStepResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

/** Run one step. Every check runs again here: the catalog the editor showed may be older. */
export async function runDeviceStep(caller: DeckCaller, step: PolarisStep): Promise<DeviceStepResult> {
    const words = deviceStepWords(caller);
    if (step.kind === "automation") {
        if (!mayRunAutomations(caller)) return { ok: false, message: words("deck.errors.notAllowed") };
        // The Run by hand trigger, as the automation's own Run button does.
        const outcome = await callTool(caller, "automations_run", { automation: step.automation });
        return outcome.ok ? { ok: true } : { ok: false, message: outcome.message ?? words("deck.errors.refused") };
    }
    const result = await runDeckAction(caller, { action: step.action, options: step.options }, words);
    return result.ok ? { ok: true } : { ok: false, message: result.message };
}
