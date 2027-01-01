/**
 * The "/" and "@" menus' groups, each read for one person and bounded. What a
 * group lists is only a suggestion: every pick is authorized again when the
 * message is sent (`resolve.ts`).
 *
 * Server-only.
 */

import { scopeOrgIdFor } from "@/lib/workspace-scope";
import { prisma } from "@polaris/db";
import { ranked } from "@/lib/polar/menu/rank";
import * as sessions from "@/lib/agents/session-service";
import { codeCommandsFor } from "@/lib/polar/code-commands";
import { agentCommandList } from "@/lib/agents/acp/agent-commands";
import { polarScope, polarShelfOrg } from "@/lib/polar/shelf";
import { polarLockdownOn } from "@polaris/auth";
import { findPeople } from "@/lib/people-search";
import { polarAccessFor } from "@/lib/polar/access";
import { listAgents } from "@/lib/polar/agents/store";
import { searchFiles } from "@/lib/search/file-search";
import { enabledSkills } from "@/lib/polar/skills/store";
import { repoFilePaths } from "@/lib/polar/code-host-tools";
import type { MentionRef } from "@/lib/polar/menu/mentions";
import { ownConnectors } from "@/lib/polar/connectors/store";
import { effectiveToolPolicy } from "@/lib/polar/connectors/policy";
import { sessionFilesAction } from "@/components/agents/sessions/actions";
import { sessionCan, userHasManage, type SessionUser } from "@/lib/session";
import { effectiveUpstreamSkills } from "@/lib/polar/skills/override-store";
import { connectorContext, ConnectorError } from "@/lib/polar/connectors/session";
import { MENU_PAGE, type MenuAnswer, type MenuGroupId, type MenuRow } from "@/lib/polar/menu/rows";

export interface MenuQuery {
    group: MenuGroupId;
    q: string;
    offset: number;
    /** The Code session whose checkout "files" lists. */
    sessionId: string | null;
    /** The repository a new Code task is about. */
    repository: string | null;
    branch: string;
    /** The connector a "tools" group opens. */
    server: string | null;
}

/** Recent rows ranked in memory, so a typo still finds one. */
const POOL = 200;

/** Drive files a model reads as text; anything else is attached. */
const ATTACHED = /\.(png|jpe?g|gif|webp|pdf|heic|avif|docx?|xlsx?|pptx?|zip|mp[34]|mov)$/i;

function page(rows: MenuRow[], offset: number, extra: Partial<MenuAnswer> = {}): MenuAnswer {
    return {
        rows: rows.slice(offset, offset + MENU_PAGE),
        more: rows.length > offset + MENU_PAGE,
        ...extra
    };
}

const EMPTY: MenuAnswer = { rows: [], more: false };

/** Whether this person's connectors may be reached at all right now. */
export async function connectorsAllowed(user: SessionUser): Promise<boolean> {
    if (user.viewingAs) return false;
    const [access, locked] = await Promise.all([polarAccessFor(user.id), polarLockdownOn(user.id)]);
    return access.connectors && !locked;
}

/** A repository's files and the folders that hold them, as rows. */
export function fileRows(
    paths: readonly string[],
    query: string,
    ref: (path: string, dir: boolean) => MentionRef
): MenuRow[] {
    const folders = new Set<string>();
    for (const path of paths) {
        for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
            folders.add(path.slice(0, at));
        }
    }
    const all = [
        ...[...folders].sort().map((path) => ({ path, dir: true })),
        ...paths.map((path) => ({ path, dir: false }))
    ];
    const name = (path: string) => path.slice(path.lastIndexOf("/") + 1);
    const slashed = query.includes("/");
    // Shallow first before anything is typed; then by the name, or the whole
    // path once the query has a slash in it.
    const ordered = query
        ? ranked(all, (entry) => (slashed ? entry.path : name(entry.path)), query)
        : [...all].sort((a, b) => a.path.split("/").length - b.path.split("/").length);
    return ordered.slice(0, POOL).map(({ path, dir }) => ({
        key: `file:${path}${dir ? "/" : ""}`,
        label: `${name(path)}${dir ? "/" : ""}`,
        detail: path,
        icon: dir ? "folder" : "file",
        ref: ref(path, dir)
    }));
}

