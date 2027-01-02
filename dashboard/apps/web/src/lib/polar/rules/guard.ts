/**
 * Where the rules meet the models. Every language model Polar builds is wrapped
 * here (`router/plan.ts`), so each step the router may ask is checked for the
 * provider and model that step is; the calls that are not a chat model
 * (embeddings, pictures, speech) come through `guardTexts`.
 *
 * Nothing a request says can switch this off.
 *
 * Server-only.
 */

import { wrapLanguageModel } from "ai";
import { createHash } from "node:crypto";
import { rulesDb } from "@/lib/polar/rules/db";
import { noteMatches } from "@/lib/polar/rules/matches";
import type { Phase, Rule } from "@/lib/polar/rules/schema";
import * as gate from "@/lib/polar/checkpoints/gate";
import { ruleScope, withRuleScope } from "@/lib/polar/rules/scope";
import { activeRules, subjectOfCall } from "@/lib/polar/rules/store";
import { StepBudget } from "@/lib/polar/rules/regex";
import { blocked, RuleStop, unavailable } from "@/lib/polar/rules/errors";
import { checkPrompt, promptSize, type CallFacts } from "@/lib/polar/rules/prompt";
import type { ActiveCheck } from "@/lib/polar/checkpoints/store";
import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider";
import { applicable, decide, Redactor, type Decision } from "@/lib/polar/rules/engine";
import { checkContent, guardStream, type OutputChecks } from "@/lib/polar/rules/output";

/** How long a person's "send anyway" covers the same text. */
const GRANT_MS = 15 * 60_000;

export interface GuardedCall {
    userId: string | null;
    surface: string;
    /** The caller can put a question to the person and send again. */
    canAsk: boolean;
    provider: string;
    model: string;
    /** USD per million input tokens, when the catalog knows it. */
    costInput: number | null;
}

const guarded = new WeakSet<object>();
export const isGuarded = (model: object): boolean => guarded.has(model);
export const markGuarded = <T extends object>(model: T): T => (guarded.add(model), model);

const askToken = (rule: Rule, text: string): string =>
    createHash("sha256").update(`${rule.id}\n${rule.version}\n${text}`).digest("hex");

async function grantsOf(userId: string | null): Promise<Set<string>> {
    if (!userId) return new Set();
    try {
        const rows = await rulesDb().polarRuleGrant.findMany({
            where: { userId, expiresAt: { gt: new Date() } }
        });
        return new Set(rows.map((row) => row.ask));
    } catch {
        // Nothing approved is the closed reading.
        return new Set();
    }
}

/** The person's "send anyway" for one question they were asked. */
export async function grantRuleAsk(userId: string, ask: string): Promise<void> {
    const expiresAt = new Date(Date.now() + GRANT_MS);
    await rulesDb().polarRuleGrant.upsert({
        where: { userId_ask: { userId, ask } },
        create: { userId, ask, expiresAt },
        update: { expiresAt }
    });
}

function askStop(rule: Rule, text: string, canAsk: boolean): RuleStop {
    const about = { id: rule.id, name: rule.name, message: rule.definition.message };
    const question =
        rule.definition.message || `The rule "${rule.name}" asks you to confirm this first.`;
    return canAsk
        ? new RuleStop("rule_ask", question, about, askToken(rule, text))
        : new RuleStop(
              "rule_blocked",
              `${question} It needs your approval, which cannot be asked for here.`,
              about
          );
}

async function rulesFor(userId: string | null, provider: string, model: string): Promise<Rule[]> {
    const { apiKeyId = null, agentId = null } = ruleScope();
    const subject = await subjectOfCall(userId, apiKeyId, agentId);
    const rules = applicable(await activeRules(subject), subject, provider, model);
    // A rule that no longer reads cannot be enforced, so it closes.
    if (rules.some((rule) => rule.unreadable)) throw unavailable();
    return rules;
}

const noter =
    (call: Pick<GuardedCall, "userId" | "surface" | "provider" | "model">) =>
    (phase: Phase, decision: Decision) =>
        noteMatches(decision.matched, {
            phase,
            userId: call.userId,
            surface: call.surface,
            provider: call.provider,
            model: call.model
        });

