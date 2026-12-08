/**
 * `POST /api/hospitality/v1/import/{id}/preview`: what the uploaded file would
 * add, skip or reprice, with the `signature` the commit sends back. The body
 * may name the area new tables go to and how the file's taxes and stations map
 * onto this venue's. Changes nothing.
 */

import { uuid } from "../../../../../../../model/api";
import { previewRun } from "../../../../../../../lib/pos-import";
import { apiRoute, notFound, parseBody } from "../../../../../../../lib/api";
import { posImportPreviewInput } from "../../../../../../../model/pos-import/requests";

const body = posImportPreviewInput.omit({ runId: true });

export const POST = apiRoute({ scope: "hospitality.menu.write", weight: "read" }, async (call) => {
    const id = uuid.safeParse(call.params.id);
    if (!id.success) notFound();
    const input = await parseBody(call.request, body);
    return { body: await previewRun(id.data, input.areaId, call.caller.actor, input.mappings) };
});
