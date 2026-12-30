/** `/api/status-pages/v1/items/[resource]/[id]`: see `lib/api`. */

import { handleApi } from "../../../../../../../lib/api";

async function serve(
    request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
    const { resource, id } = (await context.params) as Record<string, string>;
    return handleApi(request, ["items", resource, id] as string[]);
}

export { serve as GET, serve as POST, serve as PATCH, serve as DELETE };
