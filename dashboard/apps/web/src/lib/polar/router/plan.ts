/**
 * The steps a call walks, in order, and the model that walks them.
 *
 * 1. The model chosen, on each key held for its provider - the person's own
 *    in their order, then the deployment's when they may spend it.
 * 2. Whatever the caller adds after it: the person's fallback list
 *    (`routing.ts`), and for Automatic its own stand-ins.
 *
 * A key that has spent its own day or month allowance is left out; a key the
 * deployment shares is only a fallback while the administrator's ceilings
 * leave room. The plan is capped, because every step is a call a failing turn
 * may make.
 *
 * Server-only.
 */

import { spentKeys } from "@/lib/polar/router/limits";
import type { RouteReasoning } from "@/lib/polar/routing";
import { wrapLanguageModel, type LanguageModel } from "ai";
import type { PolarModelOption } from "@/lib/polar/models";
import type { ChatCredential } from "@/lib/agents/model-keys";
import type { FailureKind } from "@/lib/polar/provider-failure";
import {
    routeMiddleware,
    type HandoffFrom,
    type RouteStep,
    type StepTiming
} from "@/lib/polar/router/chain";
import { noteStepStats } from "@/lib/polar/router/stats";
import { noteRouteOutcome } from "@/lib/polar/router/outcomes";
import { handoffNote, noteSticky } from "@/lib/polar/router/sticky";
import { isFreeModel, polarOutputTokens, type LanguageModelV4 } from "@/lib/polar/credit";
import { controlTagsMiddleware } from "@/lib/polar/control-tags";
import { mayReadImages } from "@/lib/polar/router/capabilities";
import { toolImagesMiddleware } from "@/lib/polar/router/tool-images";
import { guardModel, isGuarded, markGuarded } from "@/lib/polar/rules/guard";
import { toolRescueMiddleware } from "@/lib/polar/quality/rescue-middleware";

/** Most steps one call may walk. */
export const STEPS_MOST = 16;

/**
 * At most `most` of `steps`, in their order, keeping a place for every key:
 * a key's first step is always kept, and a further step of a key already
 * planned only while the keys still to come keep their place. A long list of
 * one provider's models can then never push the person's other providers out
 * of the plan. Pure.
 */
export function breadthFirst<T extends Pick<RouteStep, "provider" | "keyId">>(
    steps: readonly T[],
    most = STEPS_MOST
): T[] {
    if (steps.length <= most) return [...steps];
    const keyOf = (step: T) => step.keyId ?? `${step.provider}#`;
    const firsts = new Set<number>();
    const seenKeys = new Set<string>();
    for (const [index, step] of steps.entries()) {
        const key = keyOf(step);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        firsts.add(index);
    }
    let firstsLeft = Math.min(firsts.size, most);
    const kept: T[] = [];
    for (const [index, step] of steps.entries()) {
        if (kept.length >= most) break;
        if (firsts.has(index)) {
            if (firstsLeft === 0) continue;
            kept.push(step);
            firstsLeft--;
        } else if (kept.length + firstsLeft < most) {
            kept.push(step);
        }
    }
    return kept;
}

/** One step with what it was built from, so the caller can name who answered. */
export interface PlannedStep extends RouteStep {
    option: PolarModelOption;
    credential: ChatCredential;
    groupId?: string;
}

/** A model to plan: the option, the keys it may spend, the effort it runs at. */
export interface PlanEntry {
    option: PolarModelOption;
    credentials: readonly ChatCredential[];
    reasoning?: RouteReasoning;
    /** The model group this entry is a member of; its usage counts there. */
    groupId?: string;
    /** Builds the AI SDK model for one key. */
    build: (credential: ChatCredential) => LanguageModel;
}

/** One step for one key. Its model is built once, when first asked, and every
 *  answer it gives has its control markup taken out (`control-tags.ts`), so
 *  the router, the stored answer and every preview read the same text. */
