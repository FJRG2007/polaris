/**
 * What a request knows about its caller that a rule can name, carried to every
 * model call it makes - including the ones several layers down.
 *
 * Only ever adds rules or removes a way around them: nothing here lets a call
 * skip a check.
 *
 * Server-only.
 */

import { AsyncLocalStorage } from "node:async_hooks";

export interface RuleScope {
    apiKeyId?: string | null;
    agentId?: string | null;
    /** Set while a call is already on the model a rule sent it to. */
    routed?: boolean;
}

const storage = new AsyncLocalStorage<RuleScope>();

export const ruleScope = (): RuleScope => storage.getStore() ?? {};

/** For the rest of this request. */
export function enterRuleScope(scope: RuleScope): void {
    storage.enterWith({ ...ruleScope(), ...scope });
}

export function withRuleScope<T>(scope: RuleScope, run: () => T): T {
    return storage.run({ ...ruleScope(), ...scope }, run);
}
