"use server";

/** What a board opened from a link asks of the server, each time judged by the
 *  link as it stands now. */

import { z } from "zod";
import { linkReachPaid } from "@/lib/access/grants";
import { diffFiles, fileSides } from "@/lib/review-boards/diff-files";
import { DEFAULT_DIFF_SETTINGS } from "@/lib/review-boards/diff/shape";
import { guestBoard, linkCovers } from "@/lib/review-boards/store";

const id = z.string().uuid();
const paths = z.array(z.string().min(1).max(1024)).max(100);

async function linked(token: string): Promise<string | null> {
    const reached = await linkReachPaid(z.string().max(200).parse(token));
    return reached?.standing === "live" && reached.subjectType === "polar.board" ? reached.subjectId : null;
}

export async function guestBoardAction(token: string, boardId: string) {
    const board = await linked(token);
    return board ? guestBoard(board, id.parse(boardId)) : null;
}

export async function guestDiffAction(token: string, boardId: string, files: string[]) {
    const board = await linked(token);
    if (!board || !(await linkCovers(board, id.parse(boardId)))) return [];
    return diffFiles(boardId, paths.parse(files), DEFAULT_DIFF_SETTINGS);
}

export async function guestSourcesAction(token: string, boardId: string, files: string[]) {
    const board = await linked(token);
    if (!board || !(await linkCovers(board, id.parse(boardId)))) return [];
    return fileSides(boardId, paths.parse(files));
}
