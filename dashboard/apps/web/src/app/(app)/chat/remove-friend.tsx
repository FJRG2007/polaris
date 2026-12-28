"use client";

/**
 * Removing a friend from wherever their name is in Chat.
 *
 * The conversation list and every person's menu offered Block and Report, and
 * the lighter of the three - no longer being friends - was only on the Friends
 * screen and the profile page. It is asked first, in the app's own dialog,
 * because it takes away what they could see of you and a slip on a menu row is
 * easy. The rail is asked again afterwards so every menu stops offering it.
 */

import { useCallback, useState } from "react";
import { runAction } from "@/lib/run-action";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { removeFriendAction } from "@/app/(app)/account/privacy/actions";

export interface FriendToRemove {
    readonly id: string;
    readonly name: string;
}

/**
 * The ask and the element that draws it. Mount the element outside any menu: a
 * menu closes on the item that opens the dialog, and a dialog mounted inside it
 * goes with it.
 */
export function useRemoveFriend(
    onError: (message: string) => void,
    /** Reads the chat lists again once they are gone. The caller's, rather than
     *  read here: a name's menu is drawn under every line of a conversation, and
     *  each one reading the chat state redrew them all on every change to it
     *  (BUG-0235). */
    refresh: () => void
): [(person: FriendToRemove) => Promise<void>, React.ReactNode, boolean] {
    const t = useTranslations("chat");
    const [confirm, element] = useConfirm();
    const [busy, setBusy] = useState(false);

    const removeNow = useCallback(
        async (person: FriendToRemove): Promise<void> => {
            setBusy(true);
            const result = await runAction(() => removeFriendAction(person.id), onError);
            setBusy(false);
            if (!result) return;
            if (result.error) {
                onError(result.error);
                return;
            }
            refresh();
        },
        [onError, refresh]
    );

    const ask = useCallback(
        async (person: FriendToRemove): Promise<void> => {
            await confirm({
                title: t("removeFriend.title", { name: person.name }),
                description: t("removeFriend.description"),
                confirmLabel: t("removeFriend.confirm"),
                pendingLabel: t("removeFriend.confirm"),
                danger: true,
                run: () => removeNow(person)
            });
        },
        [confirm, removeNow, t]
    );

    return [ask, element, busy];
}
