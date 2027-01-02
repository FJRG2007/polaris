/**
 * Where the external checks meet the models: after the rules, so a service
 * never receives what a rule already took out. A check that is on is waited
 * for; one that only watches is told the same and holds nothing up.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { randomUUID } from "node:crypto";
import { ruleScope } from "@/lib/polar/rules/scope";
import { RuleStop } from "@/lib/polar/rules/errors";
import { mapPrompt } from "@/lib/polar/rules/prompt";
import { subjectWith } from "@/lib/polar/rules/store";
import * as frame from "@/lib/polar/checkpoints/frame";
import type { Subject } from "@/lib/polar/rules/engine";
import * as events from "@/lib/polar/checkpoints/events";
import type { CheckPhase } from "@/lib/polar/checkpoints/schema";
import { mayAsk, noteAnswer } from "@/lib/polar/checkpoints/breaker";
import { askCheck, type CheckAnswer } from "@/lib/polar/checkpoints/send";
import { activeChecks, type ActiveCheck } from "@/lib/polar/checkpoints/store";
import type { LanguageModelV4Prompt, LanguageModelV4StreamPart } from "@ai-sdk/provider";

export interface CheckedCall {
    userId: string | null;
    surface: string;
    provider: string;
    model: string;
}

/** What stands in for a message a check refused earlier in the conversation. */
const WITHHELD = "[Withheld by a security check]";

function covers(check: ActiveCheck, subject: Subject): boolean {
    if (check.level === "org" && !subject.orgIds.includes(check.ownerId)) return false;
    return check.teams.length === 0 || check.teams.some((team) => subject.teamIds.includes(team));
}

/** The checks this call must pass, read once for the whole call. */
export async function checksFor(userId: string | null): Promise<ActiveCheck[]> {
    const checks = await activeChecks();
    if (!checks.length) return [];
    const { apiKeyId = null, agentId = null } = ruleScope();
    const needs = checks.some((check) => check.level === "org" || check.teams.length > 0);
    const subject = await subjectWith(needs, userId, apiKeyId, agentId);
    return checks.filter((check) => covers(check, subject));
}

export const at = (checks: readonly ActiveCheck[], phase: CheckPhase): ActiveCheck[] =>
    checks.filter((check) => check.phases.includes(phase));

const enforced = (checks: readonly ActiveCheck[], phase: CheckPhase): boolean =>
    at(checks, phase).some((check) => check.mode === "on");

async function actorOf(userId: string | null, named: boolean): Promise<frame.Actor | null> {
    if (!userId) return null;
    if (!named) return { id: userId };
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true, teamMemberships: { select: { team: { select: { name: true } } }, take: 50 } }
    });
    if (!user) return { id: userId };
    return {
        id: userId,
        name: user.name,
        email_address: user.email,
        groups: user.teamMemberships.map((row) => row.team.name)
    };
}

async function ask(
    check: ActiveCheck,
    phase: CheckPhase,
    call: CheckedCall,
    messages: readonly frame.FrameMessage[],
    signal?: AbortSignal
): Promise<CheckAnswer> {
    if (!mayAsk(check.id)) return { ms: 0, failure: "paused" };
    const requestId = randomUUID();
    const body = frame.frameBody(
        phase,
        {
            requestId,
            tenant: check.ownerId || "polaris",
            actor: await actorOf(call.userId, check.includePerson),
            surface: call.surface,
            provider: call.provider,
            model: call.model
        },
        messages
    );
    const answer = await askCheck(check.target, requestId, body, signal);
    // A call too large to send says nothing about the address.
    if (!("failure" in answer) || answer.failure !== "too_large") noteAnswer(check.id, "verdict" in answer);
    return answer;
}

function note(check: ActiveCheck, phase: CheckPhase, call: CheckedCall, answer: CheckAnswer): void {
    if ("verdict" in answer && answer.verdict.allowed) return;
    // The pause is one outage, already logged by the failures that caused it.
    if ("failure" in answer && answer.failure === "paused") return;
    const denied = "verdict" in answer;
    events.noteCheck({
        check,
        userId: call.userId,
        surface: call.surface,
        provider: call.provider,
        model: call.model,
        phase,
        result: denied ? "denied" : "failed",
        detail: denied ? answer.verdict.reason : [answer.failure, answer.status].filter(Boolean).join(" "),
        reference: denied ? answer.verdict.reference : "",
        ms: answer.ms
    });
}

function stopFor(check: ActiveCheck, answer: CheckAnswer): RuleStop | null {
    if ("verdict" in answer) {
        if (answer.verdict.allowed) return null;
        const { reason } = answer.verdict;
        const about = { id: check.id, name: check.name, message: reason };
        return new RuleStop("rule_blocked", reason || `Blocked by the check "${check.name}".`, about);
    }
    if (check.onFailure === "allow") return null;
    const about = { id: check.id, name: check.name, message: "" };
    return new RuleStop("rules_unavailable", `The check "${check.name}" did not answer, so nothing went on.`, about);
}

/** Asks every check of a phase. Throws when one that is on says no. */
export async function runChecks(
    checks: readonly ActiveCheck[],
    phase: CheckPhase,
    call: CheckedCall,
    messages: readonly frame.FrameMessage[],
    signal?: AbortSignal
): Promise<void> {
    const mine = at(checks, phase);
    for (const check of mine.filter((entry) => entry.mode === "monitor")) {
        void ask(check, phase, call, messages).then(
            (answer) => note(check, phase, call, answer),
            (error: unknown) => console.warn("polar checks: a watching check failed", error)
        );
    }
    const stops = await Promise.all(
        mine
            .filter((entry) => entry.mode === "on")
            .map(async (check) => {
                const answer = await ask(check, phase, call, messages, signal);
                note(check, phase, call, answer);
                return stopFor(check, answer);
            })
    );
    // A refusal says more than an address that did not answer.
    const stop = stops.find((entry) => entry?.code === "rule_blocked") ?? stops.find(Boolean);
    if (stop) throw stop;
}