function factsOf(call: GuardedCall, size: number): CallFacts {
    const cost = call.costInput === null ? null : (size / 4 / 1_000_000) * call.costInput;
    const budget = new StepBudget();
    return { provider: call.provider, model: call.model, size, cost, now: new Date(), budget };
}

type Target = { rule: Rule; model: LanguageModelV4 };

/** What a call goes on with: where it goes, or what is sent and checked. */
type Ready =
    | { route: Target }
    | { route?: undefined; params: LanguageModelV4CallOptions; checks: OutputChecks | null; external: ActiveCheck[] };

/** The model a route rule sends the call to, guarded like any other. */
async function routeTarget(rule: Rule, call: GuardedCall): Promise<Target> {
    const to = rule.definition.routeTo!;
    if (!call.userId || ruleScope().routed) throw blocked(rule);
    const models = await import("@/lib/polar/models");
    const resolved = await models.resolvePolarModel(
        call.userId,
        {
            kind: "language",
            provider: to.provider,
            model: to.model,
            intelligence: "balanced",
            payer: null
        },
        undefined,
        undefined,
        { exact: true }
    );
    // A model the rule names and this person cannot use: nothing else is sent.
    if (typeof resolved === "string") throw blocked(rule);
    if (resolved.routed) {
        Object.assign(resolved.routed.context, { surface: call.surface, canAsk: call.canAsk });
    }
    return { rule, model: resolved.model as LanguageModelV4 };
}

/** The rules first, then the company's own checks over what the rules left. */
async function prepare(call: GuardedCall, params: LanguageModelV4CallOptions): Promise<Ready> {
    const ruled = await applyRules(call, params);
    if (ruled?.route) return ruled;
    const external = await gate.checksFor(call.userId);
    const sent = ruled?.params ?? params;
    const prompt = await gate.checkSent(external, call, sent.prompt, params.abortSignal);
    return { params: { ...sent, prompt }, checks: ruled?.checks ?? null, external };
}

async function applyRules(call: GuardedCall, params: LanguageModelV4CallOptions) {
    const rules = await rulesFor(call.userId, call.provider, call.model);
    if (!rules.length) return null;
    const redactor = new Redactor();
    const facts = factsOf(call, promptSize(params.prompt));
    const approved = rules.some((rule) => rule.definition.action === "ask")
        ? await grantsOf(call.userId)
        : null;
    const outcome = await checkPrompt(rules, params.prompt, facts, redactor, (rule, text) =>
        Boolean(approved?.has(askToken(rule, text)))
    );
    const note = noter(call);
    outcome.decisions.forEach((entry) => note(entry.phase, entry.decision));
    if (outcome.block) throw blocked(outcome.block);
    if (outcome.ask) throw askStop(outcome.ask.rule, outcome.ask.text, call.canAsk);
    const to = outcome.route?.definition.routeTo;
    if (to && (to.provider !== call.provider || to.model !== call.model)) {
        return { route: await routeTarget(outcome.route!, call) };
    }
    const checks: OutputChecks = { rules, call: facts, redactor, canAsk: call.canAsk, note };
    return { params: { ...params, prompt: outcome.prompt }, checks };
}

export function guardModel(inner: LanguageModelV4, call: () => GuardedCall): LanguageModelV4 {
    return markGuarded(
        wrapLanguageModel({
            model: inner,
            middleware: {
                specificationVersion: "v4",
                wrapGenerate: async ({ params, model }) => {
                    const who = call();
                    const ready = await prepare(who, params);
                    if (ready.route) return withRuleScope({ routed: true }, () => ready.route.model.doGenerate(params));
                    const result = await model.doGenerate(ready.params);
                    if (ready.external.length) {
                        const text = result.content.flatMap((part) => (part.type === "text" ? part.text : [])).join("");
                        const tools = result.content.filter((part) => part.type === "tool-call");
                        await gate.checkAnswered(ready.external, who, text, tools, params.abortSignal);
                    }
                    if (!ready.checks) return result;
                    const content = await checkContent(ready.checks, result.content);
                    const response = result.response ? { ...result.response, body: undefined } : undefined;
                    return { ...result, content, response };
                },
                wrapStream: async ({ params, model }) => {
                    const who = call();
                    const ready = await prepare(who, params);
                    if (ready.route) return withRuleScope({ routed: true }, () => ready.route.model.doStream(params));
                    const result = await model.doStream(ready.params);
                    // Before the rules put the person's hidden values back, so a
                    // company's service reads the same as the model did.
                    const stream = gate.checkStream(ready.external, who, result.stream, params.abortSignal);
                    return { ...result, stream: ready.checks ? guardStream(ready.checks, stream) : stream };
                }
            }
        }) as LanguageModelV4
    );
}