export function plannedStep(entry: PlanEntry, credential: ChatCredential): PlannedStep {
    let built: LanguageModel | null = null;
    return {
        option: entry.option,
        credential,
        groupId: entry.groupId,
        model: () => {
            if (built) return built as LanguageModelV4;
            const raw = entry.build(credential) as LanguageModelV4;
            const wrapped = wrapLanguageModel({
                model: raw,
                // Outermost first: calls written as text are read back once the
                // control markup is out (`quality/rescue-middleware.ts`).
                middleware: [
                    toolRescueMiddleware,
                    controlTagsMiddleware,
                    toolImagesMiddleware(mayReadImages(entry.option))
                ]
            });
            // A step over an already routed model is checked inside it.
            if (isGuarded(raw)) markGuarded(wrapped);
            built = wrapped;
            return wrapped as LanguageModelV4;
        },
        modelId: entry.option.model,
        provider: entry.option.provider,
        free: isFreeModel(entry.option),
        reasoning: entry.option.reasoning,
        outputTokens: polarOutputTokens(entry.option),
        reads: entry.option,
        contextTokens: entry.option.providerContextTokens ?? entry.option.contextTokens,
        keyId: credential.keyId,
        limits: credential.limits,
        coolingUntil: credential.coolingUntil,
        coolingReason: credential.coolingReason,
        routeReasoning: entry.reasoning ?? "inherit"
    };
}

/**
 * The steps for these entries, in order: each entry's keys in theirs, minus
 * keys that spent their allowance, minus the deployment's keys when there is no
 * room on them (`sharedRoom`, asked once and only when such a key is a
 * fallback), minus a model on a key already planned. When every key of the
 * first entry is spent, its first key stays as a step that refuses at once, so
 * the turn says the key is at its limit rather than that it has none.
 */
export async function planSteps(
    entries: readonly PlanEntry[],
    sharedRoom: () => Promise<boolean>
): Promise<PlannedStep[]> {
    const spent = await spentKeys(entries.flatMap((entry) => entry.credentials));
    let room: boolean | null = null;
    const steps: PlannedStep[] = [];
    const seen = new Set<string>();
    for (const [position, entry] of entries.entries()) {
        for (const credential of entry.credentials) {
            const id = `${credential.keyId ?? credential.provider}/${entry.option.model}`;
            if (seen.has(id)) continue;
            if (credential.keyId && spent.has(credential.keyId)) continue;
            const first = position === 0 && steps.length === 0;
            if (credential.source === "instance" && !first) {
                room ??= await sharedRoom();
                if (!room) continue;
            }
            seen.add(id);
            steps.push(plannedStep(entry, credential));
        }
    }
    const lead = entries[0];
    if (steps.length === 0 && lead?.credentials[0]) {
        steps.push({ ...plannedStep(lead, lead.credentials[0]), spent: true });
    }
    return breadthFirst(steps);
}

/**
 * Who a routed call is for and where it came from, read when its steps are
 * recorded. Set by the caller - after planning, before the call - since the
 * plan is made before the caller knows all of it.
 */
export interface RouteContext {
    /** The person the call is for; with none, nothing is recorded per person. */
    userId?: string;
    /** "chat", "helper", "api", ... */
    surface?: string;
    /** The conversation this call continues (`sticky.ts`): whoever answers is
     *  remembered for its next turn. */
    conversation?: string | null;
    /** The model that answered the conversation's last turn; a different step
     *  answering is told it is taking over. */
    handoff?: HandoffFrom | null;
    /** The caller can put a rule's question to the person and send again
     *  (`rules/guard.ts`). Without it, a rule that asks refuses. */
    canAsk?: boolean;
}

/** One step a call asked, with what it did. */
export interface RouteAttempt {
    step: PlannedStep;
    timing: StepTiming;
}

/** Most attempts a call keeps for its headers. */
const ATTEMPTS_MOST = STEPS_MOST * 2;

