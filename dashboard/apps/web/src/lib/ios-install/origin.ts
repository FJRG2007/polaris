/** The HTTPS address iOS is sent to: the one in use, or this Polaris's public one. */

import { secureOrigin } from "./status";
import { publicAppUrl, requestOrigin } from "@/lib/domain-service";

export async function installOrigin(request: Request): Promise<string | null> {
    return secureOrigin(requestOrigin(request)) ?? secureOrigin((await publicAppUrl()) ?? "");
}
