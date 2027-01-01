/**
 * Issues on the code hosts a person connected, one shape out. Every call is
 * made with their own sign-in, so the host decides what they may see and change.
 * Server-only.
 */

import { z } from "zod";
import * as shapes from "./shapes";
import * as trackers from "./tracker-source";
import { prisma } from "@polaris/db";
import { read, type Forge } from "@/lib/forges/request";
import { githubTokenForUser } from "@/lib/github-access";
import { forgeRepoList, forgeRepository } from "@/lib/forges/access";

const GITHUB = "https://api.github.com";
const SOURCES_MOST = 200;
const COMMENTS_MOST = 100;

/** What the host answered, for a screen to word. */
export class IssueError extends Error {
    public constructor(public readonly status: number) {
        super(`The code host answered ${status}.`);
    }
}

export interface Repo {
    readonly source: shapes.IssueSource;
    /** Set for a host that is not GitHub. */
    readonly forge?: Forge;
    /** Asks the host; `sent` with a method makes a change. */
    readonly ask: <S extends z.ZodType>(
        path: string,
        schema: S,
        sent?: unknown,
        method?: "POST" | "PATCH" | "PUT"
    ) => Promise<z.output<S>>;
    readonly root: string;
}

const githubName = (url: string): string | null =>
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1] ?? null;

/** The repository behind an address, read as this person, or null. */
export async function repoFor(userId: string, url: string): Promise<Repo | null> {
    const name = githubName(url);
    if (name) {
        const [owner, repo] = name.split("/") as [string, string];
        if (owner.startsWith(".") || repo.startsWith(".")) return null;
        const token = await githubTokenForUser(userId, owner);
        if (!token) return null;
        return {
            source: { url, host: "github", name, login: owner },
            root: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
            ask: async (path, schema, sent, method) => {
                const response = await fetch(`${GITHUB}${path}`, {
                    method: method ?? "GET",
                    headers: {
                        Accept: "application/vnd.github+json",
                        Authorization: `Bearer ${token}`,
                        "X-GitHub-Api-Version": "2022-11-28",
                        ...(sent === undefined ? {} : { "Content-Type": "application/json" })
                    },
                    body: sent === undefined ? undefined : JSON.stringify(sent),
                    cache: "no-store",
                    signal: AbortSignal.timeout(15_000)
                });
                if (!response.ok) throw new IssueError(response.status);
                return schema.parse(await response.json());
            }
        };
    }
    const found = await forgeRepository(userId, url);
    // Bitbucket has no issues of its own to offer.
    if (!found || found.forge.kind === "bitbucket" || !found.login) return null;
    const forge: Forge = found.forge;
    const gitlab = forge.kind === "gitlab";
    return {
        source: {
            url,
            host: gitlab ? "gitlab" : "gitea",
            name: found.path,
            login: found.login
        },
        forge,
        root: gitlab
            ? `/projects/${encodeURIComponent(found.path)}`
            : `/repos/${found.path.split("/").map(encodeURIComponent).join("/")}`,
        ask: async (path, schema, sent, method) =>
            (await read(forge, path, schema, sent, method)).data
    };
}

/** The repositories a person can pick: the ones connected to Code, and those of
 *  their other code hosts. */
export async function issueSources(
    userId: string
): Promise<{ url: string; name: string; host: shapes.IssueHost | "other" }[]> {
    const [connected, forges] = await Promise.all([
        prisma.agentRepo.findMany({
            where: { ownerId: userId, enabled: true },
            select: { repoFullName: true },
            orderBy: { repoFullName: "asc" },
            take: SOURCES_MOST
        }),
        forgeRepoList(userId)
    ]);
    return [
        ...(await trackers.trackerSources(userId)),
        ...connected
            .filter((repo) => /^[\w.-]+\/[\w.-]+$/.test(repo.repoFullName))
            .map((repo) => ({
                url: `https://github.com/${repo.repoFullName}`,
                name: repo.repoFullName,
                host: "github" as const
            })),
        ...forges.repos.slice(0, SOURCES_MOST).map((repo) => ({
            url: repo.url,
            name: repo.fullName,
            host: "other" as const
        }))
    ];
}