/** The routed model for a plan, and how to ask who answered. */
export interface RoutedModel {
    /** Who the call is for; the caller fills it in (`RouteContext`). */
    context: RouteContext;
    /** Every step asked so far, refused or answering, in order. */
    attempts: () => readonly RouteAttempt[];
    model: LanguageModel;
    steps: readonly PlannedStep[];
    /** The step that answered, once one has. */
    answered: () => PlannedStep | null;
    /** The refusal that moved the call off the first step, when one did. */
    firstRefusal: () => FailureKind | null;
    /** Every refusal of the turn since the last answer, in order, with the
     *  step it came from. */
    refusals: () => ReadonlyArray<{ step: PlannedStep; kind: FailureKind }>;
    /** The refusals the answering step was reached past, in order: what a
     *  stand-in's answer says the models before it could not do. */
    passedOver: () => ReadonlyArray<{ step: PlannedStep; kind: FailureKind }>;
}

export function routedModel(
    steps: readonly PlannedStep[],
    onRefused?: (kind: FailureKind, step: PlannedStep) => void,
    firstYields = false,
    context: RouteContext = {}
): RoutedModel {
    const attempts: RouteAttempt[] = [];
    let answeredAt: number | null = null;
    let refusal: FailureKind | null = null;
    const trail: Array<{ step: PlannedStep; kind: FailureKind }> = [];
    let passed: Array<{ step: PlannedStep; kind: FailureKind }> = [];
    // Every step is held to the rules for the provider and model it asks
    // (`rules/guard.ts`); who it is for is read at call time.
    const checked = steps.map((step) => ({
        ...step,
        model: () => {
            const built = step.model();
            if (isGuarded(built)) return built;
            return guardModel(built, () => ({
                userId: context.userId ?? null,
                surface: context.surface ?? "chat",
                canAsk: context.canAsk ?? false,
                provider: step.provider,
                model: step.modelId,
                costInput: step.option.costInput
            }));
        }
    }));
    const head = checked[0]!;
    // Wrapped even for one step: the router is also what cools a refused key
    // down, holds a key to its own allowance and notes the one that answered.
    const model = wrapLanguageModel({
        model: head.model(),
        middleware: routeMiddleware(checked, {
            firstYields,
            handoff: () => context.handoff ?? null,
            handoffNote,
            onOutcome: (index, timing) => {
                const step = steps[index]!;
                if (attempts.length < ATTEMPTS_MOST) attempts.push({ step, timing });
                // Off the turn's path: both only push onto bounded memory.
                noteStepStats({
                    provider: step.provider,
                    model: step.modelId,
                    kind: timing.kind,
                    latencyMs: timing.latencyMs,
                    ttftMs: timing.ttftMs
                });
                if (context.userId) {
                    noteRouteOutcome({
                        userId: context.userId,
                        provider: step.provider,
                        model: step.modelId,
                        keyId: step.keyId ?? null,
                        kind: timing.kind,
                        latencyMs: timing.latencyMs,
                        surface: context.surface ?? "chat"
                    });
                }
            },
            onAnswered: (index, first) => {
                answeredAt = index;
                refusal = first;
                if (context.userId && context.conversation) {
                    const step = steps[index]!;
                    noteSticky(context.userId, context.conversation, {
                        provider: step.provider,
                        model: step.modelId
                    });
                }
                // What was refused before this answer did not stop the turn:
                // a later failure lists only what refused after it, and the
                // answer names what it stood in for.
                if (trail.length > 0) passed = trail.splice(0);
            },
            onRefused: (kind, index) => {
                refusal ??= kind;
                if (trail.length < STEPS_MOST * 2) trail.push({ step: steps[index]!, kind });
                onRefused?.(kind, steps[index]!);
            }
        })
    }) as LanguageModel;
    markGuarded(model as object);
    return {
        model,
        steps,
        context,
        attempts: () => attempts,
        answered: () => (answeredAt === null ? null : steps[answeredAt]!),
        firstRefusal: () => refusal,
        refusals: () => trail,
        passedOver: () => passed
    };
}
