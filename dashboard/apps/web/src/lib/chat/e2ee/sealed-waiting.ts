/**
 * Open the sealed messages the server says no device of this account has opened
 * yet (`sealedWaiting`, sent with the unread count), so their senders get the
 * second tick even when this device missed the live frame or was only shown the
 * newest of them.
 */

import * as sealedChat from "./sealed-chat";
import { noteOpened } from "./sealed-delivered";

export async function openWaiting(viewerId: string, waiting: readonly { readonly channelId: string; readonly ids: readonly string[] }[]): Promise<void> {
    sealedChat.configureSealedChat(viewerId);
    for (const { channelId, ids } of waiting) {
        const opened = await sealedChat.openSealed(channelId, ids);
        // Named together: one opened earlier on this page is not said again by opening it, and the
        // server moves the mark only over an unbroken run from the oldest. A repeat writes nothing.
        noteOpened(
            channelId,
            ids.filter((id) => opened.get(id))
        );
    }
}
