/**
 * `GET /api/hospitality/v1/import/{id}`: one import run - how many parts
 * arrived, its status and, once committed, what it created.
 */

import { uuid } from "../../../../../../model/api";
import { readRun } from "../../../../../../lib/pos-import";
import { apiRoute, notFound } from "../../../../../../lib/api";

export const GET = apiRoute({ scope: "hospitality.menu.write", weight: "read" }, async (call) => {
    const id = uuid.safeParse(call.params.id);
    if (!id.success) notFound();
    return { body: await readRun(id.data, call.caller.actor) };
});
