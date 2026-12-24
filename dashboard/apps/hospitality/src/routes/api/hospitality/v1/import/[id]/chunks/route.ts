/**
 * `POST /api/hospitality/v1/import/{id}/chunks`: the next part of the export
 * file, `{ index, text }` with `index` counted from 0. A part already received
 * is ignored, so a retry is harmless; one ahead of the next expected answers
 * 409 naming the part that is due. This route reads up to a part's size of
 * body instead of the API's usual limit.
 */

import { uuid } from "../../../../../../../model/api";
import { appendChunk } from "../../../../../../../lib/pos-import";
import { apiRoute, notFound, parseBody } from "../../../../../../../lib/api";
import { POS_IMPORT_MAX_CHUNK, posImportAppendInput } from "../../../../../../../model/pos-import/requests";

const body = posImportAppendInput.omit({ runId: true });

/** JSON escaping can grow a part past its length; this leaves room for that and the envelope. */
const CHUNK_BODY_BYTES = POS_IMPORT_MAX_CHUNK * 2 + 1024;

export const POST = apiRoute({ scope: "hospitality.menu.write", weight: "write" }, async (call) => {
    const id = uuid.safeParse(call.params.id);
    if (!id.success) notFound();
    const input = await parseBody(call.request, body, CHUNK_BODY_BYTES);
    return { body: await appendChunk(id.data, input.index, input.text, call.caller.actor) };
});
