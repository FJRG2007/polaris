"use server";

/**
 * A Compose file as services: read it for the form, then create what was chosen.
 * The file is read again on the server when creating, so what is made is what it
 * says and not what a browser sent back.
 */

import { z } from "zod";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { setWafLogin } from "@/lib/waf-login";
import { listHosts } from "@/lib/host-service";
import { requirePermission } from "@/lib/session";
import * as stack from "@/lib/deploy/stack-create";
import { failure, firstIssue, reply } from "./reply";
import { assertScopeOwner } from "@/lib/waf-service";
import { ensurePublicIp } from "@/lib/domain-service";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { parseGithubRepo } from "@/lib/repo-reference";
import { readGithubStack } from "@/lib/github-service";
import { principalsWithinReach } from "@/lib/waf-login";
import { addApplicationDomain } from "@/lib/deploy-service";
import { wafPrincipalGrantSchema, WAF_LIST_MAX } from "@polaris/core";
import { getFlagsForEnvironment } from "@/lib/deploy-project-service";
import { requireEnvironmentAccess } from "@/lib/deploy-project-access";
import { githubRepoChoiceRefusal, githubTokenForUser } from "@/lib/github-access";
import { getOrCreateHostTarget, getOrCreateLocalTarget } from "@/lib/deploy-target-service";
import {
    MAX_STACK_BYTES,
    MAX_STACK_SERVICES,
    readStack,
    StackFileError,
    type StackInput,
    type StackPlan,
    type StackService
} from "@/lib/deploy/stack-file";

const sourceSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("repository"),
        url: z.string().trim().max(500),
        branch: z.string().trim().min(1).max(255),
        /** The file in it; absent takes the one closest to the top. */
        path: z.string().trim().max(1024).optional()
    }),
    z.object({ kind: z.literal("text"), text: z.string().max(MAX_STACK_BYTES) })
]);

const readSchema = z.object({
    environmentId: z.string().uuid(),
    source: sourceSchema,
    values: z
        .record(z.string().max(256), z.string().max(8192))
        .refine((values) => Object.keys(values).length <= 200)
        .default({})
});

const createSchema = readSchema.extend({
    serverId: z.string().max(64).optional(),
    services: z
        .array(z.object({ key: z.string().max(256), web: z.boolean() }))
        .min(1, "stack.none")
        .max(MAX_STACK_SERVICES),
    login: z
        .object({
            loginAllowPrincipals: z.array(wafPrincipalGrantSchema).max(WAF_LIST_MAX),
            loginDenyPrincipals: z.array(wafPrincipalGrantSchema).max(WAF_LIST_MAX)
        })
        .optional()
});

/** A service of the file as the form shows it: what it will have, no values. */
export interface StackServiceView
    extends Pick<
        StackService,
        "key" | "name" | "problem" | "image" | "port" | "web" | "after" | "optional" | "notes"
    > {
    readonly folder: string | null;
    readonly taken: boolean;
    readonly variables: number;
    readonly volumes: readonly string[];
    readonly files: readonly string[];
}

export interface StackView {
    readonly path: string | null;
    /** Every Compose file the repository has. */
    readonly candidates: readonly string[];
    readonly services: readonly StackServiceView[];
    readonly needs: StackPlan["needs"];
}

type Source = z.infer<typeof sourceSchema>;

/** The file and what stands beside it, read as the person asking. */
async function load(
    source: Source,
    userId: string
): Promise<{ input: StackInput; path: string | null; candidates: string[] } | { error: string }> {
    if (source.kind === "text")
        return { input: { text: source.text, directory: null }, path: null, candidates: [] };
    const repo = parseGithubRepo(source.url);
    if (!repo) return { error: await reply("stack.onlyGithub") };
    const token = await githubTokenForUser(userId, repo.owner);
    const found = await readGithubStack(repo.owner, repo.repo, source.branch, source.path, token);
    return found ?? { error: await reply("stack.noFile") };
}

async function problemOf(caught: unknown): Promise<string> {
    if (caught instanceof StackFileError)
        return reply(`stack.file.${caught.reason}`, { max: MAX_STACK_SERVICES });
    return failure(caught, "stack.readFailed");
}

