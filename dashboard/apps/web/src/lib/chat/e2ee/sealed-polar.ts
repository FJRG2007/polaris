/**
 * Polar in a sealed conversation (docs/chat-e2ee-mls.md, "Server-run
 * members"): it neither opens nor answers anything there (BUG-0079).
 *
 * It used to, where a person had added it as a member: its own MLS device
 * opened the question and the conversation before it, and the model provider
 * read them. That is the sealed text leaving its members' devices, which is
 * what sealing promises never happens, so every way in now refuses before any
 * device is opened (`apps-off.ts` holds the rule for the rest of Chat). Only
 * "Cancel" under a change it offered before still works, because it reads
 * nothing: Polar's device seals the cancelled sentence over its own offer.
 *
 * Server-only.
 */

import { sealedChatServed } from "./flag";
import * as polar from "@/lib/chat/polar-mention";
import { withServiceDevice } from "./service-device";
import { polarAdded } from "@/lib/chat/service-members";
import { encodeSealedContent } from "./sealed-chat";
import type { DoneCall } from "@/lib/chat/polar-calls";
import { updateAgentMessage } from "@/lib/chat/agent-message";

export interface SealedQuestion {
    readonly channelId: string;
    readonly messageId: string;
    readonly authorId: string;
    readonly parentId: string | null;
    readonly replyToId: string | null;
}

/** A sealed message that asks Polar: never answered, so never opened. */
export async function answerSealedPolar(_question: SealedQuestion): Promise<string | null> {
    return null;
}

/** "Try again" under one of Polar's earlier sealed answers: answered as gone, with nothing opened. */
export async function retrySealedPolar(_question: SealedQuestion, _answerId: string): Promise<string | null> {
    return null;
}

/** "Approve" under a change Polar offered sealed before: nothing runs and nothing is opened; answered as gone. */
export async function approveSealedPolar(
    _question: SealedQuestion,
    _answerId: string,
    _run: () => Promise<readonly DoneCall[] | null>
): Promise<boolean> {
    return false;
}

/**
 * "Cancel" under a change Polar offered in its sealed answer `answerId`: the
 * answer becomes `text`, sealed by Polar's device, and its buttons come off.
 * Where Polar can no longer seal there, only the buttons come off: nothing
 * runs either way.
 */
export async function cancelSealedPolar(channelId: string, answerId: string, text: string): Promise<void> {
    if (sealedChatServed() && (await polarAdded(channelId))) {
        await withServiceDevice("polar", channelId, async (device) => {
            await device.ensureGroup(channelId);
            await device.editSealed(channelId, answerId, encodeSealedContent({ body: text }));
        }).catch((error: unknown) => console.error("chat: Polar could not seal a cancelled change:", error));
    }
    await updateAgentMessage({ messageId: answerId, channelId, agent: polar.POLAR_AGENT, components: [], edited: false });
}
