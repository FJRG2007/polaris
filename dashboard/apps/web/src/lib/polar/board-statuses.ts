/**
 * A person's own statuses for the session board: what they are called, and
 * which task they put in which. Pure - every change is a function from one
 * board to the next - so the route validates with it and a test walks it.
 */

import { z } from "zod";
import { TAB_COLORS } from "@/lib/polar/workbench/layout";

export const STATUS_ICONS = ["dot", "circle", "clock", "eye", "flag", "star", "check", "pause"] as const;
export type StatusIcon = (typeof STATUS_ICONS)[number];

export const STATUSES_MOST = 20;
/** Past this the longest placed task goes back to no status. */
export const PLACED_MOST = 2000;

const id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const name = z.string().trim().min(1).max(40);

const statusSchema = z.object({
    id,
    name,
    color: z.enum(TAB_COLORS),
    icon: z.enum(STATUS_ICONS)
});
export type OwnStatus = z.infer<typeof statusSchema>;

export const ownBoardSchema = z.object({
    statuses: z.array(statusSchema).max(STATUSES_MOST),
    /** Session id to status id, the latest placed last. */
    placed: z.record(z.string().uuid(), id)
});
export type OwnBoard = z.infer<typeof ownBoardSchema>;

export const EMPTY_BOARD: OwnBoard = { statuses: [], placed: {} };

export const boardChangeSchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("save"), status: statusSchema }).strict(),
    z.object({ op: z.literal("remove"), statusId: id }).strict(),
    z.object({ op: z.literal("shift"), statusId: id, way: z.union([z.literal(-1), z.literal(1)]) }).strict(),
    z.object({ op: z.literal("place"), sessionId: z.string().uuid(), statusId: id.nullable() }).strict()
]);
export type BoardChange = z.infer<typeof boardChangeSchema>;

/** What was stored, or an empty board when it no longer reads. */
export function storedBoard(value: unknown): OwnBoard {
    const parsed = ownBoardSchema.safeParse(value);
    return parsed.success ? parsed.data : EMPTY_BOARD;
}

/** The board after one change; the same one when it changes nothing. */
export function changedBoard(board: OwnBoard, change: BoardChange): OwnBoard {
    const { statuses, placed } = board;
    if (change.op === "save") {
        const at = statuses.findIndex((each) => each.id === change.status.id);
        if (at === -1)
            return statuses.length >= STATUSES_MOST
                ? board
                : { statuses: [...statuses, change.status], placed };
        return { statuses: statuses.map((each, i) => (i === at ? change.status : each)), placed };
    }
    if (change.op === "remove")
        return {
            statuses: statuses.filter((each) => each.id !== change.statusId),
            placed: Object.fromEntries(
                Object.entries(placed).filter(([, status]) => status !== change.statusId)
            )
        };
    if (change.op === "shift") {
        const at = statuses.findIndex((each) => each.id === change.statusId);
        const to = at + change.way;
        if (at === -1 || to < 0 || to >= statuses.length) return board;
        const next = [...statuses];
        [next[at], next[to]] = [next[to]!, next[at]!];
        return { statuses: next, placed };
    }
    const rest = Object.entries(placed).filter(([session]) => session !== change.sessionId);
    if (change.statusId !== null) {
        if (!statuses.some((each) => each.id === change.statusId)) return board;
        rest.push([change.sessionId, change.statusId]);
    }
    return { statuses, placed: Object.fromEntries(rest.slice(-PLACED_MOST)) };
}
