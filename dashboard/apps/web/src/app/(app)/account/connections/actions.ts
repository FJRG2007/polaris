"use server";

/**
 * Connecting and disconnecting one's own outside accounts.
 *
 * Self-service only: the session is re-resolved in every action, so nothing here
 * can link or unlink somebody else's account whatever the form sends. A browser
 * Polaris has only just met waits out its grace period first, for the same reason
 * it does on the security screens - a linked account reaches private code.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { localized } from "../security/action-messages";
import { lastfmNameSchema, minecraftNameSchema } from "@polaris/core";
import { lastfmApiKey } from "@/lib/presence-activity/lastfm-poll";
import { LastfmKeyRefused, LastfmUnknownUser, readLastfmPlaying } from "@/lib/connections/lastfm";
import { newDeviceRefusal } from "@/lib/device-grace";
import { readGithubAccount } from "@/lib/github-service";
import { awsIdentity } from "@/lib/integrations/aws-api";
import { vercelUser } from "@/lib/integrations/vercel-api";
import { railwayAccount } from "@/lib/integrations/railway-api";
import { circleciAccount } from "@/lib/runners/backends/circleci";
import { buildkiteAccount } from "@/lib/runners/backends/buildkite";
import type { NamespaceKey } from "@/lib/i18n/types";
import { groundboxAccount } from "@/lib/runners/backends/groundbox";
import { CiProviderError } from "@/lib/runners/backends/http";
import { readAccount, ForgeError } from "@/lib/forges/client";
import { BITBUCKET_ORG, forgeAddress, GITLAB_COM, type ForgeKind } from "@/lib/forges/address";
import { readGitlabAccount } from "@/lib/code-review/gitlab-api";
import {
    ConnectionClaimedError,
    ConnectionLimitError,
    ConnectionVerifiedError,
    deleteConnection,
    saveConnection,
    saveTypedConnection
} from "@/lib/connections/store";

const CONNECTIONS_PATH = "/account/connections";

const connectionIdSchema = z.string().uuid();
const tokenSchema = z.string().trim().min(1, "connections.errors.pasteToken").max(500);

/** A schema here names its complaint by catalog key; this says it in the reader's words. */
async function issue(message: string | undefined, fallback: string): Promise<{ error: string }> {
    const t = await getTranslations("account");
    const key = message ?? fallback;
    return { error: t.has(key) ? t(key) : key };
}

/**
 * Who a pasted token turns out to belong to, per service.
 *
 * Every one of these is a call to the provider before anything is stored, and
 * that is the point of the shape: the account on the card is the one the service
 * says the token speaks for, never a name somebody typed. A service that is not
 * in here does not accept a token at all, and the form is not offered for it.
 */
const TOKEN_ACCOUNTS: Readonly<
    Record<
        string,
        (token: string) => Promise<{
            accountId: string;
            label: string;
            avatarUrl?: string | null;
            email?: string | null;
        }>
    >
> = {
    github: async (token) => {
        const account = await readGithubAccount(token);
        return {
            accountId: String(account.id),
            label: account.login,
            avatarUrl: account.avatarUrl,
            email: account.email
        };
    },
    gitlab: async (token) => {
        const account = await readGitlabAccount(token);
        return { accountId: account.id, label: account.username, avatarUrl: account.avatarUrl };
    },
    vercel: async (token) => {
        const account = await vercelUser(token);
        return {
            accountId: account.id,
            // i18n-ignore: a service's own name
            label: account.username || account.name || account.email || "Vercel",
            email: account.email || null
        };
    },
    circleci: (token) => circleciAccount(token),
    buildkite: (token) => buildkiteAccount(token),
    groundbox: (token) => groundboxAccount(token),
    railway: async (token) => {
        const account = await railwayAccount(token);
        return {
            accountId: account.id,
            // i18n-ignore: a service's own name
            label: account.name || account.email || "Railway",
            email: account.email || null
        };
    }
};

/** The Git servers linked by their address, and where each is when none is given. */
const OWN_SERVERS: Readonly<Record<ForgeKind, string | null>> = {
    gitlab: GITLAB_COM,
    gitea: null,
    bitbucket: BITBUCKET_ORG
};

/**
 * Link an account on a Git server by its address. The account is told apart by
 * the server as well: number 1 exists on every one of them.
 */
