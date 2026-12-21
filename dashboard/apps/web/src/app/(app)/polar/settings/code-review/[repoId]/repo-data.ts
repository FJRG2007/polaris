/**
 * The repository a page under /polar/settings/code-review/[repoId] is about,
 * read once per request however many of the layout and the page ask.
 *
 * Server-only. A repository that is not this person's, or is gone, is a 404,
 * the same answer for both so an id says nothing about who owns it.
 */

import { cache } from "react";
import { z } from "zod";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { notFound, redirect } from "next/navigation";
import { requireUser, sessionCan } from "@/lib/session";
import { getAgentRepo } from "@/lib/agents/agent-repo-service";
import { FIRST_SETTINGS_SECTION, settingsSection } from "@/lib/polar/settings-path";

export const loadRepo = cache(async (repoId: string) => {
    // Not an id at all is the same 404 as one that is not theirs.
    if (!z.string().uuid().safeParse(repoId).success) notFound();
    const user = await requireUser();
    const [canRead, canManage] = await Promise.all([
        sessionCan(user, "agents.read"),
        sessionCan(user, "agents.manage")
    ]);
    if (!canRead) redirect(settingsSection(FIRST_SETTINGS_SECTION));
    const repo = await getAgentRepo(user.id, repoId, await polarShelfOrg(user));
    if (!repo) notFound();
    return { user, repo, canManage: canManage && !user.viewingAs };
});
