/** Who may see the Code review section and change it, the same checks its
 *  actions make. Server-only. */

import { cache } from "react";
import { redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { homePathForUser, requireUser, sessionCan } from "@/lib/session";

export const requireCodeReviewAccess = cache(async () => {
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) redirect(await homePathForUser(user));
    const [canRead, canManage] = await Promise.all([
        sessionCan(user, "agents.read"),
        sessionCan(user, "agents.manage")
    ]);
    if (!canRead) redirect("/polar");
    return { user, canManage: canManage && !user.viewingAs };
});
