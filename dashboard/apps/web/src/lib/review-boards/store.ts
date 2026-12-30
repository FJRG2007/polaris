/**
 * Review boards in the database: who may read one, the edits to it, and what
 * each reader has seen. Server-only.
 *
 * Only the owner (and the agents acting as them) writes a board. A reader is
 * the owner or somebody a `polar.board` grant names, on the board or on any
 * board above it in its stack, so sharing an overview shares its children.
 */

import { z } from "zod";
import type { Block } from "./blocks";
import { lensSchema, type Lens } from "./lenses";
import { prisma, type Prisma } from "@polaris/db";
import { structuralDiff } from "./diff/structural";
import { getTranslations } from "@/lib/i18n/request";
import { decisionSchema, type Decision } from "./decisions";
import { dropGrantsFor, grantedSubjects } from "@/lib/access/grants";
import { MAX_BOARD_BYTES, type Snapshot, type SourceFile } from "./sources";
import { applyEdits, BoardInputError, editSchema, type BoardEdit } from "./document";
import { DEFAULT_DIFF_SETTINGS, diffSettingsSchema, type DiffSettings } from "./diff/shape";

export const MAX_CHILDREN = 50;
export const PAGE_SIZE = 40;
const EVENTS_KEPT = 200;

export interface BoardSummary {
    id: string;
    parentId: string | null;
    title: string;
    kind: string;
    repository: string | null;
    prNumber: number | null;
    branch: string | null;
    updatedAt: Date;
    version: number;
    mine: boolean;
    children: number;
}

const SUMMARY = {
    id: true,
    ownerId: true,
    parentId: true,
    title: true,
    kind: true,
    repository: true,
    prNumber: true,
    branch: true,
    updatedAt: true,
    version: true,
    _count: { select: { children: true } }
} satisfies Prisma.ReviewBoardSelect;

function summary(row: Prisma.ReviewBoardGetPayload<{ select: typeof SUMMARY }>, userId: string): BoardSummary {
    const { ownerId, _count, ...rest } = row;
    return { ...rest, mine: ownerId === userId, children: _count.children };
}

/** The boards at the top of a stack that this person owns or was shown. */
export async function listBoards(userId: string, cursor?: string): Promise<{ boards: BoardSummary[]; next: string | null }> {
    const shared = [...(await grantedSubjects(userId, "polar.board")).keys()];
    const rows = await prisma.reviewBoard.findMany({
        where: { OR: [{ ownerId: userId, parentId: null }, { id: { in: shared } }] },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: PAGE_SIZE + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: SUMMARY
    });
    const page = rows.slice(0, PAGE_SIZE);
    return {
        boards: page.map((row) => summary(row, userId)),
        next: rows.length > PAGE_SIZE ? page[page.length - 1]!.id : null
    };
}

