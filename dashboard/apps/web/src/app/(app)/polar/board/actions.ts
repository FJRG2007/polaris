"use server";

import { z } from "zod";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import { requireUser, userHasManage } from "@/lib/session";
import { boardPeopleOptions, boardRepoOptions, type BoardOption } from "@/lib/polar/code-board";

const optionsInput = z
    .object({
        kind: z.enum(["repo", "person", "channel"]),
        query: z.string().trim().max(100).optional().default(""),
        cursor: z.string().trim().max(200).nullish(),
        ids: z.array(z.string().uuid()).max(10).optional()
    })
    .strict();

/** A page of the repository, person or conversation options a filter offers. */
export async function boardOptionsAction(
    input: Record<string, unknown>
): Promise<{ items: BoardOption[]; next: string | null } | { error: string }> {
    const user = await requireUser();
    const t = await getTranslations("polar");
    if (!(await polarAccessFor(user.id)).use || !(await userHasManage(user, "agents.read")))
        return { error: t("board.noAccess") };
    const parsed = optionsInput.safeParse(input);
    if (!parsed.success) return { error: t("board.loadFailed") };
    const { kind, query, cursor, ids } = parsed.data;
    if (kind === "channel") {
        // The conversations on their own rail, by the rules that list them.
        if (!(await userHasManage(user, "chat.use"))) return { error: t("board.noAccess") };
        const { listChannels } = await import("@/lib/chat/chat-service");
        const wanted = query.toLowerCase();
        const found = (await listChannels({ id: user.id }, ids))
            .filter((channel) => !channel.archived && channel.name.toLowerCase().includes(wanted))
            .slice(0, 30);
        return { items: found.map((channel) => ({ id: channel.id, name: channel.name })), next: null };
    }
    const read = kind === "repo" ? boardRepoOptions : boardPeopleOptions;
    return read(user.id, query, cursor ?? null, ids);
}