/** A session's file list, reused while the person is typing. */
const listed = new Map<string, { at: number; paths: Promise<string[] | null> }>();
const LISTED_TTL_MS = 20_000;

function cachedPaths(key: string, read: () => Promise<string[] | null>): Promise<string[] | null> {
    const held = listed.get(key);
    if (held && Date.now() - held.at < LISTED_TTL_MS) return held.paths;
    const paths = read().catch(() => null);
    listed.delete(key);
    listed.set(key, { at: Date.now(), paths });
    const oldest = listed.keys().next().value;
    if (listed.size > 100 && oldest !== undefined) listed.delete(oldest);
    void paths.then((value) => {
        if (value === null) listed.delete(key);
    });
    return paths;
}

async function files(user: SessionUser, query: MenuQuery): Promise<MenuAnswer> {
    const { q, offset, sessionId, repository, branch } = query;
    if (sessionId || repository !== null) {
        if (!(await userHasManage(user, "agents.read"))) return EMPTY;
        if (!sessionId && !repository) return EMPTY;
        const paths = await cachedPaths(
            `${user.id}:${sessionId ?? `${repository}@${branch}`}`,
            async () => {
                if (!sessionId) {
                    return (await repoFilePaths(user.id, repository!, branch))?.paths ?? null;
                }
                const { answer } = await sessionFilesAction(sessionId);
                return answer?.kind === "files" ? answer.paths : null;
            }
        );
        if (!paths) return { ...EMPTY, problem: { code: "unavailable" } };
        return page(
            fileRows(paths, q, (path, dir) =>
                sessionId
                    ? { kind: "session-file", sessionId, path, dir }
                    : { kind: "repo-file", repository: repository!, branch, path, dir }
            ),
            offset
        );
    }
    // Drive keeps no index of names, so it is walked only for a real word.
    if (q.length < 2 || !(await sessionCan(user, "drive.read"))) return EMPTY;
    const found = await searchFiles(user, q);
    return page(
        found.hits.map((hit) => {
            const dir = hit.kind === "dir";
            const row: MenuRow = {
                key: `drive:${hit.connectionId}:${hit.path}`,
                label: hit.name,
                detail: `${hit.connectionName}/${hit.path}`,
                icon: dir ? "folder" : "file"
            };
            if (!dir && ATTACHED.test(hit.name)) {
                return { ...row, attach: { connectionId: hit.connectionId, path: hit.path } };
            }
            return {
                ...row,
                ref: { kind: "drive", connectionId: hit.connectionId, path: hit.path, dir }
            };
        }),
        offset
    );
}

async function chats(user: SessionUser, q: string, offset: number): Promise<MenuAnswer> {
    const select = { id: true, title: true, updatedAt: true } as const;
    const code = await userHasManage(user, "agents.read");
    const mine = [{ repo: { ownerId: user.id } }, { repoId: null, startedById: user.id }];
    const [threads, sessions] = await Promise.all([
        prisma.polarThread.findMany({
            where: { userId: user.id, temporary: false },
            select,
            orderBy: { updatedAt: "desc" },
            take: POOL
        }),
        code
            ? prisma.agentSession.findMany({
                  where: { OR: mine },
                  select: { id: true, title: true, createdAt: true },
                  orderBy: { createdAt: "desc" },
                  take: POOL
              })
            : []
    ]);
    const all = [
        ...threads.map((row) => ({ ...row, at: row.updatedAt, kind: "thread" as const })),
        ...sessions.map((row) => ({ ...row, at: row.createdAt, kind: "session" as const }))
    ].sort((a, b) => b.at.getTime() - a.at.getTime());
    return page(
        ranked(all, (row) => row.title, q).map((row) => ({
            key: `${row.kind}:${row.id}`,
            label: row.title || "-",
            icon: row.kind === "thread" ? "chat" : "code",
            ref: { kind: row.kind, id: row.id }
        })),
        offset
    );
}