export async function childBoards(userId: string, parentId: string): Promise<BoardSummary[]> {
    if (!(await mayRead(userId, parentId))) return [];
    const rows = await prisma.reviewBoard.findMany({
        where: { parentId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        take: MAX_CHILDREN,
        select: SUMMARY
    });
    return rows.map((row) => summary(row, userId));
}

export async function mayRead(userId: string, boardId: string): Promise<boolean> {
    let shared: Set<string> | null = null;
    let id: string | null = boardId;
    // Stacks are shallow; the bound only stops a cycle.
    for (let depth = 0; id && depth < 5; depth += 1) {
        const row: { ownerId: string; parentId: string | null } | null = await prisma.reviewBoard.findUnique({
            where: { id },
            select: { ownerId: true, parentId: true }
        });
        if (!row) return false;
        if (row.ownerId === userId) return true;
        shared ??= new Set([...(await grantedSubjects(userId, "polar.board")).keys()]);
        if (shared.has(id)) return true;
        id = row.parentId;
    }
    return false;
}

export async function ownedBoard(userId: string, boardId: string) {
    const board = await prisma.reviewBoard.findFirst({ where: { id: boardId, ownerId: userId } });
    if (!board) throw new BoardInputError("That board does not exist, or is not yours to change.");
    return board;
}

async function record(boardId: string, actorId: string, byAgent: boolean, action: string, detail?: string) {
    await prisma.reviewBoardEvent.create({
        data: { boardId, actorId, byAgent, action, detail: detail?.slice(0, 300) }
    });
    const stale = await prisma.reviewBoardEvent.findMany({
        where: { boardId },
        orderBy: { createdAt: "desc" },
        skip: EVENTS_KEPT,
        take: 50,
        select: { id: true }
    });
    if (stale.length) await prisma.reviewBoardEvent.deleteMany({ where: { id: { in: stale.map((e) => e.id) } } });
}

export async function createBoard(
    userId: string,
    input: { title: string; kind: "review" | "plan"; parentId?: string; sessionId?: string | null },
    byAgent: boolean
): Promise<{ id: string }> {
    let position = 0;
    if (input.parentId) {
        const parent = await ownedBoard(userId, input.parentId);
        if (parent.parentId) throw new BoardInputError("A child board cannot have children of its own.");
        position = await prisma.reviewBoard.count({ where: { parentId: parent.id } });
        if (position >= MAX_CHILDREN) throw new BoardInputError(`A stack holds at most ${MAX_CHILDREN} boards.`);
    }
    const board = await prisma.reviewBoard.create({
        data: {
            ownerId: userId,
            title: input.title.slice(0, 200),
            kind: input.kind,
            parentId: input.parentId ?? null,
            position,
            sessionId: input.sessionId ?? null
        },
        select: { id: true }
    });
    await record(board.id, userId, byAgent, "created", input.title);
    return board;
}

export async function renameBoard(userId: string, boardId: string, title: string, byAgent: boolean) {
    await ownedBoard(userId, boardId);
    await prisma.reviewBoard.update({
        where: { id: boardId },
        data: { title: title.slice(0, 200), version: { increment: 1 } }
    });
    await record(boardId, userId, byAgent, "renamed", title);
}

export async function deleteBoard(userId: string, boardId: string) {
    await ownedBoard(userId, boardId);
    const children = await prisma.reviewBoard.findMany({ where: { parentId: boardId }, select: { id: true } });
    const ids = [boardId, ...children.map((child) => child.id)];
    await prisma.reviewBoard.delete({ where: { id: boardId } });
    for (const id of ids) await dropGrantsFor("polar.board", id);
}

/** Apply edits on top of the board as it is now; a write that lost the race to
 *  another is redone on the newer document rather than overwriting it. */
export async function editBoard(userId: string, boardId: string, edits: BoardEdit[], byAgent: boolean) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
        const board = await ownedBoard(userId, boardId);
        const result = applyEdits(board.blocks as unknown as Block[], z.array(editSchema).parse(edits), board.nextId);
        const written = await prisma.reviewBoard.updateMany({
            where: { id: boardId, version: board.version },
            data: {
                blocks: result.blocks as unknown as Prisma.InputJsonValue,
                nextId: result.next,
                version: { increment: 1 }
            }
        });
        if (written.count) {
            await record(boardId, userId, byAgent, "edited", `${edits.map((e) => e.op).join(", ")}: ${result.changed.join(", ")}`);
            return { changed: result.changed, version: board.version + 1 };
        }
    }
    throw new BoardInputError("The board kept changing while being edited. Try again.");
}

function counts(file: SourceFile) {
    let additions = 0;
    let deletions = 0;
    if (file.status !== "context")
        for (const row of structuralDiff(file.base ?? "", file.head ?? "", file.path)) {
            if (row.kind === "added" || (row.kind === "changed" && row.head !== undefined)) additions += 1;
            if (row.kind === "removed" || (row.kind === "changed" && row.base !== undefined)) deletions += 1;
        }
    return { additions, deletions };
}

/**
 * Store the board's code. `replace` is a whole new snapshot of a change; without
 * it the files are added or updated beside what is there.
 */
