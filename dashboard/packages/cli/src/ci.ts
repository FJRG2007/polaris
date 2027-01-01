/**
 * Signing in from a CI job with nothing stored: the job's own identity, signed by
 * the CI, is exchanged for a key that deploys one project for half an hour.
 *
 * GitHub Actions hands the identity out on request (`permissions: id-token:
 * write`); GitLab puts it in the variable the job names (`id_tokens`).
 */

import { z } from "zod";
import { CliError } from "./errors.js";
import { call, type Fetch } from "./api.js";
import type { Host } from "./paths.js";

const issuedSchema = z.object({ token: z.string().min(1) });
const githubSchema = z.object({ value: z.string().min(1) });
const TIMEOUT_MS = 20_000;

async function identityOf(project: string, env: Host["env"], doFetch: Fetch): Promise<string> {
    if (env.POLARIS_ID_TOKEN) return env.POLARIS_ID_TOKEN;
    const address = env.ACTIONS_ID_TOKEN_REQUEST_URL;
    const bearer = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    if (!address || !bearer)
        throw new CliError(
            "POLARIS_PROJECT is set, and this job was given no identity to show. On GitHub Actions add `permissions: id-token: write` to the job; on GitLab add an `id_tokens` entry named POLARIS_ID_TOKEN.",
            2
        );
    const url = new URL(address);
    // Addressed to this project, so it says nothing to anybody else.
    url.searchParams.set("audience", `polaris-deploy:${project}`);
    const response = await doFetch(url.href, {
        headers: { authorization: `Bearer ${bearer}`, accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS)
    }).catch(() => null);
    const body: unknown = response?.ok ? await response.json().catch(() => null) : null;
    const parsed = githubSchema.safeParse(body);
    if (!parsed.success)
        throw new CliError("GitHub did not hand out this job's identity. Run the job again.");
    return parsed.data.value;
}

/** The key this job deploys with. */
export async function ciToken(
    url: string,
    project: string,
    env: Host["env"],
    doFetch: Fetch
): Promise<string> {
    const token = await identityOf(project, env, doFetch);
    const issued = await call(
        { url, token: null },
        "POST",
        "/api/v1/deploy/ci-token",
        issuedSchema,
        { fetch: doFetch, body: { token } }
    );
    return issued.token;
}