export async function listIssues(
    userId: string,
    input: {
        source: string;
        state: shapes.IssueState;
        q: string;
        page: number;
        kind?: shapes.IssueKind;
    }
): Promise<{ source: shapes.IssueSource; items: shapes.Issue[]; more: boolean } | null> {
    if (input.source.startsWith(trackers.TRACKER_SCHEME))
        return trackers.listTrackerIssues(userId, input);
    const repo = await repoFor(userId, input.source);
    if (!repo) return null;
    const { host, name } = repo.source;
    const rows = z.array(shapes.rawIssueSchema);
    const words = shapes.searchWords(input.q);
    const page = `page=${input.page}`;
    const pulls = input.kind === "pull";
    const segment = !pulls ? "issues" : host === "gitlab" ? "merge_requests" : "pulls";
    // Gitea's list of pull requests takes no search words; its issues do.
    const searched = pulls && host === "gitea" && words !== "";
    // GitLab's "closed" leaves the merged ones out, which elsewhere are closed.
    const anyState = pulls && host === "gitlab" && input.state === "closed";
    let raw: shapes.RawIssue[];
    if (host === "github" && words) {
        const state = input.state === "all" ? "" : ` is:${input.state}`;
        const q = encodeURIComponent(`repo:${name} is:${pulls ? "pr" : "issue"}${state} ${words}`);
        const found = await repo.ask(
            `/search/issues?per_page=${shapes.PAGE_SIZE}&${page}&q=${q}`,
            z.object({ items: rows })
        );
        raw = found.items;
    } else {
        const state = anyState
            ? "all"
            : host === "gitlab" && input.state === "open"
              ? "opened"
              : input.state;
        const asked = host === "gitlab" ? "search" : "q";
        const size = host === "gitea" ? "limit" : "per_page";
        const extra = [
            host === "gitlab" && state === "all" ? "" : `state=${state}`,
            host === "gitea" && (!pulls || searched) ? `type=${searched ? "pulls" : "issues"}` : "",
            host === "github" ? "sort=updated" : "",
            words ? `${asked}=${encodeURIComponent(words)}` : "",
            `${size}=${shapes.PAGE_SIZE}`,
            page
        ];
        const list = searched ? "issues" : segment;
        raw = await repo.ask(`${repo.root}/${list}?${extra.filter(Boolean).join("&")}`, rows);
    }
    return {
        source: repo.source,
        // GitHub lists pull requests among its issues.
        items: raw
            .filter((each) => pulls || !each.pull_request)
            .filter((each) => !anyState || each.state !== "opened")
            .map(shapes.issueFrom),
        more: raw.length === shapes.PAGE_SIZE
    };
}

export async function readIssueDetail(
    userId: string,
    url: string,
    number: number,
    kind: shapes.IssueKind = "issue"
): Promise<{ source: shapes.IssueSource; issue: shapes.IssueDetail } | null> {
    if (url.startsWith(trackers.TRACKER_SCHEME))
        return trackers.readTrackerIssue(userId, url, number);
    const repo = await repoFor(userId, url);
    if (!repo) return null;
    const gitlab = repo.source.host === "gitlab";
    const comments = gitlab
        ? `/notes?sort=asc&per_page=${COMMENTS_MOST}`
        : `/comments?per_page=${COMMENTS_MOST}`;
    const pulls = kind === "pull";
    const segment = !pulls ? "issues" : gitlab ? "merge_requests" : "pulls";
    // GitHub and Gitea keep a pull request's conversation with the issues.
    const talk = gitlab ? segment : "issues";
    const [raw, thread] = await Promise.all([
        repo.ask(
            `${repo.root}/${segment}/${number}`,
            pulls ? shapes.rawPullSchema : shapes.rawIssueSchema
        ),
        repo.ask(`${repo.root}/${talk}/${number}${comments}`, z.array(shapes.rawCommentSchema))
    ]);
    return {
        source: repo.source,
        issue: {
            ...shapes.issueFrom(raw),
            body: (raw.body ?? raw.description ?? "").slice(0, shapes.BODY_MAX),
            thread: shapes.commentsFrom(thread),
            ...(pulls ? { pull: shapes.pullFrom(raw as z.infer<typeof shapes.rawPullSchema>) } : {})
        }
    };
}

