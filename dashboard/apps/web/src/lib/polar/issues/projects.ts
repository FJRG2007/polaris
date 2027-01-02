/**
 * GitHub Projects as a board: the projects of the person's own sign-in, one
 * board's cards by its Status field, and a card moved to another column. Every
 * call is made with their token, so GitHub decides what they see and change.
 * Server-only.
 *
 * GraphQL: docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects
 */

import { z } from "zod";
import { githubCredentialsForUser } from "@/lib/github-access";

const API = "https://api.github.com/graphql";
const TIMEOUT_MS = 20_000;
/** Pages of a hundred cards read before a board says it shows a part. */
const PAGES = 5;

export interface ProjectRef {
    readonly id: string;
    readonly title: string;
    readonly owner: string;
    /** The connected account it is read and changed as. */
    readonly login: string;
    readonly url: string;
}

export interface BoardCard {
    readonly id: string;
    readonly title: string;
    /** "owner/repo#12", or empty for a draft. */
    readonly ref: string;
    readonly url: string;
    /** The column, or empty for none. */
    readonly column: string;
    /** The option picked of each single-select field, by the field's id. */
    readonly values?: Readonly<Record<string, string>>;
}

export interface BoardField {
    readonly id: string;
    readonly name: string;
    readonly options: readonly { id: string; name: string }[];
}

export interface Board {
    readonly title: string;
    readonly login: string;
    /** The Status field; null means the board has no columns to move between. */
    readonly field: string | null;
    readonly columns: readonly { id: string; name: string }[];
    /** Every single-select field, Status among them. */
    readonly fields: readonly BoardField[];
    readonly cards: readonly BoardCard[];
    readonly partial: boolean;
}

export class ProjectError extends Error {
    public constructor(public readonly code: "denied" | "missing" | "unreachable") {
        super(`GitHub Projects: ${code}.`);
    }
}

const id = z.string().regex(/^[A-Za-z0-9_=-]{1,100}$/);

export const projectQuerySchema = z.object({
    project: id.optional(),
    login: z.string().max(100).optional()
});

export const projectMoveSchema = z
    .object({
        project: id,
        login: z.string().min(1).max(100),
        item: id,
        field: id,
        column: id
    })
    .strict();
export type ProjectMove = z.infer<typeof projectMoveSchema>;

async function ask(token: string, query: string, variables: object): Promise<unknown> {
    const res = await fetch(API, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS)
    }).catch(() => null);
    if (!res) throw new ProjectError("unreachable");
    if (res.status === 401 || res.status === 403) throw new ProjectError("denied");
    if (!res.ok) throw new ProjectError("unreachable");
    const body = (await res.json()) as { data?: unknown; errors?: { type?: string }[] };
    // An organization that refuses leaves the rest of the answer readable.
    if (!body.data || (body.errors?.length && Object.values(body.data).every((v) => !v))) {
        const type = body.errors?.[0]?.type;
        throw new ProjectError(
            type === "NOT_FOUND"
                ? "missing"
                : type === "FORBIDDEN" || type === "INSUFFICIENT_SCOPES"
                  ? "denied"
                  : "unreachable"
        );
    }
    return body.data;
}

const projectNode = z
    .object({
        id: z.string(),
        title: z.string(),
        closed: z.boolean(),
        url: z.string(),
        owner: z.object({ login: z.string().optional() }).nullish()
    })
    .nullable()
    .catch(null);
const projectList = z
    .object({ nodes: z.array(projectNode).nullish() })
    .nullable()
    .catch(null);

const PROJECT = "id title closed url owner { ... on User { login } ... on Organization { login } }";

/** The open projects each connected account reaches. */
export async function listProjects(userId: string): Promise<ProjectRef[] | null> {
    const accounts = await githubCredentialsForUser(userId);
    if (!accounts.length) return null;
    const found = new Map<string, ProjectRef>();
    let refused: ProjectError | null = null;
    for (const account of accounts) {
        try {
            const data = z
                .object({
                    viewer: z.object({
                        projectsV2: projectList,
                        organizations: z
                            .object({
                                nodes: z.array(
                                    z.object({ projectsV2: projectList }).nullable().catch(null)
                                )
                            })
                            .nullable()
                            .catch(null)
                    })
                })
                .parse(
                    await ask(
                        account.token,
                        `query { viewer { projectsV2(first: 50) { nodes { ${PROJECT} } } organizations(first: 20) { nodes { projectsV2(first: 20) { nodes { ${PROJECT} } } } } } }`,
                        {}
                    )
                );
            const lists = [
                data.viewer.projectsV2,
                ...(data.viewer.organizations?.nodes ?? []).map((org) => org?.projectsV2)
            ];
            for (const node of lists.flatMap((list) => list?.nodes ?? [])) {
                if (!node || node.closed || found.has(node.id)) continue;
                found.set(node.id, {
                    id: node.id,
                    title: node.title,
                    owner: node.owner?.login ?? account.login,
                    login: account.login,
                    url: node.url.startsWith("https://") ? node.url : ""
                });
            }
        } catch (error) {
            if (!(error instanceof ProjectError)) throw error;
            refused = error;
        }
    }
    if (!found.size && refused) throw refused;
    return [...found.values()];
}

