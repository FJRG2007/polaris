/**
 * The accounts whose usage a person may read: the sign-ins and keys that are
 * their own. One shared with them by an organization or by this Polaris is
 * somebody else's allowance and is left out.
 *
 * A login is renewed only by the module that already renews it for turns, so
 * one refresh token is never rotated from two places.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { PlanProvider } from "./shape";
import type { UsageCredential } from "./readers";
import { signinSlug } from "@/lib/agents/agent-signins";
import { claudePlanTypeOf } from "@/lib/polar/claude-subscription/accounts";
import { SUBSCRIPTION_ENV } from "@/lib/polar/claude-subscription/server-turns";
import {
    CHATGPT_PLAN_ENV,
    planAccessForRow,
    planTypeOf
} from "@/lib/agents/chatgpt-plan-credential";
import {
    chatCredentialsFor,
    signinRowFor,
    signinRowsFor,
    type ChatCredential
} from "@/lib/agents/model-keys";

export interface PlanAccountRef {
    readonly id: string;
    readonly provider: PlanProvider;
    readonly name: string;
    /** The plan the sign-in itself names, when it does. */
    readonly plan: string | null;
    /** The token to read with, renewed when due; "signed-out" when refused. */
    readonly credential: () => Promise<UsageCredential | "signed-out" | "unreachable">;
}

/** Key slugs read with the key itself, the reader each takes, and the host that
 *  issued the key where a provider runs one per region. */
const KEYED: ReadonlyArray<readonly [string, PlanProvider, string?]> = [
    ["opencode-go", "opencode-go"],
    ["opencode", "opencode-go"],
    ["github-copilot", "copilot"],
    ["deepseek", "deepseek"],
    ["mistral", "mistral"],
    ["zai-coding-plan", "glm", "api.z.ai"],
    ["zhipuai-coding-plan", "glm", "open.bigmodel.cn"],
    ["kimi-code-plan-global", "kimi", "api.kimi.ai"],
    ["kimi-code-plan-cn", "kimi", "api.kimi.com"],
    ["minimax", "minimax", "api.minimax.io"],
    ["minimax-coding-plan", "minimax", "api.minimax.io"],
    ["minimax-cn", "minimax", "api.minimaxi.com"],
    ["minimax-cn-coding-plan", "minimax", "api.minimaxi.com"]
];

/** More accounts than one person links; past it the rest are not read. */
const MOST = 50;

function keyed(
    provider: PlanProvider,
    held: ChatCredential,
    host: string | null
): PlanAccountRef | null {
    const id = held.keyId;
    if (!id) return null;
    const orgId = held.oauth?.orgID ?? null;
    // A pasted Console key names no workspace, and Copilot's quota is the
    // login's: neither can be asked with a bare key.
    if (provider === "opencode-go" && !orgId) return null;
    if (provider === "copilot" && !held.oauth) return null;
    return {
        id,
        provider,
        name: held.keyName ?? "",
        plan: null,
        credential: async () => ({
            provider,
            secret: held.secret,
            orgId,
            domain: host ?? held.oauth?.enterpriseUrl ?? null
        })
    };
}

export async function planAccountsOf(userId: string): Promise<PlanAccountRef[]> {
    const claudeSlug = signinSlug(SUBSCRIPTION_ENV);
    const codexSlug = signinSlug(CHATGPT_PLAN_ENV);
    const own = await prisma.userModelKey.findMany({
        where: {
            userId,
            enabled: true,
            provider: { in: [claudeSlug, codexSlug, ...KEYED.map(([slug]) => slug)] }
        },
        select: { id: true, provider: true },
        orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
        take: MOST
    });
    if (own.length === 0) return [];
    const ids = new Set(own.map((row) => row.id));
    const slugs = new Set(own.map((row) => row.provider));
    const accounts: PlanAccountRef[] = [];

    if (slugs.has(claudeSlug)) {
        for (const row of await signinRowsFor(userId, SUBSCRIPTION_ENV)) {
            if (!ids.has(row.id)) continue;
            accounts.push({
                id: row.id,
                provider: "claude",
                name: row.name,
                plan: claudePlanTypeOf(row.config),
                credential: async () =>
                    row.expired ? "signed-out" : { provider: "claude", secret: row.secret }
            });
        }
    }
    if (slugs.has(codexSlug)) {
        for (const row of await signinRowsFor(userId, CHATGPT_PLAN_ENV)) {
            if (!ids.has(row.id)) continue;
            accounts.push({
                id: row.id,
                provider: "codex",
                name: row.name,
                plan: planTypeOf(row.secret),
                credential: async () => {
                    const access = await planAccessForRow(row, () =>
                        signinRowFor(userId, CHATGPT_PLAN_ENV, row.id)
                    );
                    if (access.state === "ready")
                        return { provider: "codex", secret: access.stored };
                    return access.state === "unreachable" ? "unreachable" : "signed-out";
                }
            });
        }
    }
    for (const [slug, provider, host] of KEYED) {
        if (!slugs.has(slug)) continue;
        for (const held of await chatCredentialsFor(userId, slug, "own")) {
            if (!held.keyId || !ids.has(held.keyId)) continue;
            const account = keyed(provider, held, host ?? null);
            if (account) accounts.push(account);
        }
    }
    return accounts;
}
