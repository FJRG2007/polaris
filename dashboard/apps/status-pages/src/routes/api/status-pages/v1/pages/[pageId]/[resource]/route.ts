/** `/api/status-pages/v1/pages/[pageId]/[resource]`: see `lib/api`. */

import { handleApi } from "../../../../../../../lib/api";

async function serve(
    request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
    const { pageId, resource } = (await context.params) as Record<string, string>;
    return handleApi(request, ["pages", pageId, resource] as string[]);
}

export { serve as GET, serve as POST, serve as PATCH, serve as DELETE };
