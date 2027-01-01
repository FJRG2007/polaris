/**
 * A pipeline's signed identity, exchanged for a key that lasts half an hour.
 *
 * The job shows what its CI signed for it: which repository it runs in, on which
 * branch. The signature is checked with the keys that server publishes, and only
 * for servers this project's own rules name - a token cannot send Polaris to read
 * keys from anywhere else. The key acts as whoever made the rule, in that project.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { createApiKey } from "@polaris/auth";
import type { JsonWebKey } from "node:crypto";
import * as identity from "@/lib/identity-token";
import { audienceProject, ciAudience } from "./rule";
import { readerWords } from "@/lib/i18n/reader-words";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { DeployApiRefusal } from "@/lib/deploy/api/refusal";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";

const KEY_LASTS_MS = 30 * 60_000;
/** An ended key is kept this long, so what it did can still be told. */
const ENDED_KEPT_MS = 24 * 60 * 60_000;

const KEYS_FRESH_MS = 10 * 60_000;
/** How soon the keys are read again for a name they do not have. */
const KEYS_RETRY_MS = 60_000;
const KEYS_MOST_BYTES = 256 * 1024;
const KEYS_TIMEOUT_MS = 10_000;

const published = new Map<string, { keys: JsonWebKey[]; at: number }>();

const discoverySchema = z.object({ issuer: z.string(), jwks_uri: z.string().url() });
const keysSchema = z.object({ keys: z.array(z.object({ kid: z.string() }).passthrough()) });

async function readJson(address: string, allowPrivate: boolean): Promise<unknown> {
    const response = await configuredRequest(
        address,
        { headers: { Accept: "application/json" }, timeoutMs: KEYS_TIMEOUT_MS },
        { allowPrivate }
    );
    const bytes = response.ok ? await readCapped(response as never, KEYS_MOST_BYTES) : null;
    if (!bytes) throw new Error(`answered ${response.status}`);
    return JSON.parse(new TextDecoder().decode(bytes));
}

/** The key a server signed with, read again when it names one it did not have. */
async function publishedKey(
    issuer: string,
    keyId: string,
    allowPrivate: boolean
): Promise<JsonWebKey | null> {
    const held = published.get(issuer);
    const found = held && identity.keyNamed(held.keys, keyId);
    const age = held ? Date.now() - held.at : Infinity;
    if (found && age < KEYS_FRESH_MS) return found;
    if (held && age < KEYS_RETRY_MS) return null;
    try {
        const about = discoverySchema.parse(
            await readJson(`${issuer}/.well-known/openid-configuration`, allowPrivate)
        );
        if (about.issuer !== issuer || new URL(about.jwks_uri).origin !== new URL(issuer).origin)
            throw new Error("published another server's keys");
        const { keys } = keysSchema.parse(await readJson(about.jwks_uri, allowPrivate));
        published.set(issuer, { keys: keys as JsonWebKey[], at: Date.now() });
        return identity.keyNamed(keys as JsonWebKey[], keyId) ?? null;
    } catch (caught) {
        console.error(`polaris: could not read the signing keys of ${issuer}:`, caught);
        throw new DeployApiRefusal(
            502,
            "Polaris could not reach the server that signed this identity. Try again."
        );
    }
}

