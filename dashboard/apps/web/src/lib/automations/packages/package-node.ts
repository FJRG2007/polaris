/**
 * `core.package`: one action of an automation package, run at the exact
 * version the step was saved with.
 *
 * - The step's settings are filled from the run and checked against that
 *   version's fields before anything is sent.
 * - The credential is the automation secret the step names, opened only here
 *   and redacted from everything the step stores, like every secret a step
 *   reads. Code actions never see it: the server adds it to their requests.
 * - Every request goes through the HTTP node's guarded fetch, https only, to a
 *   host the package declares, and counts against the connection's rate limit.
 * - A failure is a code the runs view words (`runErrors.*`); a service's own
 *   reason is kept in the step's output, never an internal error.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { runBuiltin } from "./builtin-handlers";
import { pinnedPackageAction } from "./registry";
import { rateLimit } from "@/lib/rate-limit-service";
import { runCode, SandboxHttpRefusal } from "../code-sandbox";
import { keptHeaders, readBody, send } from "../nodes/http-node";
import { StepError, StepRefusal, type NodeIo, type RunContext, type ServerNode } from "../types";

type Config = z.infer<(typeof core.CORE_NODE_CONFIGS)["core.package"]>;
type Manifest = core.PackageManifest;
type RequestRun = Extract<core.PackageRun, { kind: "request" }>;

const L = core.AUTOMATION_LIMITS;
const TIMEOUT_MS = 120_000;

/** One request through the connection's rate limit; past it, a failure a retry may wait out. */
async function throttle(manifest: Manifest, config: Config, io: NodeIo): Promise<void> {
    if (!manifest.rateLimit) return;
    const key = `automation-package:${manifest.id}:${config.connectionId || io.automationId}`;
    const verdict = await rateLimit(key, manifest.rateLimit.requests, manifest.rateLimit.perSeconds * 1000);
    if (!verdict.ok) throw new StepError("packageLimited");
}

/** The headers a rendered request carries; the one holding the credential is dropped on a redirect off its origin. */
function outgoing(rendered: core.RenderedRequest, manifest: Manifest) {
    const headers = new Headers(rendered.headers);
    headers.set("user-agent", "Polaris-Automations");
    if (rendered.contentType) headers.set("content-type", rendered.contentType);
    const auth = manifest.auth;
    const secretHeaders =
        auth.kind === "token" && auth.in === "header" ? [(auth.name || "authorization").toLowerCase()] : [];
    return {
        method: rendered.method,
        url: rendered.url,
        headers,
        body: rendered.body,
        timeoutMs: L.httpTimeoutMs,
        secretHeaders
    };
}

async function exchange(
    rendered: core.RenderedRequest,
    manifest: Manifest,
    config: Config,
    io: NodeIo
): Promise<{ status: number; ok: boolean; headers: Record<string, string>; link: string | null; body: unknown }> {
    if (rendered.body !== null && core.byteLength(rendered.body) > L.eventPayloadBytes) throw new StepError("bodyTooLarge");
    await throttle(manifest, config, io);
    const { response } = await send(outgoing(rendered, manifest), io);
    const body = await readBody(response, rendered.method);
    return { status: response.status, ok: response.ok, headers: keptHeaders(response), link: response.headers.get("link"), body };
}

function rendering<T>(work: () => T): T {
    try {
        return work();
    } catch (caught) {
        if (caught instanceof core.PackageRequestError) throw new StepError(caught.code === "badUrl" ? "badUrl" : "packageHost");
        throw caught;
    }
}

async function runRequest(
    manifest: Manifest,
    action: core.PackageAction,
    run: RequestRun,
    input: Record<string, unknown>,
    credential: string | null,
    config: Config,
    io: NodeIo
) {
    let rendered = rendering(() => core.renderPackageRequest(manifest, action, run.request, input, credential));
    const pages = run.pagination?.maxPages ?? 1;
    const items: unknown[] = [];
    let status = 0;
    for (let page = 0; page < pages; page++) {
        const answer = await exchange(rendered, manifest, config, io);
        status = answer.status;
        if (!answer.ok) throw new StepError(`httpStatus:${answer.status}`, { status: answer.status, body: answer.body });
        const read = core.readPackageResponse(run.response, answer.body);
        if (!read.ok) throw new StepError("packageRefused", { said: read.message });
        if (!run.pagination) return { output: { status, data: read.value } };
        if (Array.isArray(read.value)) items.push(...read.value);
        else if (read.value !== undefined) items.push(read.value);
        let next: URL | null = null;
        if (run.pagination.kind === "linkHeader") {
            const link = core.nextLink(answer.link);
            next = link ? new URL(link, rendered.url) : null;
        } else {
            const cursor = core.resolvePath(answer.body, run.pagination.cursorPath);
            if (typeof cursor === "string" && cursor !== "") {
                next = new URL(rendered.url);
                next.searchParams.set(run.pagination.param, cursor);
            }
        }
        if (!next || next.protocol !== "https:" || !core.hostAllowed(next.hostname, manifest.hosts)) break;
        rendered = { ...rendered, url: next.href };
    }
    return { output: { status, data: items } };
}

