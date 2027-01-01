/**
 * What the menu's server groups answer with. Shared by the route and the
 * composer, so neither invents a field the other does not send.
 */

import type { MentionRef } from "@/lib/polar/menu/mentions";

export const MENU_GROUPS = [
    "skills",
    "agentCommands",
    "servers",
    "tools",
    "prompts",
    "files",
    "chats",
    "projects",
    "agents",
    "knowledge",
    "computer",
    "resources",
    "people"
] as const;
export type MenuGroupId = (typeof MENU_GROUPS)[number];

/** Rows one group shows at a time. */
export const MENU_PAGE = 8;

export interface MenuArgument {
    name: string;
    description: string;
    required: boolean;
}

export interface MenuRow {
    key: string;
    label: string;
    detail?: string;
    icon:
        | "skill"
        | "server"
        | "tool"
        | "prompt"
        | "file"
        | "folder"
        | "chat"
        | "code"
        | "project"
        | "agent"
        | "knowledge"
        | "computer"
        | "resource"
        | "person";
    /** A pick that becomes a chip. */
    ref?: MentionRef;
    /** A pick that only writes text into the box. */
    insert?: string;
    /** Asked for before the pick becomes a chip. */
    args?: MenuArgument[];
    /** A connected server: opening it lists its tools. */
    server?: { id: string; enabled: boolean; status: "new" | "ok" | "sign_in" | "error" };
    /** A Drive file a model cannot be handed as text: attached instead. */
    attach?: { connectionId: string; path: string };
}

export interface MenuAnswer {
    rows: MenuRow[];
    more: boolean;
    /** A server or source that could not be read, for the group to say. */
    problem?: { code: "unreachable" | "sign_in" | "failed" | "unavailable"; name?: string };
}
