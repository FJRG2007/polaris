/**
 * Refusing a release whose image runs as root, for a service that asks for it.
 *
 * Asked once the image is on the machine and before anything of it has run. A
 * release that already served is started again as it was: turning this on must not
 * be what keeps a rollback, or a move to another server, from coming up.
 */

import type { AppDeployPlan, RuntimeContext } from "./driver.js";

/** Whether an image's `User` is root: none at all, `root`, or number 0, with or
 *  without a group. */
export function runsAsRoot(user: string): boolean {
    const name = user.split(":")[0]?.trim() ?? "";
    return name === "" || name === "root" || /^0+$/.test(name);
}

/** Why this image may not run, or null when it may. */
export async function refuseRootImage(
    imageTag: string,
    plan: AppDeployPlan,
    ctx: RuntimeContext
): Promise<string | null> {
    if (!plan.refuseRoot || plan.build.rollbackImage) return null;
    const user = (await ctx.ports.imageUser?.(imageTag).catch(() => null)) ?? null;
    if (user === null)
        return "this service only runs images that do not run as root, and which user this one runs as could not be read";
    if (!runsAsRoot(user)) return null;
    return "this image runs as root, and this service refuses images that do. Set a USER in its Dockerfile, or allow it under Settings, Security, unless an administrator refuses it for every service";
}
