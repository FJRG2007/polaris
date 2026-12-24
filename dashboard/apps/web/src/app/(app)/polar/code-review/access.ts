/** Who may see the Code review section and change it, the same checks its
 *  actions make. Server-only. */

import { cache } from "react";
import { redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import { homePathForUser, requireUser, sessionCan } from "@/lib/session";

/** Who may open the section at all. Runs, orchestration, defaults and setup need
 *  no more than this: a run's notification has to open for whoever got it. */
export const requireCodeReviewReader = cache(async () => {
    const user = await requireUser();
    const [access, canRead] = await Promise.all([
        polarAccessFor(user.id),
        sessionCan(user, "agents.read")
    ]);
    if (!canRead) redirect(access.use ? "/polar" : await homePathForUser(user));
    return { user, polar: access.use };
});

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

/** What an action answers an account without Polar with, or null when it may go
 *  on. A server action skips the section's layout, so each one asks itself. */
export async function codeReviewRefusal(userId: string): Promise<string | null> {
    if ((await polarAccessFor(userId)).use) return null;
    const t = await getTranslations("polar");
    return t("codeReview.errors.noAccess");
}
