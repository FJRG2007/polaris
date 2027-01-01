/**
 * /api/v1/store/files - the files an environment's apps keep: list them, remove
 * one, or copy, publish or link to one.
 */

import * as files from "@/lib/deploy/app-store/files";
import { StoreRefusal } from "@/lib/deploy/app-store/refusal";
import { readCappedBody } from "@/lib/request-body";
import { fileActionSchema, fileListQuery, fileQuery } from "@/lib/deploy/app-store/schema";
import { answer, requireRoom, storeBaseUrl, storeRoute } from "@/lib/deploy/app-store/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = storeRoute(async ({ environmentId, query }) => {
    const { rows, next } = await files.listFiles(environmentId, fileListQuery.parse(query));
    const baseUrl = await storeBaseUrl();
    return answer({ files: rows.map((row) => files.view(row, baseUrl)), next });
});

export const POST = storeRoute(async ({ environmentId, request }) => {
    const bytes = await readCappedBody(request, 16 * 1024);
    let body: unknown;
    try {
        body = JSON.parse(new TextDecoder().decode(bytes ?? new Uint8Array()));
    } catch {
        throw new StoreRefusal(400, "The request body is not JSON.");
    }
    const ask = fileActionSchema.parse(body);
    const baseUrl = await storeBaseUrl();
    if (ask.action === "link") {
        await files.fileNamed(environmentId, ask.path);
        return answer(files.temporaryLink(environmentId, ask.path, ask.expiresInSeconds, baseUrl));
    }
    if (ask.action === "visibility")
        return answer(files.view(await files.setPublic(environmentId, ask.path, ask.public), baseUrl));
    await requireRoom(Number((await files.fileNamed(environmentId, ask.path)).size));
    return answer(files.view(await files.copyFile(environmentId, ask.path, ask.to), baseUrl));
});

export const DELETE = storeRoute(async ({ environmentId, query }) =>
    answer({ removed: await files.removeFile(environmentId, fileQuery.parse(query).path) })
);
