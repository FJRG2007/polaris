/** The image of a question that has been asked, for the screens of its match. */

import * as http from "../../../../../../../lib/party/http";
import { codeSchema } from "../../../../../../../lib/party/schema";
import { matchImage } from "../../../../../../../lib/party/match-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(
    request: Request,
    { params }: { params: Promise<{ code: string; index: string }> }
): Promise<Response> {
    const { code: raw, index } = await params;
    const code = codeSchema.safeParse(raw);
    const token = http.tokenSchema.safeParse(new URL(request.url).searchParams.get("token"));
    if (!code.success || !token.success || !/^\d{1,2}$/.test(index)) return http.refuse("invalid");
    const image = matchImage(code.data, token.data, Number(index));
    // The stored form is checked when the quiz is saved: png, jpeg or webp only
    const parts = image ? /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(image) : null;
    if (!parts) return http.refuse("missing");
    return new Response(Buffer.from(parts[2]!, "base64"), {
        headers: {
            "Content-Type": parts[1]!,
            "Cache-Control": "private, max-age=3600",
            "X-Content-Type-Options": "nosniff"
        }
    });
}
