/**
 * The Claude subscriptions one person has linked, each its own account: a
 * stored sign-in row, named by the person, whose token a server turn spends.
 * Named like the ChatGPT accounts (`chatgpt-plan/accounts.ts`): the provider id
 * is `claude-subscription.<row id>`, and one account that cannot be used is
 * reported on its own without hiding another.
 *
 * Server-only.
 */

import { signinRowsFor, type SigninRow } from "@/lib/agents/model-keys";
import { SUBSCRIPTION_ENV } from "@/lib/polar/claude-subscription/server-turns";
import type { SourceProblem } from "@/lib/polar/source-problems";

/** One stored Claude sign-in, which is its own account. */
export interface ClaudeAccount {
    /** The sign-in row's id. */
    readonly id: string;
    /** The name the person gave it. */
    readonly name: string;
    /** The plan the row says it is on ("max", "pro"), when its config says. */
    readonly planType: string | null;
    /** "Claude Max - name": what the pickers call the account. */
    readonly label: string;
    /** Claude refused the token: signing in again is what fixes it. */
    readonly expired: boolean;
}

/** `subscriptionType` of a row's config, lowercased, or null. A token pasted from
 *  `claude setup-token` carries no plan, so this is usually null. Pure. */
export function claudePlanTypeOf(config: string): string | null {
    try {
        const value = (JSON.parse(config) as Record<string, unknown> | null)?.subscriptionType;
        return typeof value === "string" && value.trim() !== "" ? value.trim().toLowerCase() : null;
    } catch {
        return null;
    }
}

/** "Claude Max - name", or "Claude - name" when the row names no plan. Pure. */
export function claudeAccountLabel(name: string, planType: string | null): string {
    const type = planType ? planType.replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()) : "";
    const head = type ? `Claude ${type}` : "Claude";
    return name.trim() ? `${head} - ${name.trim()}` : head;
}

/** A stored sign-in row as an account. Pure. */
export function claudeAccountOfRow(row: Pick<SigninRow, "id" | "name" | "config" | "expired">): ClaudeAccount {
    const planType = claudePlanTypeOf(row.config);
    return { id: row.id, name: row.name, planType, label: claudeAccountLabel(row.name, planType), expired: row.expired };
}

/** Every Claude sign-in this person may spend, best first. */
export async function claudeAccounts(userId: string): Promise<ClaudeAccount[]> {
    return (await signinRowsFor(userId, SUBSCRIPTION_ENV)).map(claudeAccountOfRow);
}

/** The accounts a turn can run on now: none when this server cannot run Claude
 *  Code (a computer then answers with its own sign-in, as before). Never throws. */
export async function claudeAccountsServed(userId: string): Promise<ClaudeAccount[]> {
    try {
        const { serverSdkSupported } = await import("@/lib/polar/claude-subscription/server-runtime");
        return serverSdkSupported() ? await claudeAccounts(userId) : [];
    } catch {
        return [];
    }
}

/** The problem of each account that has one, named for the account. Pure. */
export function claudeProblemsOf(accounts: readonly ClaudeAccount[]): SourceProblem[] {
    return accounts
        .filter((account) => account.expired)
        .map((account) => ({
            source: "claude-subscription" as const,
            reason: "expired" as const,
            account: account.label,
            accountId: account.id
        }));
}
