/**
 * The collapsed "Details" block of a pull request's status comment: how the
 * review was run, which commits it covers and which files.
 *
 * Everything that came from GitHub or a setting is written through `code`, so a
 * branch or a file name cannot break out into markdown, HTML or a mention.
 *
 * Server-only.
 */

import { z } from "zod";

/** Files listed before the rest are counted. */
export const MAX_LISTED_FILES = 50;
const MAX_CACHED = 200;

const sha = z.string().regex(/^[0-9a-f]{7,64}$/);
const pullSchema = z.object({
    head: z.object({ sha, ref: z.string() }),
    base: z.object({ sha }),
    changed_files: z.number().int().nonnegative()
});
const filesSchema = z.array(z.object({ filename: z.string() }));

export interface PullFacts {
    head: string;
    base: string;
    branch: string;
    total: number;
    /** The first `MAX_LISTED_FILES`, or null when they could not be read. */
    files: readonly string[] | null;
}

/** By base and head commit, so a pull request's files are read once per push. */
const filesByRange = new Map<string, readonly string[]>();
/** By run, from the moment it started: a later push must not change which
 *  commits a finished review says it read. A restart forgets it. */
const factsByRun = new Map<string, PullFacts>();

function remember<V>(map: Map<string, V>, key: string, value: V): void {
    map.delete(key);
    map.set(key, value);
    if (map.size > MAX_CACHED) map.delete(map.keys().next().value!);
}

/** What the pull request holds, or null when GitHub did not say. Never throws:
 *  the status is worth posting without it. */
export async function pullFacts(
    request: (path: string) => Promise<Response>,
    fullName: string,
    number: number,
    run: { id: string; started: boolean } | null
): Promise<PullFacts | null> {
    const kept = run ? factsByRun.get(run.id) : undefined;
    if (kept) return kept;
    try {
        const response = await request(`/pulls/${number}`);
        if (!response.ok) return null;
        const pull = pullSchema.parse(await response.json());
        const key = `${fullName}@${pull.base.sha}...${pull.head.sha}`;
        let files = filesByRange.get(key) ?? null;
        if (!files) {
            const listed = await request(`/pulls/${number}/files?per_page=${MAX_LISTED_FILES}`);
            if (listed.ok) {
                files = filesSchema.parse(await listed.json()).map((file) => file.filename);
                remember(filesByRange, key, files);
            }
        }
        const facts = {
            head: pull.head.sha,
            base: pull.base.sha,
            branch: pull.head.ref,
            total: pull.changed_files,
            files
        };
        if (run?.started && files) remember(factsByRun, run.id, facts);
        return facts;
    } catch (error) {
        console.error(`[agent-runs] could not read ${fullName}#${number} for its status:`, error);
        return null;
    }
}

/** Text shown literally, on one line: every character markdown or HTML could
 *  read is written as an entity. */
export function code(text: string): string {
    const safe = text
        .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
        .replace(/[^A-Za-z0-9 ./-]/gu, (char) => `&#${char.codePointAt(0)};`);
    return `<code>${safe}</code>`;
}

function details(summary: string, lines: readonly string[]): string {
    return `<details>\n<summary>${summary}</summary>\n\n${lines.join("\n")}\n\n</details>`;
}

export interface DetailsInput {
    fullName: string;
    model: string | null;
    runId: string | null;
    pull: PullFacts | null;
}

export function detailsBlock({ fullName, model, runId, pull }: DetailsInput): string {
    const config = [`- Repository: ${code(fullName)}`];
    if (pull) config.push(`- Branch: ${code(pull.branch)}`);
    config.push("- Execution: Polaris server");
    if (model) config.push(`- Model: ${code(model)}`);
    if (runId) config.push(`- Run ID: ${code(runId)}`);
    const sections = [details("Run configuration", config)];
    if (pull) {
        const link = (commit: string) =>
            `[${code(commit.slice(0, 7))}](https://github.com/${fullName}/commit/${commit})`;
        sections.push(
            details("Commits", [
                `Changes between the base ${link(pull.base)} and the head ${link(pull.head)}.`
            ])
        );
        if (pull.files) {
            const listed = pull.files.slice(0, MAX_LISTED_FILES).map((file) => `- ${code(file)}`);
            const more = pull.total - listed.length;
            if (more > 0) listed.push(`- and ${more} more`);
            sections.push(details(`Files selected for processing: ${pull.total}`, listed));
        }
    }
    return details("Details", [sections.join("\n\n")]);
}
