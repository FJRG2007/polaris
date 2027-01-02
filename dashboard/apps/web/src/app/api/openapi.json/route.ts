/**
 * GET /api/openapi.json - the OpenAPI 3.1 document for every route an API key
 * can call.
 *
 * Public on purpose: it describes request and response shapes and nothing about
 * this instance's data, and a client generator or an editor plugin fetching it
 * holds no session. The server address is the configured one, so a document
 * read on the LAN still names the address a key is used from - the API's own
 * hostname when the owner set one in Domains.
 */

import { backgroundUser } from "@/lib/session";
import { buildOpenApi } from "@/lib/api-docs/openapi";
import { authenticateApiKey } from "@/lib/api-key-auth";
import { DOCUMENTED_ROUTES } from "@/lib/api-docs/routes";
import { appBaseUrl } from "@/lib/domain-service";
import { workingApiUrl } from "@/lib/api-host-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    // The API's own hostname first when there is one, so a generated client calls
    // it; the dashboard's address after it, since the same paths still answer there.
    const [api, app] = await Promise.all([workingApiUrl(), appBaseUrl()]);
    const dashboard = app.replace(/\/+$/, "");
    // The installed apps' own routes, only while each is installed - and only to a
    // signed-in reader or an API key: which apps an instance runs is not for a
    // stranger to learn.
    const reader = (await authenticateApiKey(request)) ?? (await backgroundUser());
    const apps = reader
        ? await import("@/lib/app-extensions/registry")
              .then((registry) => registry.appApiRoutes())
              .catch(() => [])
        : [];
    return Response.json(
        buildOpenApi(api ?? dashboard, DOCUMENTED_ROUTES, apps, api ? [dashboard] : []),
        {
            headers: {
                "cache-control": "private, max-age=300",
                vary: "cookie, authorization",
                "access-control-allow-origin": "*"
            }
        }
    );
}
