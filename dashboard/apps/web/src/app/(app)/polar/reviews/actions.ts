"use server";

/**
 * What the Reviews screens ask of the server. Each action signs the caller in,
 * requires Polar, parses its input, and leaves who may see or change a board to
 * the store.
 */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import * as store from "@/lib/review-boards/store";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import { BoardInputError, walk } from "@/lib/review-boards/document";
import { diffFiles, fileSides } from "@/lib/review-boards/diff-files";
import { diffSettingsSchema } from "@/lib/review-boards/diff/shape";

const id = z.string().uuid();
const path = z.string().min(1).max(1024);
const repository = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
const ref = z.string().trim().min(1).max(250).regex(/^(?!-)[^\s~^:?*[\\]+$/);

async function reader() {
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) throw new Error("Polar is not available to this account.");
    return user;
}

/** A refusal written by the store is shown; anything else stays in the log. */
async function answer<T>(run: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
    try {
        return { ok: true, value: await run() };
    } catch (caught) {
        if (caught instanceof BoardInputError) return { ok: false, error: caught.message };
        console.error("[review-boards]", caught);
        return { ok: false, error: (await getTranslations("polar"))("reviews.failed") };
    }
}

export async function listBoardsAction(cursor?: string) {
    const user = await reader();
    return store.listBoards(user.id, cursor === undefined ? undefined : id.parse(cursor));
}

export async function childBoardsAction(parentId: string) {
    const user = await reader();
    return store.childBoards(user.id, id.parse(parentId));
}

export async function readBoardAction(boardId: string) {
    const user = await reader();
    return store.readBoard(user.id, id.parse(boardId));
}

/** Every file's rows, folds and tags, for the files asked (a page of them). */
export async function diffFilesAction(boardId: string, paths: string[]) {
    const user = await reader();
    const board = id.parse(boardId);
    if (!(await store.mayRead(user.id, board))) return [];
    return diffFiles(board, z.array(path).max(100).parse(paths), await store.diffSettings(user.id));
}

/** A board's files as anchors and definitions read them. */
export async function boardSourcesAction(boardId: string, paths: string[]) {
    const user = await reader();
    const board = id.parse(boardId);
    if (!(await store.mayRead(user.id, board))) return [];
    return fileSides(board, z.array(path).max(100).parse(paths));
}

export async function setViewedAction(boardId: string, key: string, viewed: boolean) {
    const user = await reader();
    return answer(() =>
        store.setViewed(user.id, id.parse(boardId), z.string().max(1200).parse(key), z.boolean().parse(viewed))
    );
}

export async function createReviewAction(input: unknown) {
    const user = await reader();
    const parsed = z
        .discriminatedUnion("kind", [
            z.object({ kind: z.literal("pullRequest"), repository, number: z.number().int().positive() }),
            z.object({ kind: z.literal("branch"), repository, head: ref, base: ref }),
            z.object({ kind: z.literal("stack"), repository, number: z.number().int().positive() })
        ])
        .parse(input);
    return answer(async () => {
        const sources = await import("@/lib/review-boards/sources");
        if (parsed.kind === "stack") {
            const { createStack } = await import("@/lib/review-boards/stack-service");
            return (await createStack(user.id, parsed.repository, parsed.number, false)).id;
        }
        const snapshot =
            parsed.kind === "pullRequest"
                ? await sources.pullSnapshot(user.id, parsed.repository, parsed.number)
                : await sources.branchSnapshot(user.id, parsed.repository, parsed.head, parsed.base);
        const title =
            parsed.kind === "pullRequest"
                ? `#${parsed.number} ${snapshot.title ?? parsed.repository}`
                : `${parsed.head} (${parsed.repository})`;
        const board = await store.createBoard(user.id, { title, kind: "review" }, false);
        await store.writeFiles(user.id, board.id, snapshot, { replace: true, byAgent: false });
        return board.id;
    });
}

export async function createChildAction(parentId: string) {
    const user = await reader();
    return answer(async () => {
        const t = await getTranslations("polar");
        const board = await store.createBoard(
            user.id,
            { title: t("reviews.untitled"), kind: "review", parentId: id.parse(parentId) },
            false
        );
        return board.id;
    });
}

export async function renameBoardAction(boardId: string, title: string) {
    const user = await reader();
    return answer(() =>
        store.renameBoard(user.id, id.parse(boardId), z.string().trim().min(1).max(200).parse(title), false)
    );
}

export async function deleteBoardAction(boardId: string) {
    const user = await reader();
    return answer(() => store.deleteBoard(user.id, id.parse(boardId)));
}

export async function readDiffSettingsAction() {
    const user = await reader();
    return store.diffSettings(user.id);
}

export async function saveDiffSettingsAction(input: unknown) {
    const user = await reader();
    const settings = diffSettingsSchema.parse(input);
    return answer(() => store.saveDiffSettings(user.id, settings));
}

export async function summaryModelsAction() {
    const user = await reader();
    const { summaryModels } = await import("@/lib/review-boards/summaries");
    return summaryModels(user.id);
}

export async function testSummaryAction(provider: string, model: string) {
    const user = await reader();
    return answer(async () => {
        const { testSummary } = await import("@/lib/review-boards/summaries");
        return testSummary(user.id, z.string().max(80).parse(provider), z.string().max(200).parse(model));
    });
}

export async function summarizeFileAction(boardId: string, file: string) {
    const user = await reader();
    return answer(async () => {
        const { summarizeFile } = await import("@/lib/review-boards/summaries");
        return summarizeFile(user.id, id.parse(boardId), path.parse(file));
    });
}

/** A problem with a board, kept as a task of the reader's, with a link back. */
export async function reportBoardAction(boardId: string, what: string) {
    const user = await reader();
    const board = id.parse(boardId);
    const text = z.string().trim().min(1).max(4000).parse(what);
    return answer(async () => {
        const view = await store.readBoard(user.id, board);
        if (!view) throw new BoardInputError((await getTranslations("polar"))("reviews.gone"));
        const { reportToTask } = await import("@/lib/review-boards/report");
        const blocks = [...walk(view.blocks)].length;
        await reportToTask(user.id, {
            title: `${view.title}: ${text.split("\n")[0]!.slice(0, 120)}`,
            body: `${text}\n\n[${view.title}](/polar/reviews/${board}) - v${view.version}, ${blocks} blocks, ${view.files.length} files`
        });
    });
}
