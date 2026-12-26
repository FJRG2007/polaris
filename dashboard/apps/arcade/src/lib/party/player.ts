/** Who is asking, where a party route needs an account. Kept apart from
 *  `http.ts` so a route open to guests does not read as signed-in only. */

import { refuse } from "./http";
import { host } from "@polaris/app-host";

/** The signed-in reader who may play games, with others where `together`; or
 *  the refusal. */
export async function player(together: boolean) {
    // Refusing redirects, which a route answers as a status instead
    if (!(await host.session.requireUser().catch(() => null))) return refuse("signin");
    const user = await host.session.requirePermission("arcade.open").catch(() => null);
    if (!user) return refuse("denied");
    if (together && !(await host.session.sessionCan(user, "arcade.calls"))) return refuse("denied");
    return user;
}
