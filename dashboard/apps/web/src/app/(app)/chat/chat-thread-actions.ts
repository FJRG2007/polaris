"use server";

import { requirePermission } from "@/lib/session";
import { chatProviderProps } from "@/lib/chat/provider-props";

/** What a conversation embedded outside /chat needs, for the signed-in reader.
 *  Which conversation they may read is still checked by every chat action. */
export async function chatThreadContextAction() {
    const user = await requirePermission("chat.use");
    return chatProviderProps(user);
}
