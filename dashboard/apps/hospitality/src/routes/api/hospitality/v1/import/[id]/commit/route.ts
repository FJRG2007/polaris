/**
 * `POST /api/hospitality/v1/import/{id}/commit`: applies the previewed import.
 * The body repeats the preview's area and mappings, sends its `signature`
 * back and says, per conflicting product, whether to add, skip or take the
 * new price. Sent again after it applied, it answers the same summary and
 * creates nothing twice.
 */

import { uuid } from "../../../../../../../model/api";
import { commitRun } from "../../../../../../../lib/pos-import";
import { apiRoute, notFound, parseBody } from "../../../../../../../lib/api";
import { posImportCommitInput } from "../../../../../../../model/pos-import/requests";

const body = posImportCommitInput.omit({ runId: true });

/** The signature and up to 5000 choices outgrow the API's usual limit. */
const COMMIT_BODY_BYTES = 2 * 1024 * 1024;

export const POST = apiRoute({ scope: "hospitality.menu.write", weight: "write" }, async (call) => {
    const id = uuid.safeParse(call.params.id);
    if (!id.success) notFound();
    const input = await parseBody(call.request, body, COMMIT_BODY_BYTES);
    const summary = await commitRun(id.data, { areaId: input.areaId, mappings: input.mappings, signature: input.signature, choices: input.choices }, call.caller.actor);
    return { body: summary };
});
