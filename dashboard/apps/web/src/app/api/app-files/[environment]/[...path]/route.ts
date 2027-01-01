/**
 * A file an app published, or made a temporary address for, read by anybody who
 * has that address. A file that is neither, one that does not exist and a store
 * that was turned off all answer the same.
 */

import { prisma } from "@polaris/db";
import { fileResponse } from "@/lib/deploy/app-store/serve";
import { findFile } from "@/lib/deploy/app-store/files";
import { StoreRefusal } from "@/lib/deploy/app-store/refusal";
import { linkHolds, longId } from "@/lib/deploy/app-store/keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ANYWHERE = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
const missing = () => new Response("Not found", { status: 404, headers: { ...ANYWHERE, "cache-control": "no-store" } });

export async function GET(
    request: Request,
    { params }: { params: Promise<{ environment: string; path: string[] }> }
): Promise<Response> {
    const { environment, path } = await params;
    const environmentId = longId(environment);
    if (!environmentId) return missing();
    let name: string;
    try {
        name = path.map(decodeURIComponent).join("/");
    } catch {
        return missing();
    }
    if (name.includes("\0")) return missing();
    const query = new URL(request.url).searchParams;
    const expires = Number(query.get("e") ?? "0");
    const linked = Number.isSafeInteger(expires) && linkHolds(environmentId, name, expires, query.get("s") ?? "");
    const row = await findFile(environmentId, name);
    if (!row || !(row.public || linked)) return missing();
    const on = await prisma.environment.findFirst({
        where: { id: environmentId, project: { appStore: true } },
        select: { id: true }
    });
    if (!on) return missing();
    try {
        const response = await fileResponse(request, row, linked ? "private, no-cache" : "public, max-age=60");
        for (const [header, value] of Object.entries(ANYWHERE)) response.headers.set(header, value);
        return response;
    } catch (error) {
        if (!(error instanceof StoreRefusal)) throw error;
        return new Response(error.message, { status: error.status, headers: ANYWHERE });
    }
}
export const HEAD = GET;
