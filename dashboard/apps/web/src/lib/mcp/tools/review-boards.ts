/**
 * Review boards, as tools an agent writes them with. They go through the same
 * store the Reviews screen reads (`lib/review-boards`), as the person the
 * caller acts for: a board is theirs, and so is the only repository it may
 * read.
 */

import { z } from "zod";
import { decisionSchema } from "@/lib/review-boards/decisions";
import { guideFor, GUIDE_TOPICS } from "@/lib/review-boards/guide";
import { lensSchema, MAX_LENSES } from "@/lib/review-boards/lenses";
import { McpRefusal, type McpCaller, type McpTool } from "../protocol";
import { editSchema, outlineOf, searchBlocks, walk, BoardInputError } from "@/lib/review-boards/document";

/** Loaded when a tool runs, not when the catalog is listed. */
async function services() {
    const [store, sources, access] = await Promise.all([
        import("@/lib/review-boards/store"),
        import("@/lib/review-boards/sources"),
        import("@/lib/polar/access")
    ]);
    return { store, sources, access };
}

async function attempt<T>(caller: McpCaller, run: (s: Awaited<ReturnType<typeof services>>) => Promise<T>) {
    const loaded = await services();
    if (!(await loaded.access.polarAccessFor(caller.userId)).use)
        throw new McpRefusal("This account may not use Polar.");
    try {
        return await run(loaded);
    } catch (caught) {
        if (caught instanceof BoardInputError) throw new McpRefusal(caught.message);
        throw caught;
    }
}

