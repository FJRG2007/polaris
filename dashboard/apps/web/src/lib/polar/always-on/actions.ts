/**
 * The buttons of an agent's page, as one validated request. Server-only.
 */

import { z } from "zod";
import * as service from "./service";
import { saveNote, deleteNote } from "./memory";
import { agentForUser } from "./access";
import { answerApproval } from "./approvals";
import { INPUT_MAX } from "./shared";
import { givableTasks, giveTask } from "./tasks";

const actionSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("pause") }),
    z.object({ action: z.literal("resume") }),
    z.object({
        action: z.literal("ask"),
        message: z.string().max(INPUT_MAX),
        threadId: z.string().uuid().nullish()
    }),
    z.object({ action: z.literal("reset") }),
    z.object({ action: z.literal("seen") }),
    z.object({ action: z.literal("answer"), approvalId: z.string().uuid(), approve: z.boolean() }),
    z.object({ action: z.literal("note"), name: z.string(), body: z.string() }),
    z.object({ action: z.literal("forget"), noteId: z.string().uuid() }),
    z.object({
        action: z.literal("share"),
        principalType: z.string(),
        principalId: z.string(),
        level: z.string()
    }),
    z.object({ action: z.literal("unshare"), principalId: z.string().uuid() }),
    z.object({ action: z.literal("groups") }),
    z.object({ action: z.literal("secret") }),
    z.object({ action: z.literal("choices") }),
    z.object({ action: z.literal("give"), taskId: z.string().uuid() }),
    z.object({ action: z.literal("tasks"), query: z.string().max(100) })
]);

/** The ones that only list what the page offers to pick from. */
const LOOKS: ReadonlySet<string> = new Set(["groups", "choices", "tasks"]);

export type ActionResult = { error: string } | Record<string, unknown>;

const done = (error: string | null): ActionResult => (error ? { error } : { ok: true });

/** `looking`: an administrator viewing as this person, who changes nothing and
 *  is shown no secret. */
export async function runAgentAction(
    userId: string,
    agentId: string,
    raw: unknown,
    looking = false
): Promise<ActionResult> {
    const input = actionSchema.safeParse(raw);
    if (!input.success) return { error: "invalid" };
    const request = input.data;
    if (looking && !LOOKS.has(request.action)) return { error: "view_as" };
    switch (request.action) {
        case "pause":
        case "resume":
            return done(await service.setPaused(userId, agentId, request.action === "pause"));
        case "ask": {
            const result = await service.askAgent(
                userId,
                agentId,
                request.message,
                request.threadId ?? null
            );
            return "refused" in result ? { error: result.refused } : result;
        }
        case "give": {
            const result = await giveTask(userId, agentId, request.taskId);
            return "refused" in result ? { error: result.refused } : result;
        }
        case "tasks":
            if (!(await agentForUser(userId, agentId))) return { error: "not_found" };
            return { tasks: await givableTasks(userId, request.query) };
        case "reset":
            return done(await service.resetAgent(userId, agentId));
        case "seen":
            await service.markSeen(userId, agentId);
            return { ok: true };
        case "answer":
            return done(await answerApproval(userId, request.approvalId, request.approve));
        case "note": {
            if (!(await agentForUser(userId, agentId))) return { error: "not_found" };
            return done(
                await saveNote(agentId, userId, { name: request.name, body: request.body })
            );
        }
        case "forget":
            // Scoped to the person's own notes by the delete itself.
            return done((await deleteNote(agentId, userId, request.noteId)) ? null : "not_found");
        case "share":
            return done(
                await service.shareAgent(userId, agentId, {
                    principalType: request.principalType,
                    principalId: request.principalId,
                    level: request.level
                })
            );
        case "unshare":
            return done(await service.unshareAgent(userId, agentId, request.principalId));
        case "groups": {
            const groups = await service.shareGroups(userId, agentId);
            return groups ? { groups } : { error: "forbidden" };
        }
        case "choices": {
            const found = await agentForUser(userId, agentId);
            return found?.access === "owner"
                ? service.ownerChoices(userId)
                : { error: "forbidden" };
        }
        case "secret": {
            const secret = await service.webhookSecret(userId, agentId);
            return secret ? { secret } : { error: "not_found" };
        }
    }
}
