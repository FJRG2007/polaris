/**
 * `POST /api/hospitality/v1/import/{id}/undo`: removes what the import created,
 * keeping what has been used since, and answers how many were removed and how
 * many kept.
 */

import { uuid } from "../../../../../../../model/api";
import { undoRun } from "../../../../../../../lib/pos-import";
import { apiRoute, notFound } from "../../../../../../../lib/api";

export const POST = apiRoute({ scope: "hospitality.menu.write", weight: "write" }, async (call) => {
    const id = uuid.safeParse(call.params.id);
    if (!id.success) notFound();
    return { body: await undoRun(id.data, call.caller.actor) };
});
