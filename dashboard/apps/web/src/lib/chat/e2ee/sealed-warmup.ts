/**
 * Prepare this browser's device for every sealed conversation as soon as it
 * holds the account key, wherever in Polaris that happens: on a page load that
 * finds the key here, and the moment one is kept (a hand-over, a sign-in, a
 * recovery code). Nothing of the device loads on a browser without the key.
 */

import * as sealedChat from "./sealed-chat";
import * as keys from "./account-key-client";
import { sealedCryptoAvailable } from "./secure-origin";

/** Answers the function that stops watching. */
export function watchSealedWarmup(userId: string): () => void {
    if (!sealedCryptoAvailable()) return () => undefined;
    const warm = () => {
        sealedChat.configureSealedChat(userId);
        void sealedChat.warmSealedConversations();
    };
    const stop = keys.onAccountKeyKept((kept) => {
        if (kept === userId) warm();
    });
    // A failed look is not a held key: the chat screens and the next load look again.
    void keys
        .deviceAccountHpke()
        .then((held) => {
            if (held) warm();
        })
        .catch(() => undefined);
    return stop;
}