export async function readStackAction(value: unknown): Promise<{ error?: string; stack?: StackView }> {
    const user = await requirePermission("deploy.manage");
    const parsed = readSchema.safeParse(value);
    if (!parsed.success) return { error: await firstIssue(parsed.error, "stack.readFailed") };
    const { environmentId, source, values } = parsed.data;
    try {
        await requireEnvironmentAccess(environmentId, user.id, "service.create");
        const loaded = await load(source, user.id);
        if ("error" in loaded) return loaded;
        const plan = readStack({ ...loaded.input, values });
        const taken = new Set(
            await stack.namesTaken(
                environmentId,
                plan.services.map((service) => service.name)
            )
        );
        return {
            stack: {
                path: loaded.path,
                candidates: loaded.candidates,
                needs: plan.needs,
                services: plan.services.map((service) => ({
                    key: service.key,
                    name: service.name,
                    problem: service.problem,
                    image: service.build ? null : service.image,
                    folder: service.build ? service.build.directory || "/" : null,
                    port: service.port,
                    web: service.web,
                    after: service.after,
                    optional: service.optional,
                    notes: service.notes,
                    taken: taken.has(service.name),
                    variables: service.variables.length,
                    volumes: service.volumes.map((volume) => volume.mountPath),
                    files: service.files.map((file) => file.path)
                }))
            }
        };
    } catch (caught) {
        return { error: await problemOf(caught) };
    }
}

export async function createStackAction(
    value: unknown
): Promise<{ error?: string; created?: number }> {
    const user = await requirePermission("deploy.manage");
    const parsed = createSchema.safeParse(value);
    if (!parsed.success) return { error: await firstIssue(parsed.error, "stack.createFailed") };
    const { environmentId, source, values, login } = parsed.data;
    try {
        const { ownerId } = await requireEnvironmentAccess(environmentId, user.id, "service.create");
        if (login) {
            try {
                await assertScopeOwner(user.id, "environment", environmentId);
            } catch {
                return { error: await reply("service.loginNotOwner") };
            }
            const sent = [...login.loginAllowPrincipals, ...login.loginDenyPrincipals];
            if (!(await principalsWithinReach(user, sent.map((grant) => grant.ref), new Set())))
                return { error: await reply("service.loginOutOfReach") };
        }
        if (source.kind === "repository") {
            const refusal = await githubRepoChoiceRefusal(user, ownerId, source.url);
            if (refusal) return { error: refusal };
        }
        const loaded = await load(source, user.id);
        if ("error" in loaded) return loaded;
        const plan = readStack({ ...loaded.input, values });

        const web = new Map(parsed.data.services.map((entry) => [entry.key, entry.web]));
        const chosen = plan.services.filter((service) => web.has(service.key));
        if (chosen.length !== web.size) return { error: await reply("stack.changed") };
        const broken = chosen.find((service) => service.problem);
        if (broken) return { error: await reply("stack.broken", { name: broken.key }) };
        const names = chosen.map((service) => service.name);
        const twice = names.find((name, at) => names.indexOf(name) !== at);
        const taken = twice ?? (await stack.namesTaken(environmentId, names))[0];
        if (taken) return { error: await reply("stack.taken", { name: taken }) };

        const { serverId } = parsed.data;
        const host =
            serverId && serverId !== "local"
                ? (await listHosts(ownerId)).find((item) => item.id === serverId)
                : null;
        if (host === undefined) return { error: await reply("service.serverNotFound") };
        const target = host
            ? await getOrCreateHostTarget(host.id, ownerId, host.name)
            : await getOrCreateLocalTarget(ownerId);
        const flags = await getFlagsForEnvironment(environmentId);
        const created = await stack.createStack(chosen, {
            environmentId,
            targetId: target.id,
            ownerId,
            keepReleases: flags.keepReleasesByDefault,
            repository:
                source.kind === "repository"
                    ? {
                          url: source.url,
                          branch: source.branch,
                          autoDeploy: flags.autoDeployNewServices
                      }
                    : null
        });
        // Before any of them has an address, so none is ever reachable without it.
        if (login)
            try {
                for (const { id, service } of created)
                    if (web.get(service.key))
                        await setWafLogin(user, "application", id, { requireLogin: true, ...login });
            } catch (error) {
                console.error("polaris: the login of a new set of services was not saved:", error);
                await stack.removeStack(created, ownerId);
                return { error: await reply("stack.loginNotSaved") };
            }
        for (const { id } of created)
            await recordDeployAudit({
                actorId: user.id,
                action: "deploy.app.create",
                targetType: "application",
                targetId: id
            });
        const requestHeaders = await headers();
        await ensurePublicIp(requestHeaders.get("x-server-ip") ?? requestHeaders.get("host"));
        if (flags.autoSubdomain)
            for (const { id, service } of created)
                if (web.get(service.key))
                    await addApplicationDomain(id, ownerId, {
                        targetPort: service.port ?? (service.build ? 3000 : 80)
                    }).catch(() => undefined);
        // Minutes of work, reported on each service's own page.
        void stack.deployStack(created, ownerId, user.id);
        revalidatePath("/apps/deploy");
        return { created: created.length };
    } catch (caught) {
        return { error: await problemOf(caught) };
    }
}