async function connectOwnServer(
    user: { readonly id: string; readonly isAdmin: boolean },
    kind: ForgeKind,
    base: string,
    token: string
): Promise<{ error?: string; login?: string }> {
    const t = await getTranslations("account");
    const host = new URL(base).host;
    let account;
    try {
        account = await readAccount({ kind, base, token, allowPrivate: user.isAdmin });
    } catch (caught) {
        const problem = caught instanceof ForgeError ? caught : null;
        if (problem?.refusedAddress && !user.isAdmin)
            return { error: t("connections.errors.privateServer") };
        if (problem?.status === 401 || problem?.status === 403)
            return { error: t("connections.errors.serverRefusedToken", { host }) };
        return {
            error: t(
                problem?.status === null
                    ? "connections.errors.serverUnreachable"
                    : "connections.errors.notThatServer",
                { host }
            )
        };
    }
    const label = `${account.login}@${host}`;
    await saveConnection(user.id, {
        provider: kind,
        accountId: `${base}#${account.id}`,
        label,
        avatarUrl: account.avatarUrl,
        method: "token",
        credential: { token, instance: base }
    });
    revalidatePath(CONNECTIONS_PATH);
    return { login: label };
}

/**
 * Link an account with a token instead of authorizing.
 *
 * Kept as an option for GitHub because a deployment whose operator has not
 * connected a GitHub App has no authorization screen to send anybody to, and it
 * is the only option for the two deployment services: what they issue is a token
 * for machines, and neither has a consent screen worth sending somebody to.
 */
export async function connectTokenAction(
    provider: string,
    rawToken: string,
    /** Where the service is, for one people run themselves. */
    rawAddress?: unknown
): Promise<{ error?: string; login?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });

    const ownServer = provider in OWN_SERVERS ? (provider as ForgeKind) : null;
    const accountOf = TOKEN_ACCOUNTS[provider];
    if (!accountOf && !ownServer)
        return { error: (await getTranslations("account"))("connections.errors.noToken") };

    const parsed = tokenSchema.safeParse(rawToken);
    if (!parsed.success)
        return issue(parsed.error.issues[0]?.message, "connections.errors.pasteToken");

    try {
        if (ownServer) {
            const typed = z.string().max(512).catch("").parse(rawAddress ?? "");
            // Bitbucket is only ever where it is.
            const base =
                typed.trim() && ownServer !== "bitbucket"
                    ? forgeAddress(typed)
                    : OWN_SERVERS[ownServer];
            if (!base) return issue(undefined, "connections.errors.serverAddress");
            if (base !== GITLAB_COM)
                return await connectOwnServer(user, ownServer, base, parsed.data);
        }
        if (!accountOf) return issue(undefined, "connections.errors.noToken");
        const account = await accountOf(parsed.data);
        await saveConnection(user.id, {
            provider,
            accountId: account.accountId,
            label: account.label,
            avatarUrl: account.avatarUrl ?? null,
            method: "token",
            email: account.email ?? null,
            credential: { token: parsed.data }
        });
        revalidatePath(CONNECTIONS_PATH);
        return { login: account.label };
    } catch (caught) {
        if (caught instanceof ConnectionClaimedError || caught instanceof ConnectionLimitError) {
            return { error: caught.message };
        }
        if (caught instanceof CiProviderError && caught.code) {
            const t = await getTranslations("runnerBackends");
            const key = `groundbox.errors.${caught.code}` as NamespaceKey<"runnerBackends">;
            if (t.has(key)) return { error: t(key) };
        }
        return {
            error:
                caught instanceof Error
                    ? caught.message
                    : (await getTranslations("account"))("connections.errors.connectFailed")
        };
    }
}

/** An AWS key pair and the region it was linked for. The region is asked for
 *  because a key is not regional and everything it reaches is. */
const awsSchema = z.object({
    accessKeyId: z.string().trim().min(16, "connections.errors.notAccessKey").max(128),
    secretAccessKey: z.string().trim().min(16, "connections.errors.notSecretKey").max(256),
    region: z
        .string()
        .trim()
        .min(1, "connections.errors.nameRegion")
        .max(32)
        .regex(/^[a-z0-9-]+$/, "connections.errors.regionFormat")
});

/**
 * Link an AWS account with an access key.
 *
 * Its own action rather than the token form, because AWS issues no token: a
 * request is signed with the secret, so what is stored is the key pair itself and
 * the region it was given for.
 *
 * Proved before it is stored, the same way every other link is. `GetCallerIdentity`
 * is the right check because AWS grants it to everybody - it needs no policy at
 * all - so it answers "is this key live" without depending on what the key is
 * allowed to do, which is a separate question the board asks later and answers in
 * that provider's own words.
 */