/**
 * The rules for text sent to something that is not a chat model: an embedding,
 * a picture prompt, words to be spoken. Returns what may be sent, in order.
 * There is no other model to route these to and nobody to ask, so both refuse.
 */
export async function guardTexts(
    input: {
        userId: string | null;
        provider: string;
        model: string;
        surface: string;
        phase?: Phase;
    },
    texts: readonly string[]
): Promise<string[]> {
    const ruled = await ruleTexts(input, texts);
    const external = await gate.checksFor(input.userId);
    const phase = input.phase === "answer" ? "answer" : "prompt";
    if (gate.at(external, phase).length) {
        const content = ruled.map((text) => ({ type: "text", text }));
        await gate.runChecks(external, phase, input, [{ role: phase === "answer" ? "assistant" : "user", content }]);
    }
    return ruled;
}

async function ruleTexts(
    input: { userId: string | null; provider: string; model: string; surface: string; phase?: Phase },
    texts: readonly string[]
): Promise<string[]> {
    const rules = await rulesFor(input.userId, input.provider, input.model);
    if (!rules.length) return [...texts];
    const call: GuardedCall = { ...input, canAsk: false, costInput: null };
    const redactor = new Redactor();
    const note = noter(input);
    const phase = input.phase ?? "prompt";
    const size = texts.reduce((sum, text) => sum + text.length, 0);
    const facts = factsOf(call, size);
    const sent: string[] = [];
    for (const text of texts) {
        await facts.budget.breathe();
        const decision = decide(rules, { ...facts, phase, text });
        if (decision.matched.length) note(phase, decision);
        const stop = decision.block ?? decision.ask ?? decision.route;
        if (stop) throw blocked(stop);
        sent.push(redactor.apply(text, decision.redactions));
    }
    return sent;
}

/**
 * A connection the browser opens straight to a provider (live voice) passes
 * nothing through here, so it is refused while any rule would have to act.
 */
export async function assertDirectChannel(userId: string, provider: string): Promise<void> {
    const refused = new RuleStop(
        "rule_blocked",
        "Live voice is off while AI rules apply to you: its audio goes straight to the provider, where they cannot act."
    );
    if (await gate.checksHold(userId)) throw refused;
    const subject = await subjectOfCall(userId, null, null);
    const rules = await activeRules(subject);
    const acting = applicable(rules, subject, provider, "").concat(
        // A rule naming models may name the voice model too: closed reading.
        applicable(
            rules.map((rule) => ({ ...rule, definition: { ...rule.definition, models: [] } })),
            subject,
            provider,
            ""
        )
    );
    if (acting.some((rule) => rule.unreadable)) throw unavailable();
    if (
        acting.some(
            (rule) => rule.mode === "on" && !["log", "allow"].includes(rule.definition.action)
        )
    ) {
        throw refused;
    }
}

/** Whether a tool call has to be put to the person, for the chat's approval card. */
export async function toolCallAsks(
    call: GuardedCall,
    toolName: string,
    args: unknown
): Promise<boolean> {
    const rules = await rulesFor(call.userId, call.provider, call.model);
    const facts = {
        ...factsOf(call, 0),
        phase: "tool_call" as const,
        toolName,
        args,
        size: undefined
    };
    return decide(rules, { ...facts, text: JSON.stringify(args ?? {}) }).ask !== null;
}

/** Whether any rule could concern this person: a stored answer is then not replayed. */
export async function rulesConcern(userId: string): Promise<boolean> {
    if ((await gate.checksFor(userId)).length) return true;
    const subject = await subjectOfCall(userId, ruleScope().apiKeyId ?? null, null);
    return (await activeRules(subject)).length > 0;
}
