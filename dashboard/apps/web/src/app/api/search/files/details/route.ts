/**
 * One file's details for the palette's side panel: what the listing knew, plus
 * a picture's dimensions and EXIF and a text file's opening lines.
 */

import { apiUser } from "@/lib/api-session";
import { sessionCan } from "@/lib/session";
import { readerWords } from "@/lib/i18n/reader-words";
import { fileDetails, fileDetailsInputSchema, FileDetailsRefusal } from "@/lib/search/file-details";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const words = await readerWords("api");
    if (!(await sessionCan(user, "drive.read"))) {
        return Response.json({ error: words("errors.forbidden") }, { status: 403 });
    }
    const params = new URL(request.url).searchParams;
    const parsed = fileDetailsInputSchema.safeParse({ connectionId: params.get("c") ?? "", path: params.get("p") ?? "" });
    if (!parsed.success) return Response.json({ error: words("errors.invalidPath") }, { status: 400 });
    try {
        const details = await fileDetails(user.id, parsed.data);
        return Response.json(details, { headers: { "cache-control": "private, no-store" } });
    } catch (caught) {
        if (caught instanceof FileDetailsRefusal) {
            return Response.json({ error: words("errors.forbidden") }, { status: 404 });
        }
        console.error(caught);
        return Response.json({ error: words("errors.searchFailed") }, { status: 500 });
    }
}