/** What a job says about itself, in the same words for both servers. */
interface Job {
    readonly repository: string;
    readonly repositoryId: string;
    /** Null on a tag or a pull request's merge. */
    readonly branch: string | null;
    readonly ref: string;
    readonly environment: string;
    /** Runs what somebody outside the repository wrote. */
    readonly outside: boolean;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
/** GitLab writes its ids as text or as numbers. */
const id = (value: unknown) => (typeof value === "number" ? String(value) : text(value));

function jobOf(provider: string, claims: Readonly<Record<string, unknown>>): Job {
    if (provider === "github") {
        const ref = text(claims.ref);
        return {
            repository: text(claims.repository).toLowerCase(),
            repositoryId: id(claims.repository_id),
            branch: ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null,
            ref,
            environment: text(claims.environment),
            // Runs with the base branch's rights over a fork's code.
            outside: claims.event_name === "pull_request_target"
        };
    }
    const repository = text(claims.project_path).toLowerCase();
    const others = [claims.job_project_path, claims.source_project_path];
    return {
        repository,
        repositoryId: id(claims.project_id),
        branch: claims.ref_type === "branch" ? text(claims.ref) : null,
        ref: text(claims.ref_path) || text(claims.ref),
        environment: text(claims.environment),
        // A merge request's pipeline names both the project it runs in and the
        // one its code comes from.
        outside: others.some((path) => path !== undefined && text(path).toLowerCase() !== repository)
    };
}

type Rule = Awaited<ReturnType<typeof rulesOf>>[number];

function rulesOf(projectId: string, issuer: string) {
    return prisma.deployCiRule.findMany({
        where: { projectId, issuer },
        include: { user: { select: { isAdmin: true } }, project: { select: { orgId: true } } }
    });
}

/** The same repository: by its id once that is known, so a name somebody else took
 *  is not it, and one that was renamed still is. */
const isSameRepository = (rule: Rule, job: Job) =>
    rule.repositoryId ? rule.repositoryId === job.repositoryId : rule.repository === job.repository;

function environmentMatches(rule: Rule, job: Job): boolean {
    if (!rule.environment) return true;
    // GitHub takes "Production" and "production" for the same one; GitLab does not.
    if (rule.provider === "github")
        return rule.environment.toLowerCase() === job.environment.toLowerCase();
    return rule.environment === job.environment;
}

function chosenRule(rules: readonly Rule[], job: Job): Rule {
    const known = rules.filter((rule) => isSameRepository(rule, job));
    if (known.length === 0) {
        const taken = rules.some((rule) => rule.repository === job.repository);
        throw new DeployApiRefusal(
            403,
            taken
                ? "This is not the repository that was trusted: another one has its name now. Remove it from the project's tokens and add it again."
                : "This project does not trust this repository. Add it to the project's tokens."
        );
    }
    if (job.outside)
        throw new DeployApiRefusal(403, "A pipeline that runs a fork's code cannot deploy.");
    const rule = known.find(
        (one) => (!one.branch || one.branch === job.branch) && environmentMatches(one, job)
    );
    if (!rule)
        throw new DeployApiRefusal(
            403,
            "This project trusts the repository, but not on this branch or environment."
        );
    return rule;
}

const REFUSED = "That is not a valid identity for one of this Polaris's projects.";

export async function exchangeCiIdentity(
    token: string
): Promise<{ token: string; expiresAt: string; projectId: string }> {
    const read = identity.readIdentityToken(token.trim());
    const projectId = read && audienceProject(read.claims.aud);
    const issuer = text(read?.claims.iss);
    if (!read || !projectId || !issuer || !identity.isCurrent(read))
        throw new DeployApiRefusal(401, REFUSED);
    if (!identity.isFor(read, ciAudience(projectId))) throw new DeployApiRefusal(401, REFUSED);

    const rules = await rulesOf(projectId, issuer);
    const [first] = rules;
    if (!first) throw new DeployApiRefusal(401, REFUSED);
    // A server on this network is only read for an administrator's rule.
    const allowPrivate = rules.some((rule) => rule.user.isAdmin);
    const key = await publishedKey(issuer, read.keyId, allowPrivate);
    if (!key || !identity.isSignedBy(read, key)) throw new DeployApiRefusal(401, REFUSED);

    // Signed from here on, so what is wrong can be said.
    const job = jobOf(first.provider, read.claims);
    if (!job.repository || !job.repositoryId) throw new DeployApiRefusal(401, REFUSED);
    const rule = chosenRule(rules, job);

    const now = new Date();
    const expiresAt = new Date(now.getTime() + KEY_LASTS_MS);
    const issued = await createApiKey(
        rule.userId,
        {
            name: job.repository.slice(-64),
            description: (await readerWords("api"))("words.mintedToken"),
            environment: "production",
            scopes: ["deploy.read", "deploy.manage"],
            allowedCidrs: [],
            allowedCountries: [],
            allowedContinents: [],
            allowedUserAgents: [],
            deniedUserAgents: [],
            groupIds: [],
            expiresInDays: 0
        },
        { ci: { ruleId: rule.id, projectId, expiresAt } }
    );
    await prisma.deployCiRule.updateMany({
        where: { id: rule.id },
        data: {
            repositoryId: job.repositoryId,
            lastUsedAt: now,
            lastRef: job.ref.slice(0, 512) || null
        }
    });
    // Renamed since: shown by its new name, unless that one is already trusted here.
    if (rule.repository !== job.repository)
        await prisma.deployCiRule
            .updateMany({ where: { id: rule.id }, data: { repository: job.repository } })
            .catch(() => undefined);
    await prisma.apiKey.deleteMany({
        where: { ciRuleId: rule.id, expiresAt: { lt: new Date(now.getTime() - ENDED_KEPT_MS) } }
    });
    await recordDeployAudit({
        actorId: rule.userId,
        action: "deploy.project.ci.key",
        orgId: rule.project.orgId ?? undefined,
        targetType: "project",
        targetId: projectId,
        metadata: { repository: job.repository, ref: job.ref, prefix: issued.prefix }
    });
    return { token: issued.secret, expiresAt: expiresAt.toISOString(), projectId };
}