const WRITE = ["agents.manage", "agents.report", "agents.coordinate"] as const;
const byAgent = true;
const boardId = z.string().uuid().describe("The board's id, as review_board_create or review_boards_list returned it.");
const address = (id: string) => `/polar/reviews/${id}`;
const repository = z.string().regex(/^[\w.-]+\/[\w.-]+$/, "owner/name");
const gitRef = z.string().trim().min(1).max(250).regex(/^(?!-)[^\s~^:?*[\\]+$/);

function tool<Input>(definition: Omit<McpTool<Input>, "category">): McpTool<never> {
    return { ...definition, category: "development" } as unknown as McpTool<never>;
}

// Flat shapes: what the catalog can describe to a model. The strict parse of
// each variant happens where the call runs.
const sourceSchema = z.object({
    kind: z.enum(["pullRequest", "branch", "session"]),
    repository: repository.optional().describe("For pullRequest and branch."),
    number: z.number().int().positive().optional().describe("The pull request's number."),
    head: gitRef.optional().describe("The branch to review."),
    base: gitRef.optional().describe("What it is compared with; main when left out."),
    sessionId: z.string().uuid().optional().describe("For session; this session when left out.")
});

async function snapshotOf(
    s: Awaited<ReturnType<typeof services>>,
    caller: McpCaller,
    source: z.infer<typeof sourceSchema>
) {
    if (source.kind === "pullRequest") {
        if (!source.repository || !source.number)
            throw new BoardInputError("A pullRequest source needs repository and number.");
        return s.sources.pullSnapshot(caller.userId, source.repository, source.number);
    }
    if (source.kind === "branch") {
        if (!source.repository || !source.head)
            throw new BoardInputError("A branch source needs repository and head.");
        return s.sources.branchSnapshot(caller.userId, source.repository, source.head, source.base ?? "main");
    }
    const id = source.sessionId ?? caller.sessionId;
    if (!id) throw new BoardInputError("Name the session to read.");
    return s.sources.sessionSnapshot(caller.userId, id);
}

function invalid(what: string, error: z.ZodError): never {
    const issue = error.issues[0];
    throw new BoardInputError(`${what}.${issue?.path.join(".")}: ${issue?.message}`);
}

function parsedEdits(edits: unknown) {
    const parsed = z.array(editSchema).safeParse(edits);
    return parsed.success ? parsed.data : invalid("edits", parsed.error);
}

function parsedLenses(lenses: readonly object[]) {
    const parsed = z.array(lensSchema).safeParse(lenses.map((lens, index) => ({ ...lens, id: `lens-${index + 1}` })));
    return parsed.success ? parsed.data : invalid("lenses", parsed.error);
}

const instructionsInput = z.object({ topic: z.enum(GUIDE_TOPICS).optional() });
const listInput = z.object({ cursor: z.string().uuid().optional() });
const createInput = z.object({
    title: z.string().trim().min(1).max(200),
    kind: z.enum(["review", "plan"]).default("review"),
    parent: z.string().uuid().optional().describe("The stack's overview board, for a child board."),
    source: sourceSchema.optional().describe("The change to read into the board.")
});
const getInput = z.object({
    id: boardId,
    query: z.string().max(200).optional().describe("Only blocks matching these words, best first."),
    files: z.array(z.string().max(1024)).max(10).optional().describe("Also return these files' head text.")
});
const editInput = z.object({
    id: boardId,
    title: z.string().trim().min(1).max(200).optional(),
    edits: z
        .array(
            z.object({
                op: z.enum(["insert", "replace", "remove", "move", "draw"]),
                id: z.string().max(64).optional().describe("The block acted on (replace, remove, move, draw)."),
                block: z.unknown().optional().describe("The block, for insert and replace."),
                into: z.string().max(64).optional().describe("A section or callout to put it in."),
                after: z.string().max(64).optional().describe("The block it follows."),
                step: z.unknown().optional(),
                node: z.unknown().optional(),
                edge: z.unknown().optional()
            })
        )
        .max(100)
        .default([])
});
const filesInput = z.object({ id: boardId, files: z.array(z.unknown()).min(1).max(300) });
const refreshInput = z.object({ id: boardId, source: sourceSchema });
const lensesInput = z.object({
    id: boardId,
    lenses: z
        .array(
            z.object({
                title: z.string().trim().min(1).max(200),
                targets: z
                    .array(
                        z.object({
                            kind: z.enum(["files", "ranges"]),
                            patterns: z.array(z.string()).optional().describe("Paths or globs, for files."),
                            sources: z.array(z.string()).optional().describe("Source anchors, for ranges.")
                        })
                    )
                    .min(1)
                    .max(100)
            })
        )
        .max(MAX_LENSES)
        .describe("Every lens of the board; replaces the old ones.")
});
const decisionsInput = z.object({ id: boardId, decisions: z.array(decisionSchema).min(1).max(50) });
const stackInput = z.object({ repository, number: z.number().int().positive() });

export const REVIEW_BOARD_TOOLS: readonly McpTool<never>[] = [
    tool<z.infer<typeof instructionsInput>>({
        name: "review_instructions",
        // i18n-ignore shown by the calling client, which has no locale to ask for
        title: "How to draw a review board",
        // i18n-ignore read by the calling model
        description: "Read before creating or editing a review board: when to draw one, and every block's fields.",
        input: instructionsInput,
        scope: "agents.read",
        readOnly: true,
        async run(input) {
            return { text: guideFor(input.topic) };
        }
    }),
    tool<z.infer<typeof listInput>>({
        name: "review_boards_list",
        // i18n-ignore shown by the calling client
        title: "List review boards",
        // i18n-ignore read by the calling model
        description: "The review boards this person owns or was shown, newest first.",
        input: listInput,
        scope: "agents.read",
        readOnly: true,
        async run(input, caller) {
            return attempt(caller, async ({ store }) => {
                const page = await store.listBoards(caller.userId, input.cursor);
                return {
                    text:
                        page.boards
                            .map((b) => `${b.id}  ${b.title}${b.repository ? ` (${b.repository})` : ""}`)
                            .join("\n") || "No review boards yet.",
                    structured: page
                };
            });
        }
    }),
    tool<z.infer<typeof createInput>>({
        name: "review_board_create",
        // i18n-ignore shown by the calling client
        title: "Create a review board",
        // i18n-ignore read by the calling model
        description:
            "Create a board explaining a change (pull request, branch, a session's checkout) or a plan. It is shown live in Polar > Reviews. Read review_instructions first.",
        input: createInput,
        scope: WRITE,
        readOnly: false,
        async run(input, caller) {
            return attempt(caller, async (s) => {
                const source = input.source ?? (caller.sessionId ? { kind: "session" as const } : undefined);
                // Read first: a source that cannot be read leaves no empty board.
                const snapshot =
                    source && (input.kind === "review" || input.source) ? await snapshotOf(s, caller, source) : null;
                const board = await s.store.createBoard(
                    caller.userId,
                    { title: input.title, kind: input.kind, parentId: input.parent, sessionId: caller.sessionId },
                    byAgent
                );
                const written = snapshot
                    ? await s.store.writeFiles(caller.userId, board.id, snapshot, { replace: true, byAgent })
                    : null;
                return {
                    text: `Created ${board.id} at ${address(board.id)}${
                        written ? ` with ${written.files} changed files${written.skipped ? ` (${written.skipped} left out)` : ""}` : ""
                    }.`,
                    structured: { id: board.id, url: address(board.id), ...written }
                };
            });
        }
    }),
    tool<z.infer<typeof getInput>>({
        name: "review_board_get",
        // i18n-ignore shown by the calling client
        title: "Read a review board",
        // i18n-ignore read by the calling model
        description: "A board's blocks, outline, files and children; search its blocks, or read a file's new text.",
        input: getInput,
        scope: "agents.read",
        readOnly: true,
        async run(input, caller) {
            return attempt(caller, async ({ store }) => {
                const board = await store.readBoard(caller.userId, input.id);
                if (!board) throw new BoardInputError("That board does not exist.");
                const found = input.query ? searchBlocks(board.blocks, input.query) : null;
                const blocks = found
                    ? found.map((id) => [...walk(board.blocks)].find((block) => block.id === id)!)
                    : board.blocks;
                const files = input.files ? await store.boardFiles(input.id, input.files) : [];
                const value = {
                    title: board.title,
                    version: board.version,
                    outline: outlineOf(board.blocks),
                    blocks,
                    files: board.files,
                    children: board.children.map((c) => ({ id: c.id, title: c.title })),
                    contents: files.map((f) => ({ path: f.path, head: f.head }))
                };
                return { text: JSON.stringify(value), structured: value };
            });
        }
    }),
    tool<z.infer<typeof editInput>>({
        name: "review_board_edit",
        // i18n-ignore shown by the calling client
        title: "Edit a review board",
        // i18n-ignore read by the calling model
        description:
            "Insert, replace, remove or move blocks, draw a step, node or edge into a diagram, or rename the board. All edits apply or none. Insert one block per call so the reader sees it being written.",
        input: editInput,
        scope: WRITE,
        readOnly: false,
        async run(input, caller) {
            return attempt(caller, async ({ store }) => {
                if (input.title) await store.renameBoard(caller.userId, input.id, input.title, byAgent);
                if (!input.edits.length) return { text: "Renamed." };
                const result = await store.editBoard(caller.userId, input.id, parsedEdits(input.edits), byAgent);
                return { text: `Done: ${result.changed.join(", ")}.`, structured: result };
            });
        }
    }),
    tool<z.infer<typeof filesInput>>({
        name: "review_board_files",
        // i18n-ignore shown by the calling client
        title: "Send a board its files",
        // i18n-ignore read by the calling model
        description:
            "For a checkout Polaris cannot read: send changed or quoted files as {path, previousPath?, base?, head?} with their whole text before and after.",
        input: filesInput,
        scope: WRITE,
        readOnly: false,
        async run(input, caller) {
            return attempt(caller, async ({ store, sources }) => {
                const parsed = z.array(sources.handedFileSchema).safeParse(input.files);
                if (!parsed.success)
                    throw new BoardInputError(parsed.error.issues[0]?.message ?? "Those files could not be read.");
                const written = await store.writeFiles(
                    caller.userId,
                    input.id,
                    { files: parsed.data.map(sources.handedFile), skipped: 0 },
                    { replace: false, byAgent }
                );
                return { text: `Stored ${written.files} files.`, structured: written };
            });
        }
    }),
    tool<z.infer<typeof refreshInput>>({
        name: "review_board_refresh",
        // i18n-ignore shown by the calling client
        title: "Refresh a board's change",
        // i18n-ignore read by the calling model
        description: "Read the change again (after new commits) and replace the board's files.",
        input: refreshInput,
        scope: WRITE,
        readOnly: false,
        async run(input, caller) {
            return attempt(caller, async (s) => {
                await s.store.ownedBoard(caller.userId, input.id);
                const snapshot = await snapshotOf(s, caller, input.source);
                const written = await s.store.writeFiles(caller.userId, input.id, snapshot, { replace: true, byAgent });
                return { text: `Read ${written.files} files.`, structured: written };
            });
        }
    }),
    tool<z.infer<typeof lensesInput>>({
        name: "review_board_lenses",
        // i18n-ignore shown by the calling client
        title: "Set a board's diff lenses",
        // i18n-ignore read by the calling model
        description:
            "Name the parts of the change a reader can view one at a time, each by file patterns or source ranges.",
        input: lensesInput,
        scope: WRITE,
        readOnly: false,
        async run(input, caller) {
            return attempt(caller, async ({ store }) => {
                await store.writeLenses(
                    caller.userId,
                    input.id,
                    parsedLenses(input.lenses),
                    byAgent
                );
                return { text: `Set ${input.lenses.length} lenses.` };
            });
        }
    }),
    tool<z.infer<typeof decisionsInput>>({
        name: "review_board_decisions",
        // i18n-ignore shown by the calling client
        title: "Log requirements and decisions",
        // i18n-ignore read by the calling model
        description:
            "Add to the board's log: requirements the person set, and decisions you took on your own, each with the trace event it came from.",
        input: decisionsInput,
        scope: WRITE,
        readOnly: false,
        async run(input, caller) {
            return attempt(caller, async ({ store }) => {
                await store.addDecisions(
                    caller.userId,
                    input.id,
                    input.decisions.map((d) => ({ ...d, traceId: d.traceId ?? caller.sessionId ?? undefined })),
                    byAgent
                );
                return { text: "Logged." };
            });
        }
    }),
    tool<z.infer<typeof stackInput>>({
        name: "review_board_stack",
        // i18n-ignore shown by the calling client
        title: "Create boards for a pull request stack",
        // i18n-ignore read by the calling model
        description:
            "From any pull request of a stack, create an overview board and one child per pull request, in dependency order, each with its changes.",
        input: stackInput,
        scope: WRITE,
        readOnly: false,
        async run(input, caller) {
            return attempt(caller, async () => {
                const { createStack } = await import("@/lib/review-boards/stack-service");
                const stack = await createStack(caller.userId, input.repository, input.number, byAgent);
                return {
                    text: `Overview ${stack.id} at ${address(stack.id)}. Children: ${stack.children
                        .map((c) => `#${c.number} ${c.id}`)
                        .join(", ")}.`,
                    structured: stack
                };
            });
        }
    })
];