/** What code may ask `http` for: a request in the same shape a manifest declares. */
const sandboxRequestSchema = z.object({
    method: z.enum(core.HTTP_METHODS).default("GET"),
    url: z.string().url().max(4_000),
    headers: z.record(z.string().max(100), z.string().max(4_000)).default({}),
    query: z.record(z.string().max(100), z.string().max(4_000)).default({}),
    body: z.unknown().optional()
});

async function runCodeAction(
    manifest: Manifest,
    source: string,
    input: Record<string, unknown>,
    credential: string | null,
    config: Config,
    io: NodeIo
) {
    const result = await runCode(
        source,
        [input],
        { timeMs: core.PACKAGE_LIMITS.codeTimeMs, memoryBytes: L.codeMemoryBytes, outputBytes: L.stepDataBytes },
        {
            httpMost: core.PACKAGE_LIMITS.codeRequests,
            http: async (raw) => {
                const parsed = sandboxRequestSchema.safeParse(raw);
                if (!parsed.success) throw new SandboxHttpRefusal("The request is not in the shape http() takes.");
                const { method, url, headers, query, body } = parsed.data;
                let rendered: core.RenderedRequest;
                try {
                    const target = new URL(url);
                    for (const [name, value] of Object.entries(query)) target.searchParams.set(name, value);
                    core.assertPackageUrl(target, manifest.hosts);
                    const sent: Record<string, string> = {};
                    for (const [name, value] of Object.entries(headers)) sent[name.toLowerCase()] = value;
                    core.applyPackageCredential(manifest.auth, target, sent, credential);
                    const hasBody = body !== undefined && method !== "GET" && method !== "HEAD";
                    rendered = {
                        method,
                        url: target.href,
                        headers: sent,
                        body: hasBody ? JSON.stringify(body) : null,
                        contentType: hasBody ? "application/json" : null
                    };
                } catch {
                    throw new SandboxHttpRefusal(`Requests may only go to ${manifest.hosts.join(", ")} over https.`);
                }
                try {
                    const answer = await exchange(rendered, manifest, config, io);
                    return { status: answer.status, ok: answer.ok, headers: answer.headers, body: answer.body };
                } catch (caught) {
                    if (caught instanceof StepError) throw new SandboxHttpRefusal(`The request failed: ${caught.code}.`);
                    throw caught;
                }
            }
        }
    );
    if (!result.ok) {
        if (result.kind === "timeout") throw new StepError("timeout");
        throw new StepError("packageFailed", { said: result.message, logs: result.logs });
    }
    const [first, ...rest] = result.items;
    return { output: { data: rest.length === 0 ? first : result.items } };
}

export const packageNode: ServerNode<Config> = {
    type: "core.package",
    meta: core.CORE_NODE_META["core.package"],
    config: core.CORE_NODE_CONFIGS["core.package"],
    timeoutMs: TIMEOUT_MS,
    run: async (config, context: RunContext, io) => {
        const found = pinnedPackageAction(config.package, config.action, config.version);
        if (!found) throw new StepError("packageMissing");
        const { manifest, action } = found;
        let input: Record<string, unknown>;
        try {
            input = core.resolvePackageInput(action, config.input, context);
        } catch (caught) {
            if (caught instanceof core.PackageInputError) throw new StepError("packageInput", { field: caught.field });
            throw caught;
        }
        io.recordInput({ package: manifest.id, action: action.id, version: action.version, input });
        let credential: string | null = null;
        if (manifest.auth.kind !== "none") {
            if (!config.connectionId) throw new StepRefusal("connectionMissing");
            credential = await io.secret(config.connectionId);
        }
        const run = action.run;
        if (run.kind === "request") return runRequest(manifest, action, run, input, credential, config, io);
        if (run.kind === "code") return runCodeAction(manifest, run.source, input, credential, config, io);
        return { output: { data: await runBuiltin(run.handler, input, io) } };
    }
};