export async function connectAwsAction(
    input: unknown
): Promise<{ error?: string; login?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });

    const parsed = awsSchema.safeParse(input);
    if (!parsed.success)
        return issue(parsed.error.issues[0]?.message, "connections.errors.checkDetails");

    try {
        const identity = await awsIdentity(parsed.data);
        await saveConnection(user.id, {
            provider: "aws",
            // Their account number, which is what an AWS account is called and what
            // makes two links to the same one recognisably the same.
            accountId: identity.account,
            label: `${identity.arn.split("/").at(-1) || identity.account} (${parsed.data.region})`,
            method: "token",
            credential: {
                accessKeyId: parsed.data.accessKeyId,
                secretAccessKey: parsed.data.secretAccessKey,
                region: parsed.data.region
            }
        });
        revalidatePath(CONNECTIONS_PATH);
        return { login: identity.account };
    } catch (caught) {
        if (caught instanceof ConnectionClaimedError || caught instanceof ConnectionLimitError) {
            return { error: caught.message };
        }
        return {
            error:
                caught instanceof Error
                    ? caught.message
                    : (await getTranslations("account"))("connections.errors.connectFailed")
        };
    }
}

/**
 * Say what one's Minecraft username is, without proving it.
 *
 * The way in for everybody the Microsoft round trip cannot serve: a deployment
 * with no application approved for the Minecraft API, or a player with no
 * account it could prove. Checked against the same schema the form checks as it
 * is typed, and stored as not verified, so a server screen that fills the name in
 * from it says so. Typing it again changes it; a proved account replaces it.
 */
export async function saveMinecraftNameAction(
    rawName: unknown
): Promise<{ error?: string; name?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });

    const parsed = minecraftNameSchema.safeParse(rawName);
    if (!parsed.success)
        return issue(parsed.error.issues[0]?.message, "connections.errors.checkUsername");

    try {
        const saved = await saveTypedConnection(user.id, "minecraft", parsed.data);
        revalidatePath(CONNECTIONS_PATH);
        return { name: saved.label };
    } catch (caught) {
        if (caught instanceof ConnectionVerifiedError || caught instanceof ConnectionLimitError) {
            return { error: caught.message };
        }
        console.error("typed Minecraft name not saved:", caught);
        return { error: (await getTranslations("account"))("connections.errors.usernameNotSaved") };
    }
}

/**
 * Say what one's Last.fm username is, so the song they scrobble shows beside
 * their name.
 *
 * Asked of Last.fm before it is stored: a name with a typo would otherwise sit
 * on the card showing nothing, with nothing saying why. Without a deployment
 * key there is nothing to read it with, so nothing is stored.
 */
export async function saveLastfmNameAction(
    rawName: unknown
): Promise<{ error?: string; name?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });

    const parsed = lastfmNameSchema.safeParse(rawName);
    if (!parsed.success)
        return issue(parsed.error.issues[0]?.message, "connections.errors.lastfmNameShape");

    const t = await getTranslations("account");
    const apiKey = await lastfmApiKey();
    if (!apiKey) return { error: t("connections.errors.lastfmUnavailable") };
    try {
        await readLastfmPlaying(apiKey, parsed.data);
    } catch (caught) {
        if (caught instanceof LastfmUnknownUser)
            return { error: t("connections.errors.lastfmUnknown") };
        if (caught instanceof LastfmKeyRefused)
            return { error: t("connections.errors.lastfmUnavailable") };
        return { error: t("connections.errors.lastfmUnreachable") };
    }

    try {
        const saved = await saveTypedConnection(user.id, "lastfm", parsed.data);
        revalidatePath(CONNECTIONS_PATH);
        return { name: saved.label };
    } catch (caught) {
        if (caught instanceof ConnectionLimitError) return { error: caught.message };
        console.error("typed Last.fm name not saved:", caught);
        return { error: t("connections.errors.usernameNotSaved") };
    }
}

/** Forget one linked account. */
export async function disconnectAccountAction(connectionId: string): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });

    const parsed = connectionIdSchema.safeParse(connectionId);
    if (!parsed.success)
        return { error: (await getTranslations("account"))("connections.errors.unknownAccount") };

    const removed = await deleteConnection(user.id, parsed.data);
    if (!removed)
        return { error: (await getTranslations("account"))("connections.errors.notLinked") };
    revalidatePath(CONNECTIONS_PATH);
    return {};
}
