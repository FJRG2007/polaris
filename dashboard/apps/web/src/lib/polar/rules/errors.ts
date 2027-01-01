/**
 * The ways a rule stops a call. The message is written for the person: it is
 * what a caller of the API reads.
 */

export type RuleStopCode = "rule_blocked" | "rule_ask" | "rules_unavailable";

export interface StoppingRule {
    id: string;
    name: string;
    message: string;
}

export class RuleStop extends Error {
    constructor(
        readonly code: RuleStopCode,
        message: string,
        readonly rule: StoppingRule | null = null,
        /** For `rule_ask`: what the person confirms. */
        readonly ask: string | null = null
    ) {
        super(message);
        this.name = "RuleStop";
    }
}

/** Found on the error itself or anywhere in its causes. */
export function ruleStopOf(error: unknown): RuleStop | null {
    for (let at = error, depth = 0; at && depth < 6; depth++) {
        if (at instanceof RuleStop) return at;
        const wrapped = at as { cause?: unknown; lastError?: unknown };
        at = wrapped.cause ?? wrapped.lastError;
    }
    return null;
}

export function blocked(rule: {
    id: string;
    name: string;
    definition: { message: string };
}): RuleStop {
    const { message } = rule.definition;
    return new RuleStop("rule_blocked", message || `Blocked by the rule "${rule.name}".`, {
        id: rule.id,
        name: rule.name,
        message
    });
}

export function unavailable(): RuleStop {
    return new RuleStop(
        "rules_unavailable",
        "The AI rules could not be read, so nothing was sent. Try again in a moment."
    );
}
