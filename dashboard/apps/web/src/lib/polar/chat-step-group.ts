/**
 * Which fold a finished step of Polar's chat belongs to, so consecutive steps
 * of one kind read as one line ("Searched the web 3 times", "Read 2 files")
 * the way Polar Code's thread folds them (`code-steps.ts`). A web search, a
 * page read and a repository read, list or search fold by the shared verb;
 * a browser action folds with the same action; any other tool with itself.
 * Commands run on a server fold into "Ran 7 commands", each still a row of
 * its own when opened; one that was refused, cut off or exited non-zero stands
 * alone, so a failure is never hidden in a fold. Pure and client-safe.
 */

import { browserStepOf } from "@/lib/polar/browser-steps";
import { repoStepOf } from "@/lib/polar/code-host";
import { webStepOf } from "@/lib/polar/web-sources";
import * as serverCommand from "@/lib/polar/server-command";
import { stepVerbOf, type CodeStepVerb } from "@/lib/polar/code-steps";
import { commandExitOf, type ActionStep } from "@/lib/polar/action-display";
import { TASK_TOOL } from "@/lib/polar/subagents/shared";

export function chatStepGroup(name: string, input: unknown, output?: unknown): string | null {
    if (serverCommand.serverCommandOf(name, input)) {
        if (serverCommand.commandFailed(output)) return null;
        const exit = commandExitOf(output);
        return exit === null || exit === 0 ? "command" : null;
    }
    const repo = repoStepOf(name, input);
    if (repo)
        return repo.kind === "read"
            ? "read"
            : repo.kind === "search"
              ? "grep"
              : repo.kind === "list"
                ? "list"
                : `repo:${repo.kind}`;
    const browser = browserStepOf(name, input);
    if (browser) return `browser:${browser.kind}`;
    const web = webStepOf(name, input);
    if (web) return web.kind === "search" ? "webSearch" : "webFetch";
    return `tool:${name}`;
}

/**
 * What kind of work a chat step is, for the action display
 * (`action-display.ts`): a command on a server is a command, a repository
 * read, list or search is the same work in a Code session, a web search or
 * page read is the web; any other tool is read by its own name. With what
 * the step acted on, which the chat's own tools name in their own words.
 */
export function chatStepKind(
    name: string,
    input: unknown
): {
    verb: CodeStepVerb;
    fields: Partial<Pick<ActionStep, "command" | "path" | "query" | "url" | "pattern">>;
} {
    if (name === TASK_TOOL) return { verb: "task", fields: {} };
    const run = serverCommand.serverCommandOf(name, input);
    if (run) return { verb: "command", fields: { command: run.command } };
    const repo = repoStepOf(name, input);
    if (repo) {
        if (repo.kind === "read") return { verb: "read", fields: { path: repo.detail } };
        if (repo.kind === "list") return { verb: "list", fields: { path: repo.detail } };
        if (repo.kind === "search") return { verb: "grep", fields: { pattern: repo.detail } };
        return { verb: "other", fields: {} };
    }
    if (browserStepOf(name, input)) return { verb: "other", fields: {} };
    const web = webStepOf(name, input);
    if (web) {
        const record = (input && typeof input === "object" ? input : {}) as { url?: unknown };
        return web.kind === "search"
            ? { verb: "webSearch", fields: web.detail ? { query: web.detail } : {} }
            : {
                  verb: "webFetch",
                  fields: { url: typeof record.url === "string" ? record.url : web.detail }
              };
    }
    return { verb: stepVerbOf(name), fields: {} };
}