async function connectorGroup(user: SessionUser, query: MenuQuery): Promise<MenuAnswer> {
    if (!(await connectorsAllowed(user))) return EMPTY;
    const { group, q, offset } = query;
    const connectors = await ownConnectors(user.id);
    if (group === "servers") {
        return page(
            ranked(connectors, ({ row }) => row.name, q).map(({ row }) => ({
                key: `server:${row.id}`,
                label: row.name,
                detail: String(
                    row.tools.filter((tool) => effectiveToolPolicy(tool, row.policies) !== "block")
                        .length
                ),
                icon: "server",
                server: { id: row.id, enabled: row.enabled, status: row.status }
            })),
            offset
        );
    }
    if (group === "tools") {
        const found = connectors.find(({ row }) => row.id === query.server && row.enabled);
        if (!found) return EMPTY;
        const { row } = found;
        const usable = row.tools.filter(
            (tool) => effectiveToolPolicy(tool, row.policies) !== "block"
        );
        const rows = ranked(usable, (tool) => tool.title ?? tool.name, q).map((tool): MenuRow => ({
            key: `tool:${row.id}:${tool.name}`,
            label: tool.title ?? tool.name,
            detail: tool.description,
            icon: "tool",
            ref: { kind: "tool", connectorId: row.id, name: tool.name }
        }));
        // Every tool of one server: a person opening it wants the whole list.
        return { rows: rows.slice(0, 100), more: false };
    }
    let problem: MenuAnswer["problem"];
    const listedRows = await Promise.all(
        connectors
            .filter(({ row }) => row.enabled)
            .map(async ({ row }): Promise<MenuRow[]> => {
                try {
                    const context = await connectorContext(user.id, row.id);
                    if (group === "prompts") {
                        return context.prompts.map((prompt) => ({
                            key: `prompt:${row.id}:${prompt.name}`,
                            label: `${row.name}:${prompt.name}`,
                            detail: prompt.description || prompt.title,
                            icon: "prompt",
                            ref: {
                                kind: "prompt",
                                connectorId: row.id,
                                name: prompt.name,
                                args: {}
                            },
                            ...(prompt.args.length > 0 ? { args: prompt.args } : {})
                        }));
                    }
                    return context.resources.map((resource) => ({
                        key: `resource:${row.id}:${resource.uri}`,
                        label: resource.name,
                        detail: `${row.name} - ${resource.uri}`,
                        icon: "resource",
                        ref: { kind: "resource", connectorId: row.id, uri: resource.uri },
                        ...(resource.variables.length > 0
                            ? {
                                  args: resource.variables.map((name) => ({
                                      name,
                                      description: "",
                                      required: true
                                  }))
                              }
                            : {})
                    }));
                } catch (error) {
                    const code = error instanceof ConnectorError ? error.code : "failed";
                    problem = {
                        code: code === "sign_in" || code === "unreachable" ? code : "failed",
                        name: row.name
                    };
                    return [];
                }
            })
    );
    return page(
        ranked(listedRows.flat(), (row) => row.label, q),
        offset,
        problem ? { problem } : {}
    );
}

/** The "/" names a session's checkout defines, as Claude Code reads them:
 *  `.claude/commands/<name>.md` (a folder is a namespace) and each skill. */
export function checkoutCommands(paths: readonly string[]): { name: string; path: string }[] {
    return paths.flatMap((path) => {
        const command = /^\.claude\/commands\/(.+)\.md$/.exec(path);
        if (command) return [{ name: command[1]!.replaceAll("/", ":"), path }];
        const skill = /^\.claude\/skills\/([^/]+)\/SKILL\.md$/.exec(path);
        return skill ? [{ name: skill[1]!, path }] : [];
    });
}

