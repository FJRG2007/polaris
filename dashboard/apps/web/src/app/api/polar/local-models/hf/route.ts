/**
 * GET /api/polar/local-models/hf?q=&format=gguf|mlx&sort= - a search of
 * Hugging Face's GGUF or MLX models, for an administrator. Proxied and cached
 * here (`hf-service.ts`): the browser never talks to the Hub.
 */

import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { localModelsCaller, refuse } from "@/lib/polar/local-models/caller";
import { searchHf } from "@/lib/polar/local-models/hf-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const caller = await localModelsCaller(user, "admin");
    if (caller instanceof NextResponse) return caller;
    const params = new URL(request.url).searchParams;
    const found = await searchHf(caller.user.id, { query: params.get("q"), format: params.get("format"), sort: params.get("sort") });
    if (typeof found === "string") return refuse(found, found === "rate-limited" ? 429 : 502);
    return NextResponse.json({ hits: found });
}
