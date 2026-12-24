/**
 * A refusal the person can act on: its message key reaches the screen as
 * written, in the reader's language. Anything else thrown is logged and
 * replaced with a generic sentence (`outcome.ts`). Client-safe.
 */

import type { FinanceKey } from "../../messages";

export class FinanceRefusal extends Error {
    constructor(readonly key: FinanceKey, readonly values?: Record<string, string | number>) {
        super(key);
    }
}
