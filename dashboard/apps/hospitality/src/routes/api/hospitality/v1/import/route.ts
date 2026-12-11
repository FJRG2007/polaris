/**
 * `POST /api/hospitality/v1/import`: starts an import from another point of
 * sale. The body names the venue, the source and how many parts the export
 * file will be sent in; the answer is the run, whose `id` the parts, the
 * preview, the commit and the undo are sent to. Needs `hospitality.manage`.
 */

import { createRun } from "../../../../../lib/pos-import";
import { apiRoute, parseBody } from "../../../../../lib/api";
import { posImportStartInput } from "../../../../../model/pos-import/requests";

export const POST = apiRoute({ scope: "hospitality.menu.write", weight: "write" }, async (call) => {
    const input = await parseBody(call.request, posImportStartInput);
    const run = await createRun(input.venueId, input.source, input.chunks, call.caller.actor);
    return { status: 201, body: run };
});