export async function writeFiles(
    userId: string,
    boardId: string,
    snapshot: Snapshot,
    options: { replace: boolean; byAgent: boolean }
) {
    await ownedBoard(userId, boardId);
    const incoming = new Set(snapshot.files.map((file) => file.path));
    const kept = options.replace
        ? []
        : await prisma.reviewBoardFile.findMany({
              where: { boardId, path: { notIn: [...incoming] } },
              select: { base: true, head: true }
          });
    let total = kept.reduce((sum, file) => sum + (file.base?.length ?? 0) + (file.head?.length ?? 0), 0);
    let skipped = snapshot.skipped;
    const rows = snapshot.files.map((file) => {
        total += (file.base?.length ?? 0) + (file.head?.length ?? 0);
        const room = total <= MAX_BOARD_BYTES;
        if (!room) skipped += 1;
        const stored = room ? file : { ...file, base: null, head: null };
        return { ...stored, boardId, ...counts(stored) };
    });
    const pointers = {
        repository: snapshot.repository,
        prNumber: snapshot.prNumber,
        branch: snapshot.branch,
        baseRef: snapshot.baseRef,
        headSha: snapshot.headSha,
        sessionId: snapshot.sessionId
    };
    await prisma.$transaction([
        prisma.reviewBoardFile.deleteMany({
            where: options.replace ? { boardId } : { boardId, path: { in: [...incoming] } }
        }),
        prisma.reviewBoardFile.createMany({ data: rows }),
        prisma.reviewBoard.update({
            where: { id: boardId },
            data: { ...(options.replace ? pointers : {}), version: { increment: 1 } }
        })
    ]);
    await record(boardId, userId, options.byAgent, "files", `${rows.length}`);
    return { files: rows.length, skipped };
}

export interface BoardFileRow {
    path: string;
    previousPath: string | null;
    status: string;
    additions: number;
    deletions: number;
}

export async function boardFileList(boardId: string): Promise<BoardFileRow[]> {
    return prisma.reviewBoardFile.findMany({
        where: { boardId },
        orderBy: { path: "asc" },
        take: 1000,
        select: { path: true, previousPath: true, status: true, additions: true, deletions: true }
    });
}

export async function boardFiles(boardId: string, paths: string[]) {
    return prisma.reviewBoardFile.findMany({ where: { boardId, path: { in: paths.slice(0, 100) } } });
}

export interface BoardView {
    id: string;
    ownerId: string;
    mine: boolean;
    parentId: string | null;
    title: string;
    kind: string;
    repository: string | null;
    prNumber: number | null;
    branch: string | null;
    baseRef: string | null;
    headSha: string | null;
    sessionId: string | null;
    version: number;
    blocks: Block[];
    lenses: Lens[];
    decisions: Decision[];
    files: BoardFileRow[];
    viewed: string[];
    events: { id: string; action: string; detail: string | null; byAgent: boolean; actor: string | null; createdAt: Date }[];
    children: BoardSummary[];
}

export async function readBoard(userId: string, boardId: string): Promise<BoardView | null> {
    if (!(await mayRead(userId, boardId))) return null;
    return boardView(userId, boardId);
}

/** Whether a link to `linked` reaches `boardId`: that board or one under it. */
export async function linkCovers(linked: string, boardId: string): Promise<boolean> {
    if (linked === boardId) return true;
    return (await prisma.reviewBoard.count({ where: { id: boardId, parentId: linked } })) > 0;
}

/** The board for somebody holding a link, who has no account to have seen or
 *  changed anything with: no activity names, no session, nothing to edit. */
export async function guestBoard(linked: string, boardId: string): Promise<BoardView | null> {
    if (!(await linkCovers(linked, boardId))) return null;
    const view = await boardView("00000000-0000-0000-0000-000000000000", boardId);
    if (!view) return null;
    return {
        ...view,
        parentId: boardId === linked ? null : view.parentId,
        sessionId: null,
        events: [],
        decisions: view.decisions.map((item) => ({ ...item, traceId: undefined, eventId: undefined }))
    };
}

