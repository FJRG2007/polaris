/**
 * The rules over what a model answers: text and reasoning as they stream, and
 * each tool call before anything can run it. Pure apart from what it is handed.
 */

import { blocked } from "@/lib/polar/rules/errors";
import { mapStrings } from "@/lib/polar/rules/prompt";
import type { CallFacts } from "@/lib/polar/rules/prompt";
import type { Phase, Rule } from "@/lib/polar/rules/schema";
import { Restorer, StreamGuard } from "@/lib/polar/rules/stream";
import { decide, Redactor, type Decision, type Facts } from "@/lib/polar/rules/engine";
import type { LanguageModelV4Content, LanguageModelV4StreamPart } from "@ai-sdk/provider";

export interface OutputChecks {
    rules: readonly Rule[];
    call: CallFacts;
    redactor: Redactor;
    /** A tool call a rule wants asked about is left to the caller's approval. */
    canAsk: boolean;
    note: (phase: Phase, decision: Decision) => void;
}

/** Answer redactions are never put back: the value was the model's, not the person's. */
function answerRules(rules: readonly Rule[]): Rule[] {
    return rules.map((rule) =>
        rule.definition.action === "redact"
            ? { ...rule, definition: { ...rule.definition, restore: false } }
            : rule
    );
}

/** One run of text: checked, then the person's own values put back. */
export function textFilter(checks: OutputChecks) {
    const { cost: _cost, size: _size, ...facts } = checks.call;
    const guard = new StreamGuard(
        answerRules(checks.rules),
        { ...facts, phase: "answer" },
        checks.redactor,
        (decision) => checks.note("answer", decision)
    );
    const restorer = new Restorer(checks.redactor);
    return {
        push: (delta: string) => restorer.push(guard.push(delta)),
        flush: () => restorer.push(guard.flush()) + restorer.flush()
    };
}

/** The arguments a tool call may run with; throws when it may not run. */
export function checkToolCall(checks: OutputChecks, toolName: string, input: string): string {
    const restore = (value: unknown) =>
        typeof value === "string" ? checks.redactor.restore(value) : value;
    let args: unknown;
    try {
        args = input.trim() ? JSON.parse(input, (_key, value) => restore(value)) : {};
    } catch {
        args = restore(input);
    }
    const facts: Omit<Facts, "text"> = {
        ...checks.call,
        phase: "tool_call",
        toolName,
        args,
        size: undefined
    };
    const text = typeof args === "string" ? args : JSON.stringify(args);
    const whole = decide(checks.rules, { ...facts, text });
    if (whole.matched.length) checks.note("tool_call", whole);
    if (whole.block) throw blocked(whole.block);
    if (whole.ask && !checks.canAsk) throw blocked(whole.ask);
    const redacted = whole.redactions.length
        ? mapStrings(args, (value) =>
              checks.redactor.apply(
                  value,
                  decide(checks.rules, { ...facts, text: value }).redactions.map((hit) => ({
                      ...hit,
                      restore: false
                  }))
              )
          )
        : args;
    return typeof redacted === "string" ? redacted : JSON.stringify(redacted);
}

export async function checkContent(
    checks: OutputChecks,
    content: readonly LanguageModelV4Content[]
): Promise<LanguageModelV4Content[]> {
    const checked: LanguageModelV4Content[] = [];
    for (const part of content) {
        await checks.call.budget.breathe();
        if (part.type === "text" || part.type === "reasoning") {
            const filter = textFilter(checks);
            checked.push({ ...part, text: filter.push(part.text) + filter.flush() });
        } else if (part.type === "tool-call") {
            checked.push({ ...part, input: checkToolCall(checks, part.toolName, part.input) });
        } else checked.push(part);
    }
    return checked;
}

/**
 * The stream with every check applied. A block ends it with an error part and
 * cancels the provider's stream.
 */
export function guardStream(
    checks: OutputChecks,
    upstream: ReadableStream<LanguageModelV4StreamPart>
): ReadableStream<LanguageModelV4StreamPart> {
    const reader = upstream.getReader();
    const filters = new Map<string, ReturnType<typeof textFilter>>();
    const inputs = new Map<string, LanguageModelV4StreamPart[]>();

    const handle = (part: LanguageModelV4StreamPart): LanguageModelV4StreamPart[] => {
        if (part.type === "text-delta" || part.type === "reasoning-delta") {
            const key = `${part.type}:${part.id}`;
            let filter = filters.get(key);
            if (!filter) filters.set(key, (filter = textFilter(checks)));
            const delta = filter.push(part.delta);
            return delta || part.providerMetadata ? [{ ...part, delta }] : [];
        }
        if (part.type === "text-end" || part.type === "reasoning-end") {
            const type = part.type === "text-end" ? "text-delta" : "reasoning-delta";
            const delta = filters.get(`${type}:${part.id}`)?.flush();
            filters.delete(`${type}:${part.id}`);
            return delta ? [{ type, id: part.id, delta }, part] : [part];
        }
        // Arguments reach the reader only once the whole call is checked.
        if (
            part.type === "tool-input-start" ||
            part.type === "tool-input-delta" ||
            part.type === "tool-input-end"
        ) {
            const held = inputs.get(part.id) ?? [];
            held.push(part);
            inputs.set(part.id, held);
            return [];
        }
        if (part.type === "tool-call") {
            const input = checkToolCall(checks, part.toolName, part.input);
            const held = inputs.get(part.toolCallId) ?? [];
            inputs.delete(part.toolCallId);
            const before: LanguageModelV4StreamPart[] = held.filter(
                (entry) => entry.type !== "tool-input-delta"
            );
            if (held.some((entry) => entry.type === "tool-input-delta")) {
                before.splice(1, 0, {
                    type: "tool-input-delta",
                    id: part.toolCallId,
                    delta: input
                });
            }
            return [...before, { ...part, input }];
        }
        // The provider's own frames carry the unchecked text.
        if (part.type === "raw") return [];
        if (part.type === "finish") {
            const rest: LanguageModelV4StreamPart[] = [];
            for (const [key, filter] of filters) {
                const [type, id] = [
                    key.slice(0, key.indexOf(":")),
                    key.slice(key.indexOf(":") + 1)
                ];
                const delta = filter.flush();
                if (delta) rest.push({ type: type as "text-delta", id, delta });
            }
            filters.clear();
            return [...rest, part];
        }
        return [part];
    };

    return new ReadableStream<LanguageModelV4StreamPart>({
        async pull(controller) {
            // A part that is held enqueues nothing, so read until one does.
            for (;;) {
                const next = await reader.read();
                if (next.done) return controller.close();
                let out: LanguageModelV4StreamPart[];
                try {
                    out = handle(next.value);
                } catch (error) {
                    controller.enqueue({ type: "error", error });
                    controller.close();
                    void reader.cancel(error).catch(() => undefined);
                    return;
                }
                out.forEach((part) => controller.enqueue(part));
                if (out.length) return;
            }
        },
        cancel: (reason) => reader.cancel(reason)
    });
}