/** One change, as the person. Answers the issue's number, or null where the
 *  repository is not theirs to change or the host cannot do it. */
export async function changeIssue(
    userId: string,
    change: shapes.IssueChange
): Promise<{ number: number } | null> {
    // A comment on a line is the pull request module's.
    if (change.op === "line") return null;
    if (change.source.startsWith(trackers.TRACKER_SCHEME))
        return trackers.changeTrackerIssue(userId, change);
    // States by name are a tracker's.
    if (change.op === "status") return null;
    const repo = await repoFor(userId, change.source);
    if (!repo) return null;
    const { host } = repo.source;
    const gitlab = host === "gitlab";
    const any = z.unknown();
    if (change.op === "create") {
        const made = await repo.ask(
            `${repo.root}/issues`,
            z.object({ number: z.number().optional(), iid: z.number().optional() }),
            gitlab
                ? { title: change.title, description: change.body }
                : { title: change.title, body: change.body },
            "POST"
        );
        return { number: made.number ?? made.iid ?? 0 };
    }
    const pulls = change.op === "merge" || ("kind" in change && change.kind === "pull");
    const segment = !pulls ? "issues" : gitlab ? "merge_requests" : "pulls";
    const at = `${repo.root}/${segment}/${change.number}`;
    const talk = gitlab ? at : `${repo.root}/issues/${change.number}`;
    if (change.op === "merge") {
        // Each host refuses when the branch has moved past the commit named.
        if (gitlab) await repo.ask(`${at}/merge`, any, { sha: change.sha }, "PUT");
        else if (host === "gitea")
            await repo.ask(
                `${at}/merge`,
                any,
                { Do: "merge", head_commit_id: change.sha },
                "POST"
            );
        else await repo.ask(`${at}/merge`, any, { sha: change.sha }, "PUT");
    } else if (change.op === "assignees") {
        // A pull request's people are kept with the issues on GitHub and Gitea.
        if (!gitlab) await repo.ask(talk, any, { assignees: change.assignees }, "PATCH");
        else {
            // GitLab names people by number.
            const ids = await Promise.all(
                change.assignees.map(async (name) => {
                    const found = await repo.ask(
                        `/users?username=${encodeURIComponent(name)}`,
                        z.array(z.object({ id: z.number() }))
                    );
                    if (!found[0]) throw new IssueError(404);
                    return found[0].id;
                })
            );
            // Zero is how GitLab is told to leave nobody.
            await repo.ask(at, any, { assignee_ids: ids.length ? ids : [0] }, "PUT");
        }
    } else if (change.op === "comment")
        await repo.ask(
            `${talk}/${gitlab ? "notes" : "comments"}`,
            any,
            { body: change.body },
            "POST"
        );
    else if (change.op === "state")
        await repo.ask(
            at,
            any,
            gitlab
                ? { state_event: change.open ? "reopen" : "close" }
                : { state: change.open ? "open" : "closed" },
            gitlab ? "PUT" : "PATCH"
        );
    // Gitea names labels by id, which nothing here reads.
    else if (host === "gitea") return null;
    else
        await repo.ask(
            talk,
            any,
            { labels: gitlab ? change.labels.join(",") : change.labels },
            gitlab ? "PUT" : "PATCH"
        );
    return { number: change.number };
}
