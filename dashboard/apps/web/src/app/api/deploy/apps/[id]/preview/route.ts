import { apiPermission } from "@/lib/api-session";
import { previewBytes } from "@/lib/deploy/page-previews";
import { requireApplicationAccess } from "@/lib/deploy-project-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What a service's front page looks like. The address carries when it was taken, so
 *  it can be kept for good. */
export async function GET(
    _request: Request,
    { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
    const user = await apiPermission("deploy.read");
    if (user instanceof Response) return user;
    const { id } = await params;
    const image = await requireApplicationAccess(id, user.id, "project.read")
        .then(() => previewBytes(id))
        .catch(() => null);
    if (!image) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
    return new Response(new Uint8Array(image), {
        headers: {
            "content-type": "image/webp",
            "content-length": String(image.byteLength),
            "cache-control": "private, max-age=31536000, immutable",
            "x-content-type-options": "nosniff"
        }
    });
}
