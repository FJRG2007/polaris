/**
 * The Chat app's administrator settings, one screen per subject: what is
 * allowed in a conversation and the end-to-end encryption test, files sent from Drive, chat inside organizations,
 * link safety, and where calls run. Each is its own page under Polaris apps >
 * Chat > Settings, listed in the app's own rail (`adminAppSubapp`). The caller
 * has already checked that the reader is an administrator.
 */

import { allChatRules } from "@/lib/chat/rules";
import { ChatRulesView } from "./chat-rules-view";
import { CallServerView } from "./call-server-view";
import { OrgChatView } from "./org-chat-view";
import { orgChatOffered } from "@/lib/chat/isolation";
import { driveShare } from "@/lib/chat/drive-share";
import { DriveShareView } from "./drive-share-view";
import { linkSafetyOverview } from "@/lib/chat/link-safety";
import { LinkSafetyView } from "./link-safety-view";
import { DirectRulesView } from "./direct-rules-view";
import { ModerationPolicyView } from "./moderation-policy-view";
import { moderationPolicy } from "@/lib/chat/moderation-policy";
import { deleteChatLineShown, dmRuleMode, startingRules } from "@/lib/chat/vanish";
import { directThreadsAllowed } from "@/lib/chat/dm-threads";
import { pilotOverview } from "@/lib/chat/e2ee/pilot";
import { ChatE2eePilotCard } from "./e2ee-pilot-card";

/** The screens, by the path segment after `settings` ("" is the first). */
export const CHAT_ADMIN_SCREENS = ["", "files", "organizations", "links", "calls"] as const;
export type ChatAdminScreen = (typeof CHAT_ADMIN_SCREENS)[number];

export function isChatAdminScreen(value: string): value is ChatAdminScreen {
    return (CHAT_ADMIN_SCREENS as readonly string[]).includes(value);
}

/** One screen's settings, reading only what that screen draws. */
export async function ChatAdminSettings({ screen }: { screen: ChatAdminScreen }) {
    return (
        // A column of settings and nothing wide: a limit of three words in a track
        // the width of the screen is the whole reason the old page looked wrong.
        <div className="flex w-full max-w-2xl flex-col">
            {screen === "" ? <ChatRulesView initial={await allChatRules()} /> : null}
            {screen === "" ? (
                <DirectRulesView
                    mode={await dmRuleMode()}
                    line={await deleteChatLineShown()}
                    threads={await directThreadsAllowed()}
                    starting={await startingRules()}
                />
            ) : null}
            {screen === "" ? <ModerationPolicyView initial={await moderationPolicy()} /> : null}
            {/* The end-to-end encryption test; goes once it is on for every chat. */}
            {screen === "" ? (
                <div className="mt-8">
                    <ChatE2eePilotCard overview={await pilotOverview()} />
                </div>
            ) : null}
            {screen === "files" ? <DriveShareView how={await driveShare()} /> : null}
            {screen === "organizations" ? <OrgChatView offered={await orgChatOffered()} /> : null}
            {screen === "links" ? <LinkSafetyView initial={await linkSafetyOverview()} /> : null}
            {screen === "calls" ? <CallServerView /> : null}
        </div>
    );
}
