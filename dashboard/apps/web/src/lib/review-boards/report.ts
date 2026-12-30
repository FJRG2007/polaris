/** A reported board becomes a task of the person who reported it. Server-only. */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as access from "@/lib/tasks/access";
import { BoardInputError } from "./document";
import * as tasks from "@/lib/tasks/task-service";
import { getTranslations } from "@/lib/i18n/request";

export async function reportToTask(userId: string, report: { title: string; body: string }): Promise<void> {
    const actor = { id: userId, isAdmin: false };
    const scope = await access.visibleScope(actor);
    const list = await prisma.taskList.findFirst({
        where: { archived: false, spaceId: { in: access.scopeSpaceIds(scope) } },
        orderBy: { createdAt: "asc" },
        select: { id: true, spaceId: true }
    });
    if (!list) throw new BoardInputError((await getTranslations("polar"))("reviews.bug.noList"));
    await access.requireList(actor, list.id, "member");
    await tasks.createTask(userId, list.spaceId, {
        ...core.taskCreateSchema.parse({
            listId: list.id,
            name: report.title,
            description: report.body,
            priority: "normal",
            assigneeIds: [userId]
        })
    });
}