/** Where the newest message starts: only that one can be refused. */
const lastTurn = (prompt: LanguageModelV4Prompt): number => prompt.length - 1;

/** What the person or a tool newly said, as the pieces that may be refused. */
function newestTexts(prompt: LanguageModelV4Prompt): string[] {
    const texts: string[] = [];
    mapPrompt(prompt.slice(lastTurn(prompt)), ({ text }) => {
        texts.push(text);
        return text;
    });
    return texts;
}

/**
 * The prompt as it may be sent. A message refused earlier is left out of the
 * history, so one refusal does not end the conversation.
 */
export async function checkSent(
    checks: readonly ActiveCheck[],
    call: CheckedCall,
    prompt: LanguageModelV4Prompt,
    signal?: AbortSignal
): Promise<LanguageModelV4Prompt> {
    if (!at(checks, "prompt").length) return prompt;
    const refused = call.userId ? await events.withheldOf(call.userId) : new Set<string>();
    let sent = prompt;
    if (refused.size) {
        const last = lastTurn(prompt);
        const history = mapPrompt(prompt.slice(0, last), ({ text }) =>
            text.trim() && refused.has(events.digestOf(text)) ? WITHHELD : text
        );
        sent = [...history, ...prompt.slice(last)];
    }
    try {
        await runChecks(checks, "prompt", call, frame.transcript(sent), signal);
    } catch (error) {
        if (call.userId && error instanceof RuleStop && error.code === "rule_blocked") {
            await events.withhold(call.userId, newestTexts(prompt));
        }
        throw error;
    }
    return sent;
}

interface ToolUse {
    toolCallId: string;
    toolName: string;
    input: string;
}

function argumentsOf(input: string): unknown {
    try {
        return input.trim() ? JSON.parse(input) : {};
    } catch {
        return input;
    }
}

/** What the model answered: its words, and the tools it is about to run. */
export async function checkAnswered(
    checks: readonly ActiveCheck[],
    call: CheckedCall,
    text: string,
    tools: readonly ToolUse[],
    signal?: AbortSignal
): Promise<void> {
    const uses = tools.map((use) => ({
        type: "tool_use",
        id: use.toolCallId,
        name: use.toolName,
        input: argumentsOf(use.input)
    }));
    const words = text ? [{ type: "text", text }] : [];
    const said = (content: frame.Block[]): frame.FrameMessage[] => [{ role: "assistant", content }];
    await Promise.all([
        uses.length ? runChecks(checks, "tool_call", call, said([...words, ...uses]), signal) : null,
        words.length ? runChecks(checks, "answer", call, said(words), signal) : null
    ]);
}

/**
 * The stream with its verdicts applied. A tool call waits for its own before
 * anything can run it; an answer that must be checked is held until it is whole.
 */
export function checkStream(
    checks: readonly ActiveCheck[],
    call: CheckedCall,
    upstream: ReadableStream<LanguageModelV4StreamPart>,
    signal?: AbortSignal
): ReadableStream<LanguageModelV4StreamPart> {
    if (!at(checks, "tool_call").length && !at(checks, "answer").length) return upstream;
    const holdAll = enforced(checks, "answer");
    const holdTools = holdAll || enforced(checks, "tool_call");
    const isTool = (part: LanguageModelV4StreamPart) => part.type.startsWith("tool-");
    const isAnswer = (part: LanguageModelV4StreamPart) =>
        part.type.startsWith("text-") || part.type.startsWith("reasoning-") || part.type === "file" || part.type === "source";
    const tools: ToolUse[] = [];
    let held: LanguageModelV4StreamPart[] = [];
    let text = "";
    return upstream.pipeThrough(
        new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
            async transform(part, controller) {
                if (part.type === "text-delta") text += part.delta;
                if (part.type === "tool-call") tools.push(part);
                if (part.type === "finish") {
                    try {
                        await checkAnswered(checks, call, text, tools, signal);
                    } catch (error) {
                        controller.enqueue({ type: "error", error });
                        controller.terminate();
                        return;
                    }
                    held.forEach((entry) => controller.enqueue(entry));
                    held = [];
                } else if ((holdTools && isTool(part)) || (holdAll && isAnswer(part))) {
                    held.push(part);
                    return;
                }
                controller.enqueue(part);
            }
        })
    );
}

/** Whether a check that is on covers this person: what cannot be shown to it
 *  before it happens is then refused. */
export async function checksHold(userId: string): Promise<boolean> {
    return (await checksFor(userId)).some((check) => check.mode === "on");
}

/** The test button: one signed question, with the address's own answer. */
export async function testCheck(check: ActiveCheck): Promise<CheckAnswer> {
    const requestId = randomUUID();
    const facts = {
        requestId,
        tenant: check.ownerId || "polaris",
        actor: null,
        surface: "test",
        provider: "",
        model: ""
    };
    const messages: frame.FrameMessage[] = [{ role: "user", content: [{ type: "text", text: "Test from Polaris" }] }];
    const answer = await askCheck(check.target, requestId, frame.frameBody("config_test", facts, messages));
    noteAnswer(check.id, "verdict" in answer);
    return answer;
}