async function agentCommands(user: SessionUser, query: MenuQuery): Promise<MenuAnswer> {
    const { sessionId, q } = query;
    if (!sessionId || !(await userHasManage(user, "agents.read"))) return EMPTY;
    // Their own sessions only, the ones the file list below answers for too.
    const session = await sessions.getSession(sessionId, user.id);
    if (!session) return EMPTY;
    const stored = await prisma.agentSession.findUnique({
        where: { id: session.id },
        select: { agentCommands: true }
    });
    // Code's own rows already list these names.
    const taken = new Set<string>(codeCommandsFor("thread", session.cli));
    const found = new Map<string, { name: string; detail: string }>();
    for (const command of agentCommandList(stored?.agentCommands))
        if (!taken.has(command.name))
            found.set(command.name, { name: command.name, detail: command.description });
    // Only Claude Code and Polaris's own agent read commands from the checkout.
    if (session.cli === "claude" || session.cli === "polaris-native") {
        const paths = await cachedPaths(`${user.id}:${sessionId}`, async () => {
            const { answer } = await sessionFilesAction(sessionId);
            return answer?.kind === "files" ? answer.paths : null;
        });
        for (const command of checkoutCommands(paths ?? []))
            if (!found.has(command.name))
                found.set(command.name, { name: command.name, detail: command.path });
    }
    const rows = ranked([...found.values()], (command) => command.name, q).map(
        (command): MenuRow => ({
            key: `agent-command:${command.name}`,
            label: `/${command.name}`,
            detail: command.detail,
            icon: "skill",
            insert: `/${command.name} `
        })
    );
    return { rows: rows.slice(0, 100), more: false };
}

export async function menuRows(user: SessionUser, query: MenuQuery): Promise<MenuAnswer> {
    const { group, q, offset } = query;
    switch (group) {
        case "agentCommands":
            return agentCommands(user, query);
        case "files":
            return files(user, query);
        case "chats":
            return chats(user, q, offset);
        case "servers":
        case "tools":
        case "prompts":
        case "resources":
            return connectorGroup(user, query);
        case "skills": {
            const [own, builtins] = await Promise.all([
                enabledSkills(user.id, await polarShelfOrg(user)),
                effectiveUpstreamSkills(user.id, []).then((found) => found.builtins)
            ]);
            const all = [
                ...own,
                ...builtins.filter((skill) => !own.some((mine) => mine.name === skill.name))
            ];
            const rows = ranked(all, (skill) => skill.name, q).map((skill): MenuRow => ({
                key: `skill:${skill.name}`,
                label: `/${skill.name}`,
                detail: skill.description,
                icon: "skill",
                insert: `/${skill.name} `
            }));
            return { rows: rows.slice(0, 100), more: false };
        }
        case "projects": {
            const scope = polarScope(await polarShelfOrg(user));
            if (!scope) return EMPTY;
            const all = await prisma.polarProject.findMany({
                where: { ownerId: user.id, ...scope },
                select: { id: true, name: true },
                orderBy: { updatedAt: "desc" },
                take: POOL
            });
            return page(
                ranked(all, (project) => project.name, q).map((project) => ({
                    key: `project:${project.id}`,
                    label: project.name,
                    icon: "project",
                    ref: { kind: "project", id: project.id }
                })),
                offset
            );
        }
        case "agents": {
            const all = await listAgents(user.id, await polarShelfOrg(user));
            return page(
                ranked(all, (agent) => agent.name, q).map((agent) => ({
                    key: `agent:${agent.id}`,
                    label: agent.name,
                    detail: agent.description,
                    icon: "agent",
                    ref: { kind: "agent", id: agent.id }
                })),
                offset
            );
        }
        case "knowledge": {
            const { listKnowledge } = await import("@/lib/polar/knowledge/service");
            const all = await listKnowledge(user.id, await scopeOrgIdFor(user.id));
            return page(
                ranked(all, (base) => base.name, q).map((base) => ({
                    key: `knowledge:${base.id}`,
                    label: base.name,
                    detail: base.description,
                    icon: "knowledge",
                    ref: { kind: "knowledge", id: base.id }
                })),
                offset
            );
        }
        case "computer": {
            const { computerRows } = await import("@/lib/polar/computer-menu");
            return page(ranked(await computerRows(user.id), (row) => row.label, q), offset);
        }
        case "people": {
            if (q.length < 2 || !(await sessionCan(user, "chat.use"))) return EMPTY;
            const found = await findPeople({ id: user.id }, q, { reachableOnly: true });
            return page(
                found.people.map((person) => ({
                    key: `person:${person.id}`,
                    label: person.name,
                    detail: person.username ? `@${person.username}` : undefined,
                    icon: "person",
                    ref: { kind: "person", id: person.id }
                })),
                offset
            );
        }
    }
}
