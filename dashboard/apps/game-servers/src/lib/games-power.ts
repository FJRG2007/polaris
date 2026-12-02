/**
 * Start, stop, restart and redeploy a server: the one place those verbs are
 * decided, for the list's server actions and for the power route the screens call.
 *
 * The screens call the route rather than a server action on purpose. Next runs a
 * page's server actions one at a time, and a stop is seconds long - the world is
 * written out and the container waits to go down - so every other action on the
 * page (a star, another server's Stop, a refresh) queued behind it, and the page
 * read as frozen. A plain request runs beside everything else.
 */

import { z } from "zod";
import { gameMessage } from "./game-message";
import { flushGameWorld } from "./games-flush";
import { refuseWhileCopying } from "./duplicate-busy";
import { restartServerNow, setServerRunning } from "./games-operations";
import { host } from "@polaris/app-host";

export const POWER_ACTIONS = ["start", "stop", "restart", "redeploy"] as const;
export type PowerAction = (typeof POWER_ACTIONS)[number];

/** What the power route accepts: one server and one verb. */
export const powerRequestSchema = z
    .object({
        server: z.string().uuid(),
        action: z.enum(POWER_ACTIONS)
    })
    .strict();

export type PowerRequest = z.infer<typeof powerRequestSchema>;

/** Run one verb on one server, as the signed-in user. Throws what refused it. */
export async function runPowerAction(installedAppId: string, action: PowerAction): Promise<void> {
    const { requireGameServer } = host.appsInstallAccess;
    const { user, access } = await requireGameServer("games.manage", installedAppId);
    switch (action) {
        case "start":
        case "stop":
            await setServerRunning(user, access, action === "start");
            return;
        case "restart":
            await restartServerNow(user, access);
            return;
        case "redeploy": {
            const applicationId = access.install.applicationId;
            if (!applicationId) throw new Error(gameMessage("games", "errors.thisServerHasNotBeen"));
            await refuseWhileCopying(installedAppId);
            // A redeploy tears the container down and builds it again, so it costs
            // the same unwritten minutes a stop does.
            await flushGameWorld(access.ownerId, installedAppId);
            await host.deployService.deployApplication(applicationId, access.ownerId, user.id);
            return;
        }
    }
}
