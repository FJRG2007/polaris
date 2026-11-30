/**
 * The person's own hooks in a native session: the account's and the
 * repository's from Polar's settings (`/api/agents/sessions/:id/hooks`, read
 * with the session token when the engine starts) and the checkout's own
 * `.claude/settings.json`, `.claude/settings.local.json` and
 * `.polaris/settings.json`, as Claude Code reads its project hooks.
 *
 * They run here, in the session's sandbox and nowhere else: a command hook is
 * a process of the workspace (`ws.exec`), started from an argument array - the
 * shell form hands the person's own command to `sh -c` as one argument with
 * the event on standard input, nothing of Polaris's spliced into it, and the
 * exec form (`args`) runs the program with no shell at all. An http hook is a
 * POST from this machine, a prompt hook a question to the session's model.
 *
 * Server-free, like the rest of the engine.
 */

import { z } from "zod";
import * as path from "node:path";
import { shellArgv } from "@/lib/polar/native/tools";
import * as schema from "@/lib/polar/user-hooks/schema";
import * as runner from "@/lib/polar/user-hooks/runner";
import type { Workspace } from "@/lib/polar/native/workspace";
import { NO_OUTCOME, type HookOutcome } from "@/lib/polar/user-hooks/outcome";

/** What the engine calls at each event. */
export interface UserHooks {
    run(event: schema.HookEvent, input: runner.HookInput, signal: AbortSignal): Promise<HookOutcome>;
    /** What is loaded, for `/hooks`. */
    readonly sources: readonly runner.HookSource[];
}

/** The checkout's own settings files that may carry hooks, in Claude Code's order. */
export const REPO_SETTINGS_FILES = [".claude/settings.json", ".claude/settings.local.json", ".polaris/settings.json"] as const;

const listSchema = z.object({
    ok: z.literal(true),
    sources: z.array(z.object({ label: z.string().max(200), hooks: z.unknown() })).max(10)
});

/** How long the engine waits for the person's hooks before starting without them. */
const LIST_WAIT_MS = 15_000;

/** The person's hook sets from Polaris, or none when it cannot be read. */
export async function fetchUserHookSources(
    url: string,
    token: string,
    fetchImpl: typeof fetch = fetch
): Promise<runner.HookSource[]> {
    try {
        const response = await fetchImpl(url, {
            headers: { authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(LIST_WAIT_MS)
        });
        if (!response.ok) return [];
        const listed = listSchema.safeParse(await response.json());
        if (!listed.success) return [];
        return listed.data.sources.map((source) => ({
            label: source.label,
            config: schema.readHooksConfig(source.hooks).config
        }));
    } catch {
        return [];
    }
}

/** The checkout's own hook sets; a missing or unreadable file is none. */
export async function repoHookSources(ws: Workspace): Promise<runner.HookSource[]> {
    const out: runner.HookSource[] = [];
    for (const file of REPO_SETTINGS_FILES) {
        try {
            const text = (await ws.readFile(path.join(ws.root, file))).toString("utf8");
            const config = schema.readHooksConfig(schema.hooksOfSettingsFile(text)).config;
            if (schema.handlerCount(config) > 0) out.push({ label: file, config });
        } catch {
            // No such file: nothing to run.
        }
    }
    return out;
}

export interface SandboxHookParts {
    readonly ws: Workspace;
    readonly sources: readonly runner.HookSource[];
    /** A prompt hook's question to the model; absent, prompt hooks are skipped. */
    readonly ask?: (prompt: string, model: string | undefined, signal: AbortSignal) => Promise<string>;
    readonly fetchImpl?: typeof fetch;
}

/** The executors of this sandbox. */
export function sandboxExecutors(parts: SandboxHookParts): runner.HookExecutors {
    const send = parts.fetchImpl ?? fetch;
    return {
        async command(handler, input, timeoutMs, signal) {
            const argv = handler.args ? [handler.command, ...handler.args] : shellArgv(parts.ws.platform, handler.command);
            const result = await parts.ws.exec(argv, {
                input,
                timeoutMs,
                signal,
                // Claude Code's variable, so a hook written for it finds the checkout.
                env: { CLAUDE_PROJECT_DIR: parts.ws.root }
            });
            return {
                code: result.code,
                stdout: result.stdout,
                stderr: result.stderr,
                timedOut: result.timedOut || result.aborted
            };
        },
        async http(handler, body, _timeoutMs, signal) {
            const response = await send(handler.url, {
                method: "POST",
                headers: { ...(handler.headers ?? {}), "content-type": "application/json" },
                body,
                redirect: "error",
                signal
            });
            return { status: response.status, body: await response.text() };
        },
        ...(parts.ask
            ? {
                  prompt: (text: string, model: string | undefined, _timeoutMs: number, signal: AbortSignal) =>
                      parts.ask!(text, model, signal)
              }
            : {})
    };
}

/** The session's hooks, run in its sandbox. With nothing configured every
 *  event costs nothing. */
export function sandboxUserHooks(parts: SandboxHookParts): UserHooks {
    const executors = sandboxExecutors(parts);
    const empty = parts.sources.every((source) => schema.handlerCount(source.config) === 0);
    return {
        sources: parts.sources,
        async run(event, input, signal) {
            if (empty) return NO_OUTCOME;
            return (await runner.runHooks(parts.sources, event, input, executors, signal)).outcome;
        }
    };
}

/** `/hooks`: what is loaded, one line per event and matcher. Pure. */
export function describeHooks(sources: readonly runner.HookSource[]): string {
    const lines: string[] = [];
    for (const source of sources) {
        for (const event of schema.HOOK_EVENTS) {
            for (const group of source.config[event] ?? []) {
                const matcher = schema.MATCHER_FIELD[event] && group.matcher ? ` [${group.matcher}]` : "";
                for (const handler of group.hooks) lines.push(`${source.label}: ${event}${matcher} ${runner.handlerLabel(handler)}`);
            }
        }
    }
    return lines.length > 0 ? lines.join("\n") : "No hooks are set for this session.";
}
