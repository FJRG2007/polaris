/**
 * What an open notice's "Open ..." button names: the record its link lands on.
 *
 * Worked out from the link rather than stored, so every notice already on the
 * bell gets a button that says where it goes ("Open task", "Open server")
 * instead of a bare "Open" - and a producer that fixes its link gets the right
 * word with it. The first pattern that matches wins, so the specific record
 * comes before the list it sits in.
 *
 * These are core's own screens. An installed app names its own in
 * `polaris.integrations.opens` (`appNoticeOpens`), asked only when none of these
 * matched, so an app can never relabel a core screen.
 */

import { appNoticeOpens } from "@/lib/apps/app-integrations";

export const NOTICE_TARGET_KINDS = [
    "task",
    "tasks",
    "project",
    "server",
    "servers",
    "gameServer",
    "meeting",
    "conversation",
    "space",
    "message",
    "mailServer",
    "mail",
    "chat",
    "run",
    "automation",
    "automations",
    "webhook",
    "webhooks",
    "files",
    "alarm",
    "service",
    "monitor",
    "ups",
    "sessions",
    "security",
    "connections",
    "organization",
    "account",
    "user",
    "domains",
    "storage",
    "updates",
    "app",
    "integrations",
    "issue",
    "analytics",
    "backup",
    "home",
    "link",
    "page"
] as const;

export type NoticeTargetKind = (typeof NOTICE_TARGET_KINDS)[number];

const RULES: ReadonlyArray<readonly [RegExp, NoticeTargetKind]> = [
    [/^\/tasks\/t\/[^/?#]+/, "task"],
    [/^\/tasks(?:[/?#]|$)/, "tasks"],
    [/^\/apps\/deploy\/[^/?#]+/, "project"],
    [/^\/apps\/servers\/(?:security|insights)(?:[/?#]|$)/, "servers"],
    [/^\/apps\/servers\/[^/?#]+/, "server"],
    [/^\/apps\/servers(?:[/?#]|$)/, "servers"],
    [/^\/apps\/backups(?:[/?#]|$)/, "backup"],
    [/^\/game-servers\/[^/?#]+/, "gameServer"],
    [/^\/chat\/meetings\/[^/?#]+/, "meeting"],
    [/^\/chat\/c\/[^/?#]+\/[^/?#]+/, "message"],
    [/^\/chat\/c\/[^/?#]+/, "conversation"],
    [/^\/chat\/s\/[^/?#]+/, "space"],
    [/^\/chat(?:[/?#]|$)/, "chat"],
    [/^\/polar\/(?:settings\/)?code-review\/runs(?:\/[^/?#]+|\?(?:[^#]*&)?run=)/, "run"],
    [/^\/polar(?:[/?#]|$)/, "conversation"],
    [/^\/mail-server\/[^/?#]+/, "mailServer"],
    [/^\/mail(?:[/?#]|$)/, "mail"],
    [/^\/automations\/(?:runs\/[^/?#]+|code-review\/runs(?:\/[^/?#]+|\?(?:[^#]*&)?run=))/, "run"],
    [/^\/automations\/webhooks\?(?:[^#]*&)?webhook=/, "webhook"],
    [/^\/automations\/webhooks(?:[/?#]|$)/, "webhooks"],
    [/^\/automations\/(?!code-review)[^/?#]+/, "automation"],
    [/^\/automations(?:[/?#]|$)/, "automations"],
    [/^\/(?:drive|d|f)(?:[/?#]|$)/, "files"],
    [/^\/watch\/[^#]*\?(?:[^#]*&)?alarm=/, "alarm"],
    [/^\/watch\/server\/[^/?#]+/, "server"],
    [/^\/watch\/service\/[^/?#]+/, "service"],
    [/^\/watch(?:[/?#]|$)/, "monitor"],
    [/^\/places\/ups\/[^/?#]+/, "ups"],
    [/^\/account\/sessions(?:[/?#]|$)/, "sessions"],
    [/^\/account\/security(?:[/?#]|$)/, "security"],
    [/^\/account\/connections(?:[/?#]|$)/, "connections"],
    [/^\/account\/organizations(?:[/?#]|$)/, "organization"],
    [/^\/account(?:[/?#]|$)/, "account"],
    [/^\/admin\/users\/[^/?#]+/, "user"],
    [/^\/admin\/domains(?:[/?#]|$)/, "domains"],
    [/^\/admin\/storage(?:[/?#]|$)/, "storage"],
    [/^\/admin\/updates(?:[/?#]|$)/, "updates"],
    [/^\/admin\/apps\/[^/?#]+/, "app"],
    [/^\/admin\/integrations(?:[/?#]|$)/, "integrations"],
    [/^\/telemetry\/[^/?#]+\/issues\/[^/?#]+/, "issue"],
    [/^\/analytics(?:[/?#]|$)/, "analytics"],
    [/^\/home(?:[/?#]|$)/, "home"]
];

/** The record a notice's link opens, for the label on its "Open" button. */
export function noticeTargetKind(href: string): NoticeTargetKind {
    if (!href.startsWith("/") || href.startsWith("//")) return "link";
    for (const [pattern, kind] of RULES) if (pattern.test(href)) return kind;
    return "page";
}

/**
 * The words on a notice's "Open ..." button: core's own for its screens, the
 * installed app's for one of its pages, a bare "Open page" for anything else.
 */
export function noticeOpenLabel(
    href: string,
    t: (key: `notice.open.${NoticeTargetKind}`) => string
): string {
    const kind = noticeTargetKind(href);
    return (kind === "page" ? appNoticeOpens(href) : null) ?? t(`notice.open.${kind}`);
}

/**
 * A notice's link as something safe to put on a button: a path inside Polaris,
 * or an http(s) address that opens in a new tab. Anything else - a
 * protocol-relative or `javascript:` link - is no link at all.
 */
export function safeNoticeHref(
    href: string | null | undefined
): { href: string; external: boolean } | null {
    if (!href) return null;
    if (href.startsWith("/") && !href.startsWith("//")) return { href, external: false };
    try {
        const url = new URL(href);
        return url.protocol === "https:" || url.protocol === "http:"
            ? { href: url.toString(), external: true }
            : null;
    } catch {
        return null;
    }
}
