// A note made, saved, moved, changed, deleted, restored or deleted for good. A route, not an action: a
// tab's server actions run one at a time with every refresh and navigation, so
// a delete waited behind a line of autosaves (BUG-0400). See lib/poll-route.
import { z } from "zod";
import { actionRoute } from "@/lib/poll-route";
import * as actions from "@/app/(app)/notes/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A note's text is up to 200,000 characters (`noteBody`), up to four bytes
 *  each once encoded, and a title and the envelope beside it. */
const NOTE_WRITE_MAX = 1024 * 1024;

// Each action authorizes the caller and validates its own input.
const write = z.discriminatedUnion("op", [
    z.object({ op: z.literal("create"), input: z.unknown() }),
    z.object({ op: z.literal("update"), input: z.unknown() }),
    z.object({ op: z.literal("move"), input: z.unknown() }),
    z.object({ op: z.literal("text"), input: z.unknown() }),
    z.object({ op: z.literal("delete"), input: z.object({ noteId: z.string().uuid() }) }),
    z.object({ op: z.literal("restore"), input: z.object({ noteId: z.string().uuid() }) }),
    z.object({ op: z.literal("purge"), input: z.object({ noteId: z.string().uuid() }) }),
    z.object({ op: z.literal("empty") })
]);

export const POST = actionRoute(write, (body) => {
    switch (body.op) {
        case "create":
            return actions.createNoteAction(body.input);
        case "update":
            return actions.updateNoteAction(body.input);
        case "move":
            return actions.moveNoteAction(body.input);
        case "text":
            return actions.saveNoteTextAction(body.input);
        case "delete":
            return actions.deleteNoteAction(body.input.noteId);
        case "restore":
            return actions.restoreNoteAction(body.input.noteId);
        case "purge":
            return actions.deleteForeverAction(body.input.noteId);
        case "empty":
            return actions.emptyTrashAction();
    }
}, { maxBody: NOTE_WRITE_MAX });
