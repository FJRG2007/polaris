/**
 * Whether a recap picture can go to a conversation. One answer for the page
 * that offers it and the action that does it.
 */

import { can } from "@polaris/auth";

export async function canSendRecap(user: {
    readonly id: string;
    readonly viewingAs?: unknown;
}): Promise<boolean> {
    if (user.viewingAs) return false;
    const held = await Promise.all([can(user.id, "chat.use"), can(user.id, "chat.attach")]);
    return held.every(Boolean);
}
