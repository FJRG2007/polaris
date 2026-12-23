/**
 * The GitHub token a run works with.
 *
 * The runtime does not get a long-lived credential. It presents GitHub's own OIDC
 * assertion, which names the repository its job belongs to, and gets back an
 * installation token scoped to that repository and to the permissions a run
 * uses (AGENT_RUN_PERMISSIONS), nothing else. The App's private
 * key never leaves this instance.
 *
 * The body may name fewer permissions, never more, and a repository set to
 * read-only gets no token that can push. The `repos` query parameter only counts
 * on a request for read access to contents, and only for repositories an operator
 * linked to this one: a run cannot widen its own reach by asking.
 */

import { z } from "zod";
import * as runTokens from "@/lib/agents/run-token";
import { authenticateRun } from "@/lib/agents/agent-auth";
import * as scoping from "@/lib/github-installation-scope";
import { repositoryToken, RepositoryTokenRefusal } from "@/lib/agents/repository-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
    permissions: z.record(z.string(), z.enum(["read", "write"])).optional()
});

async function readBody(request: Request): Promise<z.infer<typeof bodySchema> | null> {
    const text = await request.text();
    if (!text.trim()) return {};
    try {
        return bodySchema.parse(JSON.parse(text));
    } catch {
        return null;
    }
}

/** The linked repositories a request names, as the server resolved them. */
async function linkedAsked(request: Request, repo: runTokens.RunRepository): Promise<string[]> {
    const own = repo.repoFullName.split("/")[1]?.toLowerCase();
    const asked = new Set(
        (new URL(request.url).searchParams.get("repos") ?? "")
            .split(",")
            .map((name) => name.trim().toLowerCase())
            .filter((name) => name && name !== own)
    );
    if (asked.size === 0) return [];
    const linked = await runTokens.linkedRepositories(repo);
    return linked.filter((name) => asked.has(name.toLowerCase()));
}

export async function POST(request: Request): Promise<Response> {
    const caller = await authenticateRun(request.headers);
    // i18n-ignore read by a machine, not shown to a person
    if (!caller) return Response.json({ error: "not a recognized run" }, { status: 401 });

    const body = await readBody(request);
    // i18n-ignore read by a machine, not shown to a person
    if (!body) return Response.json({ error: "not a valid token request" }, { status: 400 });

    const repo = await runTokens.runRepository(caller.repoId);
    if (!repo) {
        // i18n-ignore read by a machine, not shown to a person
        return Response.json({ error: "this repository is not set up here" }, { status: 404 });
    }

    const allowed = scoping.runPermissions(repo.push);
    const permissions = body.permissions
        ? scoping.permissionsWithin(allowed, body.permissions)
        : allowed;
    if (Object.keys(permissions).length === 0) {
        // i18n-ignore read by a machine, not shown to a person
        return Response.json({ error: "a run is not given those permissions" }, { status: 403 });
    }

    try {
        const linked = scoping.readsContentsOnly(permissions)
            ? await linkedAsked(request, repo)
            : [];
        const token =
            (await runTokens.linkedReadToken(repo.repoFullName, linked).catch((error) => {
                console.error(`[agent-run] linked repositories of ${repo.repoFullName}:`, error);
                return null;
            })) ?? (await repositoryToken(repo.repoFullName, permissions));
        return Response.json({ token }, { headers: { "cache-control": "no-store" } });
    } catch (error) {
        if (!(error instanceof RepositoryTokenRefusal)) throw error;
        // enigma: a RepositoryTokenRefusal's message is a sentence written for the reader in repository-token.ts, never a caught internal error
        return Response.json({ error: error.message }, { status: error.retryable ? 503 : 403 });
    }
}
