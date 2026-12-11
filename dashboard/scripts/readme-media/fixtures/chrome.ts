/**
 * What the frame around every screen asks for, answered once for all scenes:
 * who is online, what people look like, whether mail arrived.
 */

import { CREW, TEAM, VIEWER } from "./people";
import { NO_PROFILE_STYLE, type ProfileStyle } from "@polaris/core";
import type { ActionFixture, ApiFixture, SceneContext } from "../runtime/scene";

/** Online, away, or offline: enough variety for the dots to read as real. */
const PRESENCE: Record<string, "online" | "idle" | "offline"> = {
    [VIEWER.id]: "online",
    [TEAM.ana.id]: "online",
    [TEAM.sam.id]: "offline",
    [TEAM.lena.id]: "idle",
    [TEAM.kenji.id]: "online",
    [TEAM.priya.id]: "online",
    [CREW.mateo.id]: "online",
    [CREW.grace.id]: "online",
    [CREW.omar.id]: "idle",
    [CREW.yuki.id]: "online"
};

/** What some of them chose their profile to look like: the decorations, plates
 *  and name colours Polaris ships, the way a real team mixes them. */
const STYLES: Record<string, Partial<ProfileStyle>> = {
    [VIEWER.id]: { decoration: "aurora" },
    [TEAM.ana.id]: { decoration: "cat", nameplate: "rose", nameStyle: "rose" },
    [TEAM.kenji.id]: { decoration: "headphones", nameStyle: "tide" },
    [TEAM.priya.id]: { decoration: "flowers" },
    [CREW.grace.id]: { decoration: "crown", nameStyle: "gold" },
    [CREW.yuki.id]: { decoration: "orbit" }
};

export function chromeActions(): Record<string, ActionFixture> {
    return {
        presenceNowAction: () => ({
            held: { choice: "online", until: null },
            status: { text: "", until: null }
        }),
        // Chat asks whether any conversation is locked; nobody here locked one.
        lockStateAction: () => ({ hasCode: false, hideLocked: false, unlockMinutes: 5, codeLength: null }),
        // The composer's slash commands from installed apps: none installed here.
        appCommandsAction: () => [],
        // A conversation opened is marked read; nothing to remember.
        markChannelsReadAction: () => ({}),
        // The task panel's "hand to an agent": this account starts none.
        agentHandoffChoicesAction: () => ({ allowed: false, repos: [], agents: [], sources: [] }),
        // A call's games: none offered here.
        callGames: () => ({ ok: true, seat: "", games: [] }),
        // A direct conversation's vanishing-message rules: none set.
        directRulesAction: () => ({ rules: null }),
        // The reader's Chat settings: the defaults (`DEFAULT_CHAT_PREFERENCES`).
        chatPreferencesAction: () => ({ captionPosition: "above" }),
        // Nobody new is waiting to be let into a conversation.
        messageRequestCountAction: () => ({ count: 0 }),
        // Nobody is sharing where they are.
        liveSharesAction: () => ({ shares: [] }),
        // A space with no moderation rules of its own.
        spaceModerationAction: () => ({ policy: null }),
        // No game left a DNS record behind.
        gameDnsLeftoversAction: () => null,
        // Settings' update panel: no changelog to show, security fixes as shipped.
        updateChangelogAction: () => null,
        securityUpdatePolicyAction: () => ({
            policy: {
                critical: "immediate",
                high: "immediate",
                medium: "quiet",
                low: "quiet",
                times: {},
                riskAccepted: null
            },
            quietHour: 4
        })
    };
}

/** The counts the scene's chrome was drawn with, which the shell asks for again
 *  whenever the live channel says something moved. */
export const shellUnread = { chat: 0, mail: 0 };

export function chromeApi(ctx: SceneContext): Record<string, ApiFixture> {
    return {
        // A label the page's catalogs lack: nothing more to fetch for it.
        "GET /api/i18n/rescue": () => ({ locale: ctx.locale, messages: {} }),
        // The soundboard's sound search: reachable.
        "GET /api/chat/myinstants/status": () => ({ online: true }),
        // This account has not set up end-to-end encryption yet.
        "POST /api/e2ee/keys": () => ({ userId: VIEWER.id, accountKey: null, adopted: false }),
        "GET /api/chat/unread": () => ({
            messages: shellUnread.chat,
            conversations: shellUnread.chat ? 2 : 0
        }),
        "GET /api/mail/unread": () => ({
            messages: shellUnread.mail,
            mailboxes: shellUnread.mail ? 1 : 0
        }),
        "POST /api/presence": ({ body }) => {
            const ids = ((body as { ids?: string[] } | null)?.ids ?? []).filter(
                (one) => one in PRESENCE
            );
            return {
                people: Object.fromEntries(
                    ids.map((one) => [
                        one,
                        { status: PRESENCE[one], note: "", inCall: null, activity: [] }
                    ])
                )
            };
        },
        "POST /api/profile/styles": ({ body }) => ({
            people: Object.fromEntries(
                ((body as { ids?: string[] } | null)?.ids ?? [])
                    .filter((one) => one in STYLES)
                    .map((one) => [one, { ...NO_PROFILE_STYLE, ...STYLES[one] }])
            ),
            names: {},
            nicknames: {},
            cleared: [],
            at: new Date(ctx.now).toISOString()
        }),
        // Everybody here may open everybody's photo: they share a space.
        "POST /api/avatar/access": ({ body }) => ({
            allowed: (body as { ids?: string[] } | null)?.ids ?? []
        }),
        // Nobody here wears a name tag.
        "POST /api/profile/name-tags": () => ({ tags: {} }),
        "GET /api/mail/arrivals": () => ({
            cursor: new Date(ctx.now).toISOString(),
            named: [],
            more: 0
        }),
        // Polar's model picker: no order of its own, nothing picked lately.
        "GET /api/polar/picker": () => ({ order: [], recent: [] }),
        // A Polar chat's subagents: none running.
        "GET /api/polar/threads/:id/subagents": () => ({ subagents: [] })
    };
}