async function boardView(userId: string, boardId: string): Promise<BoardView | null> {
    const [board, files, view, events, children] = await Promise.all([
        prisma.reviewBoard.findUnique({ where: { id: boardId } }),
        boardFileList(boardId),
        prisma.reviewBoardView.findUnique({ where: { boardId_userId: { boardId, userId } } }),
        prisma.reviewBoardEvent.findMany({ where: { boardId }, orderBy: { createdAt: "desc" }, take: 40 }),
        prisma.reviewBoard
            .findMany({ where: { parentId: boardId }, orderBy: [{ position: "asc" }], take: MAX_CHILDREN, select: SUMMARY })
            .then((rows) => rows.map((row) => summary(row, userId)))
    ]);
    if (!board) return null;
    const actors = await prisma.user.findMany({
        where: { id: { in: [...new Set(events.flatMap((event) => (event.actorId ? [event.actorId] : [])))] } },
        select: { id: true, name: true }
    });
    const t = await getTranslations("polar");
    return {
        id: board.id,
        ownerId: board.ownerId,
        mine: board.ownerId === userId,
        parentId: board.parentId,
        title: board.title || t("reviews.untitled"),
        kind: board.kind,
        repository: board.repository,
        prNumber: board.prNumber,
        branch: board.branch,
        baseRef: board.baseRef,
        headSha: board.headSha,
        sessionId: board.sessionId,
        version: board.version,
        blocks: board.blocks as unknown as Block[],
        lenses: z.array(lensSchema).catch([]).parse(board.lenses),
        decisions: z.array(decisionSchema).catch([]).parse(board.decisions),
        files,
        viewed: z.array(z.string()).catch([]).parse(view?.viewed ?? []),
        events: events.map((event) => ({
            id: event.id,
            action: event.action,
            detail: event.detail,
            byAgent: event.byAgent,
            actor: actors.find((actor) => actor.id === event.actorId)?.name ?? null,
            createdAt: event.createdAt
        })),
        children
    };
}

export async function setViewed(userId: string, boardId: string, key: string, viewed: boolean) {
    if (!(await mayRead(userId, boardId))) throw new BoardInputError("That board does not exist.");
    const row = await prisma.reviewBoardView.findUnique({ where: { boardId_userId: { boardId, userId } } });
    const seen = new Set(z.array(z.string()).catch([]).parse(row?.viewed ?? []));
    if (viewed) seen.add(key);
    else seen.delete(key);
    const list = [...seen].slice(-3000);
    await prisma.reviewBoardView.upsert({
        where: { boardId_userId: { boardId, userId } },
        create: { boardId, userId, viewed: list },
        update: { viewed: list }
    });
}

export async function writeLenses(userId: string, boardId: string, lenses: Lens[], byAgent: boolean) {
    await ownedBoard(userId, boardId);
    await prisma.reviewBoard.update({
        where: { id: boardId },
        data: { lenses: lenses as unknown as Prisma.InputJsonValue, version: { increment: 1 } }
    });
    await record(boardId, userId, byAgent, "lenses", `${lenses.length}`);
}

export async function addDecisions(userId: string, boardId: string, decisions: Decision[], byAgent: boolean) {
    const board = await ownedBoard(userId, boardId);
    const list = [...z.array(decisionSchema).catch([]).parse(board.decisions), ...decisions].slice(-300);
    await prisma.reviewBoard.update({
        where: { id: boardId },
        data: { decisions: list as unknown as Prisma.InputJsonValue, version: { increment: 1 } }
    });
    await record(boardId, userId, byAgent, "decisions", `${decisions.length}`);
}

export async function diffSettings(userId: string): Promise<DiffSettings> {
    const row = await prisma.reviewBoardPreference.findUnique({ where: { userId } });
    const parsed = diffSettingsSchema.safeParse(row?.diff);
    return parsed.success ? parsed.data : DEFAULT_DIFF_SETTINGS;
}

export async function saveDiffSettings(userId: string, settings: DiffSettings) {
    const diff = diffSettingsSchema.parse(settings) as unknown as Prisma.InputJsonValue;
    await prisma.reviewBoardPreference.upsert({ where: { userId }, create: { userId, diff }, update: { diff } });
}

/** For a request `requestMayRead` already let through. */
export async function boardVersion(boardId: string): Promise<number | null> {
    const row = await prisma.reviewBoard.findUnique({ where: { id: boardId }, select: { version: true } });
    return row?.version ?? null;
}

export async function boardBlocks(boardId: string): Promise<Block[] | null> {
    const row = await prisma.reviewBoard.findUnique({ where: { id: boardId }, select: { blocks: true } });
    return row ? (row.blocks as unknown as Block[]) : null;
}

export async function boardOwner(boardId: string): Promise<string | null> {
    const row = await prisma.reviewBoard.findUnique({ where: { id: boardId }, select: { ownerId: true } });
    return row?.ownerId ?? null;
}
