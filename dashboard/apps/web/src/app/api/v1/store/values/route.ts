/**
 * POST /api/v1/store/values - read, write and count the values an environment's
 * apps keep by name: one operation, or up to a hundred in order.
 */

import { StoreRefusal } from "@/lib/deploy/app-store/refusal";
import { readCappedBody } from "@/lib/request-body";
import { runOperation } from "@/lib/deploy/app-store/entries";
import { operationsSchema, type OperationResult } from "@/lib/deploy/app-store/schema";
import { answer, requireRoom, storeRoute } from "@/lib/deploy/app-store/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MOST_BYTES = 8 * 1024 * 1024;

export const POST = storeRoute(async ({ environmentId, request }) => {
    const bytes = await readCappedBody(request, MOST_BYTES);
    if (!bytes) throw new StoreRefusal(413, "A request can be 8 MB at most.");
    let body: unknown;
    try {
        body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        throw new StoreRefusal(400, "The request body is not JSON.");
    }
    const asked = operationsSchema.parse(body);
    const all = Array.isArray(asked) ? asked : [asked];
    if (all.some((one) => one.op === "set" || one.op === "increment")) await requireRoom(bytes.byteLength);
    const results: OperationResult[] = [];
    for (const one of all) results.push(await runOperation(environmentId, one));
    return answer(Array.isArray(asked) ? results : results[0]);
});
