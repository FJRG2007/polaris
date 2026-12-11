/**
 * What Polar may still change under lockdown mode (Account > Security).
 *
 * Lockdown exists so a page or file with hidden instructions has nowhere to
 * send what Polar read. Every one of Polaris's tools that changes something is
 * withheld unless it is named here: a tool that only writes into the person's
 * own notes, tasks, alarms and session labels, where nobody else reads it.
 * Anything that sends (mail, chat, a share link), starts or steers an agent
 * session, runs an automation, deploys, or calls a model is left out, and so is
 * every tool an installed app adds, since nothing here knows where it reaches.
 */

import type { McpTool } from "@/lib/mcp/protocol";

/** The writes that stay inside the person's own account. */
export const LOCKDOWN_INSIDE_WRITES: ReadonlySet<string> = new Set([
    "notes_create",
    "notes_update",
    "tasks_create",
    "tasks_update",
    "tasks_comment",
    "tasks_remind",
    "tasks_reminder_cancel",
    "watch_alarm_create",
    "watch_alarm_change",
    "agent_session_tags",
    "agent_session_archive"
]);

/** Whether lockdown mode keeps this tool from Polar. */
export function withheldUnderLockdown(entry: Pick<McpTool<never>, "name" | "readOnly">): boolean {
    return !entry.readOnly && !LOCKDOWN_INSIDE_WRITES.has(entry.name);
}
