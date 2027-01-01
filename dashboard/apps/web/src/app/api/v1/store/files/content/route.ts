/**
 * /api/v1/store/files/content?path= - a file's bytes. PUT takes the body as the
 * file, however large, and replaces what was there once all of it has arrived.
 */

import { fileResponse } from "@/lib/deploy/app-store/serve";
import { fileNamed, saveFile, view } from "@/lib/deploy/app-store/files";
import { fileQuery, fileWriteQuery } from "@/lib/deploy/app-store/schema";
import { answer, requireRoom, storeBaseUrl, storeRoute } from "@/lib/deploy/app-store/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = storeRoute(async ({ environmentId, request, query }) =>
    fileResponse(request, await fileNamed(environmentId, fileQuery.parse(query).path), "private, no-cache")
);
export const HEAD = GET;

export const PUT = storeRoute(async ({ environmentId, request, query }) => {
    const ask = fileWriteQuery.parse(query);
    const length = request.headers.get("content-length");
    const size = length && /^\d{1,15}$/.test(length) ? Number(length) : null;
    await requireRoom(size ?? 0);
    const row = await saveFile(environmentId, ask.path, {
        body: request.body ?? new Blob([]).stream(),
        contentType: request.headers.get("content-type"),
        size,
        public: ask.public === undefined ? null : ask.public === "true"
    });
    return answer(view(row, await storeBaseUrl()), 201);
});
