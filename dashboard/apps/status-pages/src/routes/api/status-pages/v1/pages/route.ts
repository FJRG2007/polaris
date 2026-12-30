/** `/api/status-pages/v1/pages`: see `lib/api`. */

import { handleApi } from "../../../../../lib/api";

async function serve(request: Request): Promise<Response> {
    return handleApi(request, ["pages"]);
}

export { serve as GET, serve as POST, serve as PATCH, serve as DELETE };
