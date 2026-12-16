/**
 * The gates a file must pass before it may enter a conversation, asked before a
 * byte is read - shared by the route that takes the bytes and the one that is
 * asked whether they are needed at all, so the second can never be a way around
 * what the first refuses.
 */

import { can } from "@polaris/auth";
import { readerWords } from "@/lib/i18n/reader-words";
import { rulesForChannel } from "@/lib/chat/rules";
import { ChatAccessError, requirePostable } from "@/lib/chat/access";

/** A refusal, as the route answers it. */
export interface GateRefusal {
    readonly error: string;
    readonly status: number;
}

/**
 * Whether this person may put files in this conversation.
 *
 * @returns the largest file it takes, in MiB, or the refusal to answer with.
 */
export async function uploadGate(
    userId: string,
    channelId: string
): Promise<{ readonly maxAttachmentMib: number } | GateRefusal> {
    try {
        await requirePostable({ id: userId }, channelId);
    } catch (caught) {
        if (caught instanceof ChatAccessError) {
            return { error: caught.textIn((await readerWords("chat")).locale), status: 403 };
        }
        throw caught;
    }

    // This account's standing, then the instance's rules for this kind of
    // conversation.
    if (!(await can(userId, "chat.attach"))) {
        return { error: (await readerWords("chat"))("errors.noFilesAllowed"), status: 403 };
    }
    const rules = await rulesForChannel(channelId);
    if (rules.maxAttachments === 0) {
        return { error: (await readerWords("chat"))("errors.noFilesHere"), status: 400 };
    }
    return { maxAttachmentMib: rules.maxAttachmentMib };
}

/** Whether the gate said no. */
export function refused(
    answer: { readonly maxAttachmentMib: number } | GateRefusal
): answer is GateRefusal {
    return "error" in answer;
}