async function tokenOf(userId: string, login: string): Promise<string | null> {
    const accounts = await githubCredentialsForUser(userId);
    return accounts.find((each) => each.login === login)?.token ?? null;
}

const cardNode = z.object({
    id: z.string(),
    content: z
        .object({
            title: z.string().optional(),
            number: z.number().optional(),
            url: z.string().optional(),
            repository: z.object({ nameWithOwner: z.string() }).optional()
        })
        .nullish(),
    fieldValueByName: z.object({ optionId: z.string().optional() }).nullish(),
    fieldValues: z
        .object({
            nodes: z.array(
                z
                    .object({
                        optionId: z.string().optional(),
                        field: z.object({ id: z.string().optional() }).nullish()
                    })
                    .nullable()
            )
        })
        .nullish()
});

const boardPage = z.object({
    node: z
        .object({
            title: z.string(),
            field: z
                .object({
                    id: z.string().optional(),
                    options: z.array(z.object({ id: z.string(), name: z.string() })).optional()
                })
                .nullish(),
            fields: z
                .object({
                    nodes: z.array(
                        z
                            .object({
                                id: z.string().optional(),
                                name: z.string().optional(),
                                options: z
                                    .array(z.object({ id: z.string(), name: z.string() }))
                                    .optional()
                            })
                            .nullable()
                    )
                })
                .nullish(),
            items: z.object({
                nodes: z.array(cardNode.nullable()),
                pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() })
            })
        })
        .nullable()
});

const CONTENT = "title number url repository { nameWithOwner }";

export function cardFrom(raw: z.infer<typeof cardNode>): BoardCard | null {
    const content = raw.content;
    // A card whose issue this account may not read answers empty.
    if (!content?.title) return null;
    const values = Object.fromEntries(
        (raw.fieldValues?.nodes ?? []).flatMap((each) =>
            each?.optionId && each.field?.id ? [[each.field.id, each.optionId]] : []
        )
    );
    return {
        ...(Object.keys(values).length ? { values } : {}),
        id: raw.id,
        title: content.title,
        ref:
            content.repository && content.number
                ? `${content.repository.nameWithOwner}#${content.number}`
                : "",
        url: content.url?.startsWith("https://") ? content.url : "",
        column: raw.fieldValueByName?.optionId ?? ""
    };
}

export async function readBoard(
    userId: string,
    project: string,
    login: string
): Promise<Board | null> {
    const token = await tokenOf(userId, login);
    if (!token) return null;
    const cards: BoardCard[] = [];
    let after: string | null = null;
    for (let page = 1; ; page += 1) {
        const data: z.infer<typeof boardPage> = boardPage.parse(
            await ask(
                token,
                `query($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { title field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } } fields(first: 30) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } } items(first: 100, after: $after) { nodes { id fieldValues(first: 20) { nodes { ... on ProjectV2ItemFieldSingleSelectValue { optionId field { ... on ProjectV2SingleSelectField { id } } } } } content { ... on Issue { ${CONTENT} } ... on PullRequest { ${CONTENT} } ... on DraftIssue { title } } fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { optionId } } } pageInfo { hasNextPage endCursor } } } } }`,
                { id: project, after }
            )
        );
        if (!data.node) throw new ProjectError("missing");
        for (const node of data.node.items.nodes) {
            const card = node && cardFrom(node);
            if (card) cards.push(card);
        }
        const more = data.node.items.pageInfo.hasNextPage;
        if (!more || page >= PAGES) {
            const field = data.node.field;
            return {
                title: data.node.title,
                login,
                field: field?.id ?? null,
                columns: field?.options ?? [],
                fields: (data.node.fields?.nodes ?? []).flatMap((each) =>
                    each?.id && each.name && each.options
                        ? [{ id: each.id, name: each.name, options: each.options }]
                        : []
                ),
                cards,
                partial: more
            };
        }
        after = data.node.items.pageInfo.endCursor;
    }
}

export async function moveCard(userId: string, move: ProjectMove): Promise<boolean> {
    const token = await tokenOf(userId, move.login);
    if (!token) return false;
    await ask(
        token,
        "mutation($project: ID!, $item: ID!, $field: ID!, $column: String!) { updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $column } }) { projectV2Item { id } } }",
        { project: move.project, item: move.item, field: move.field, column: move.column }
    );
    return true;
}
