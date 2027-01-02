/**
 * What Polaris can tell you about, and how it is allowed to reach you.
 *
 * One catalog of events, shared by the code that raises them, the settings
 * page that lists them, and the dispatcher that routes them - so an event is
 * described in exactly one place and nothing can raise an alert nobody can
 * turn off or find.
 *
 * A rule is per event and additive: an event can go nowhere, to the bell, to
 * mail, or to any number of destinations at once. Nothing selected means muted,
 * which is a deliberate choice rather than a broken configuration - except for
 * the events marked `critical`, which always reach the bell, because an account
 * that quietly muted its own break-in alert is not a setting anyone wants.
 */

import { hookAppEvent } from "../automation-app-events";
import { z } from "zod";
import { toE164 } from "../phone.js";
import { alertMinLevelSchema } from "./alert-filters.js";

/** How an alert can travel. `inapp` and `email` are built in; the other two
 *  need a destination the account added. */
export const NOTIFICATION_DELIVERY_KINDS = ["inapp", "email", "webhook", "sms"] as const;

export type NotificationDeliveryKind = (typeof NOTIFICATION_DELIVERY_KINDS)[number];

/** The kinds a destination row can be. Mail and the bell need no destination. */
export const NOTIFICATION_DESTINATION_KINDS = ["webhook", "sms"] as const;

export type NotificationDestinationKind = (typeof NOTIFICATION_DESTINATION_KINDS)[number];

/**
 * How a webhook body is shaped. Discord, Slack and Microsoft Teams each want their
 * own JSON; Telegram is its Bot API's `sendMessage`, addressed by a URL that carries
 * the bot token and the chat. `generic` posts the raw event, which is what a script
 * or a bridge of your own wants. `auto` picks by hostname when the destination is
 * added.
 */
export const WEBHOOK_FORMATS = ["discord", "slack", "teams", "telegram", "generic"] as const;

export type WebhookFormat = (typeof WEBHOOK_FORMATS)[number];

export const WEBHOOK_FORMAT_LABEL: Record<WebhookFormat, string> = {
    discord: "Discord",
    slack: "Slack",
    teams: "Microsoft Teams",
    telegram: "Telegram",
    generic: "Raw JSON"
};

/** Telegram's Bot API host. */
const TELEGRAM_HOST = "api.telegram.org";

/**
 * A Telegram destination read out of the URL it was given as:
 * `https://api.telegram.org/bot<token>/sendMessage?chat_id=<chat>`. Null when the
 * URL is not that shape. `endpoint` is the method URL without the query, which is
 * where the message is posted, with the chat in the body.
 */
export function telegramTarget(url: string): { endpoint: string; chatId: string } | null {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== TELEGRAM_HOST)
        return null;
    if (!/^\/bot\d+:[A-Za-z0-9_-]+\/sendMessage$/.test(parsed.pathname)) return null;
    const chatId = parsed.searchParams.get("chat_id")?.trim() ?? "";
    if (!/^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/.test(chatId)) return null;
    return { endpoint: `https://${TELEGRAM_HOST}${parsed.pathname}`, chatId };
}

/** True when a URL points at Telegram at all, whatever its shape. */
function isTelegram(url: string): boolean {
    try {
        return new URL(url).hostname.toLowerCase() === TELEGRAM_HOST;
    } catch {
        return false;
    }
}

/** The sentence for a Telegram URL that is not the one shape it can be. */
export const TELEGRAM_URL_HINT =
    "For Telegram, paste https://api.telegram.org/bot<token>/sendMessage?chat_id=<chat id>";

/** A Telegram URL must name the bot and the chat; any other URL passes. */
export function webhookUrlProblem(url: string): string | null {
    return isTelegram(url) && !telegramTarget(url) ? TELEGRAM_URL_HINT : null;
}

/**
 * The groups the settings page renders events under that are Polaris's own. An
 * installed app adds its own beside them (`registerAppNotificationKinds`), so
 * the whole list is `notificationGroups()`.
 */
export const NOTIFICATION_GROUPS = [
    "deploy",
    "watch",
    "tasks",
    "security",
    "drive",
    // UPS and NAS alerts, which are core's own; the Places app files its kinds here too.
    "places",
    "mail",
    "network",
    "chat",
    "people",
    // Polar's own alerts and its agent sessions' (they run in Polar Code).
    "polar",
    "alerts",
    // Kinds an installed app declared in its manifest (`registerAppNotificationKinds`).
    "apps",
    "system"
] as const;

/** One of core's own groups. */
export type CoreNotificationGroup = (typeof NOTIFICATION_GROUPS)[number];

/** A group's id: one of core's own, or one an installed app registered. */
export type NotificationGroup = CoreNotificationGroup | (string & {});

export const NOTIFICATION_GROUP_LABEL: Record<CoreNotificationGroup, string> = {
    deploy: "Deploy",
    watch: "Watch",
    tasks: "Tasks",
    security: "Security",
    drive: "Drive",
    places: "Places",
    mail: "Mail",
    network: "Network",
    chat: "Chat",
    people: "People",
    polar: "Polar",
    alerts: "Alerts",
    apps: "Apps",
    system: "Polaris"
};

/** Styling severity, mirrored by the in-app row and the webhook color. */
export type NotificationLevel = "info" | "success" | "warning" | "danger";

/** One thing Polaris can tell you about. */
export interface NotificationEventInfo {
    id: string;
    group: NotificationGroup;
    label: string;
    /**
     * The label and description in other languages, for a kind an installed app
     * declared (`notificationEventWords`). Core's own are translated where they
     * are drawn, from the dashboard's catalogs.
     */
    words?: Readonly<Record<string, { readonly label: string; readonly description: string }>>;
    /** One line under the label on the settings row. */
    description: string;
    level: NotificationLevel;
    /**
     * The page an alert of this kind opens: where the reader acts on it, as a
     * route pattern ("/tasks/t/[taskId]"). A call site fills the brackets in
     * its own `href`; one that gives none falls back to this when it names no
     * item, so no alert ever opens on nothing.
     */
    target: string;
    /** Always reaches the bell, whatever the rule says. */
    critical?: boolean;
    /**
     * The page the alert links to does not show what it says - an automation's
     * own message points at the automation, whose editor never prints it - so
     * having that page open is no reason to mark it read on arrival.
     */
    unreadWhenViewing?: boolean;
    /**
     * Never reaches the bell, whatever the rule says: the screen it is about
     * already carries it. An update waiting is shown on the Apps list and in
     * Settings, so a bell row as well was the same news twice. Mail and
     * webhooks still follow the account's rule.
     */
    offBell?: boolean;
    /** Where the rule starts before anyone changes it. */
    defaults: { inapp: boolean; email: boolean };
}

export const NOTIFICATION_EVENTS: readonly NotificationEventInfo[] = [
    {
        id: "deploy.failed",
        group: "deploy",
        label: "Deploy failed",
        description: "A build or deploy of a service or database did not come up.",
        level: "danger",
        target: "/apps/deploy/[projectId]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "deploy.succeeded",
        group: "deploy",
        label: "Deploy succeeded",
        description: "A service or database finished deploying and is serving.",
        level: "success",
        target: "/apps/deploy/[projectId]",
        defaults: { inapp: false, email: false }
    },
    {
        id: "service.crashing",
        group: "deploy",
        label: "A service keeps stopping",
        description: "A service or database went down several times in a row, or did not start again.",
        level: "danger",
        target: "/apps/deploy/[projectId]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "service.steady",
        group: "deploy",
        label: "A service holds again",
        description: "A service or database that kept stopping has stayed up for ten minutes.",
        level: "success",
        target: "/apps/deploy/[projectId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "cron.failed",
        group: "deploy",
        label: "A scheduled job failed",
        description: "A service's scheduled command failed on its last try, or ran out of time.",
        level: "danger",
        target: "/apps/deploy/[projectId]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "runners.failed",
        group: "deploy",
        label: "A workflow failed",
        description: "A workflow failed on the default branch of a repository your runners serve.",
        level: "danger",
        target: "/apps/runners",
        defaults: { inapp: true, email: true }
    },
    {
        id: "runners.recovered",
        group: "deploy",
        label: "A workflow recovered",
        description: "A workflow that was failing on the default branch passes again.",
        level: "success",
        target: "/apps/runners",
        defaults: { inapp: true, email: false }
    },
    {
        id: "runners.yourRunFailed",
        group: "deploy",
        label: "Your run failed",
        description: "A workflow run you started did not succeed.",
        level: "danger",
        target: "/apps/runners",
        defaults: { inapp: true, email: true }
    },
    {
        id: "runners.approval",
        group: "deploy",
        label: "A run waits for approval",
        description: "A workflow run is held until somebody approves it.",
        level: "warning",
        target: "/apps/runners",
        defaults: { inapp: true, email: true }
    },
    {
        id: "runners.unavailable",
        group: "deploy",
        label: "A side of your CI is unavailable",
        description: "GitHub's machines stop serving jobs, or a run is stuck on runners that are offline.",
        level: "warning",
        target: "/apps/runners",
        defaults: { inapp: true, email: true }
    },
    {
        id: "deploy.weekly",
        group: "deploy",
        label: "Your services' week",
        description: "On Mondays, last week's deploys and what went wrong. Not sent for a quiet week.",
        level: "info",
        target: "/apps/deploy",
        defaults: { inapp: true, email: false }
    },
    {
        id: "deploy.registry",
        group: "deploy",
        label: "A registry login needs you",
        description: "A container registry refused a saved login, or its token is about to expire.",
        level: "warning",
        target: "/apps/deploy/registries",
        defaults: { inapp: true, email: true }
    },
    {
        id: "deploy.secrets",
        group: "deploy",
        label: "A secret manager needs you",
        description: "A variable group could not get its values from where they are kept.",
        level: "warning",
        target: "/apps/deploy",
        defaults: { inapp: true, email: true }
    },
    {
        id: "deploy.automation.failed",
        group: "deploy",
        label: "A project automation failed",
        description: "One of a project's automations stopped on an action that did not work.",
        level: "danger",
        target: "/apps/deploy/[projectId]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "deploy.automation.notice",
        group: "deploy",
        label: "A project automation told you something",
        description: "A step in one of a project's automations asked to let you know.",
        level: "info",
        target: "/apps/deploy/[projectId]",
        // On: nobody writes "tell me" into an automation hoping not to be told.
        unreadWhenViewing: true,
        defaults: { inapp: true, email: false }
    },
    {
        id: "domain.down",
        group: "deploy",
        label: "A domain stopped serving",
        description: "A domain pointed at one of your services stopped answering.",
        level: "danger",
        target: "/admin/domains",
        // Mail on by default, and deliberately so: this one is noticed by whoever is
        // looking at the site, and the owner is usually not.
        defaults: { inapp: true, email: true }
    },
    {
        id: "domain.up",
        group: "deploy",
        label: "A domain started serving again",
        description: "A domain that had stopped answering is reachable again.",
        level: "success",
        target: "/admin/domains",
        defaults: { inapp: true, email: false }
    },
    {
        id: "volume.down",
        group: "deploy",
        label: "A service lost its NAS volumes",
        description:
            "The storage a service keeps its volumes on stopped answering, and Polaris could not reconnect it.",
        level: "danger",
        target: "/apps/deploy/[projectId]",
        // Mail on, like a domain that stopped serving: the service keeps running,
        // so nothing on screen turns red, and the first to notice is its users.
        defaults: { inapp: true, email: true }
    },
    {
        id: "volume.up",
        group: "deploy",
        label: "A service has its NAS volumes back",
        description:
            "A service's volumes answer again, or Polaris reconnected them and restarted it.",
        level: "success",
        target: "/apps/deploy/[projectId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "billing.budget",
        group: "deploy",
        label: "An organization's budget is running out",
        description:
            "What an organization you run spent this month reached 80% of its budget, or went past it.",
        level: "warning",
        target: "/account/organizations/[slug]/billing",
        // Mail on: whoever set a budget wants to hear about it before the month
        // is over, and the bell is not where anybody watches spending.
        defaults: { inapp: true, email: true }
    },
    {
        id: "tasks.assigned",
        group: "tasks",
        label: "Assigned a task",
        description: "Somebody put a task in your name, or a rule did.",
        level: "info",
        target: "/tasks/t/[taskId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "tasks.shared",
        group: "tasks",
        label: "A task sent to you",
        description: "Somebody sent you a task to look at.",
        level: "info",
        target: "/tasks/t/[taskId]",
        // Mail is on by default here alone among the task events: a person chose
        // to send this to you, so it should reach you off the app as well.
        defaults: { inapp: true, email: true }
    },
    {
        id: "tasks.comment",
        group: "tasks",
        label: "Comment on your work",
        description: "A comment on a task you are assigned to or watching.",
        level: "info",
        target: "/tasks/t/[taskId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "tasks.mentioned",
        group: "tasks",
        label: "Mentioned by name",
        description: "Somebody wrote your name into a task, a comment or a page.",
        level: "info",
        target: "/tasks/t/[taskId]",
        // Being named is a direct address rather than activity on something you
        // follow, so it reaches you off the app the way a shared task does.
        defaults: { inapp: true, email: true }
    },
    {
        id: "tasks.due",
        group: "tasks",
        label: "Task reminder",
        description: "A reminder you set on a task, and work falling due today.",
        level: "warning",
        target: "/tasks/t/[taskId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "watch.alarm",
        group: "watch",
        label: "Alarm fired",
        description: "A watched service, domain or resource breached its condition.",
        level: "danger",
        target: "/watch/[kind]/[id]",
        defaults: { inapp: true, email: true }
    },
    // Uptime monitors (Watch > Monitors).
    {
        id: "watch.monitorDown",
        group: "watch",
        label: "Monitor down",
        description: "Something Polaris monitors stopped answering as expected.",
        level: "danger",
        target: "/watch/monitors/[id]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "watch.monitorUp",
        group: "watch",
        label: "Monitor recovered",
        description: "A monitor that was reported down answers again.",
        level: "success",
        target: "/watch/monitors/[id]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "watch.certExpiring",
        group: "watch",
        label: "Certificate expiring",
        description: "A monitored TLS certificate is within its warning window.",
        level: "warning",
        target: "/watch/monitors/[id]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "telemetry.assigned",
        group: "watch",
        label: "Issue assigned to you",
        description: "Somebody handed you an error to look into in Telemetry.",
        level: "info",
        target: "/telemetry/[project]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "telemetry.newIssue",
        group: "watch",
        label: "New issue in Telemetry",
        description: "An alert rule saw a fault a project had never reported before.",
        level: "warning",
        target: "/telemetry/[project]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "telemetry.issueSpike",
        group: "watch",
        label: "Issue happening often",
        description: "An alert rule saw a fault reported more times than it allows.",
        level: "danger",
        target: "/telemetry/[project]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "telemetry.regression",
        group: "watch",
        label: "Resolved issue came back",
        description: "An alert rule saw a fault marked resolved happen again.",
        level: "warning",
        target: "/telemetry/[project]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "telemetry.metricLimit",
        group: "watch",
        label: "Metric past its limit",
        description: "A number one of your applications counts went past the limit set on its chart.",
        level: "warning",
        target: "/telemetry/[project]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "watch.ok",
        group: "watch",
        label: "Alarm cleared",
        description: "A watched target came back within its condition.",
        level: "success",
        target: "/watch/[kind]/[id]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "analytics.traffic",
        group: "watch",
        label: "Traffic spike or drop",
        description: "A site you follow in Analytics passed the visitor count you set.",
        level: "info",
        target: "/analytics",
        defaults: { inapp: true, email: false }
    },
    {
        id: "analytics.digest",
        group: "watch",
        label: "Analytics summary",
        description: "A site's visitors and views for the week or month you chose.",
        level: "info",
        target: "/analytics",
        defaults: { inapp: true, email: false }
    },
    {
        id: "domain.security",
        group: "security",
        label: "A domain's security got worse",
        description:
            "A daily check found a domain you manage open to spoofing, about to expire, or newly misconfigured.",
        level: "warning",
        target: "/admin/domains/security",
        // Mail on: the whole point is that nobody is looking at the domain when it
        // changes, and the bell is only seen by whoever opens Polaris.
        defaults: { inapp: true, email: true }
    },
    {
        id: "security.vulnerability",
        group: "security",
        label: "A serious vulnerability in a running image",
        description:
            "A scan found a new critical or high vulnerability in an image one of your servers runs.",
        level: "danger",
        target: "/apps/servers/security",
        // The bell only: each finding rings once, on the scan that first finds it.
        defaults: { inapp: true, email: false }
    },
    {
        id: "security.updates",
        group: "security",
        label: "A server's security updates",
        description:
            "Polaris turned automatic security updates on for a server, or a server needs a restart to finish them.",
        level: "warning",
        target: "/apps/servers/security",
        defaults: { inapp: true, email: false }
    },
    {
        id: "security.firewall",
        group: "security",
        label: "A server without a firewall",
        description:
            "A server has no firewall on, and the review of what turning it on would close waits on you.",
        level: "warning",
        target: "/apps/servers/security",
        defaults: { inapp: true, email: false }
    },
    {
        id: "security.ssh",
        group: "security",
        label: "A server that takes passwords",
        description:
            "A server still lets anyone try a password over SSH, and turning that off waits on you.",
        level: "warning",
        target: "/apps/servers/security",
        defaults: { inapp: true, email: false }
    },
    {
        id: "account.signin",
        group: "security",
        label: "Sign-in waiting for approval",
        description: "Someone signed in to your account and needs approving.",
        level: "warning",
        target: "/account/sessions",
        critical: true,
        defaults: { inapp: true, email: true }
    },
    {
        id: "account.recovery",
        group: "security",
        label: "Someone locked out of their account",
        description: "A request to reset a password is waiting for a decision.",
        level: "warning",
        target: "/admin/users/[id]/security",
        critical: true,
        defaults: { inapp: true, email: true }
    },
    {
        id: "account.guest-network.joined",
        group: "security",
        label: "Your account joined a guest network",
        description: "A device was let on a guest network with your account.",
        level: "info",
        target: "/account/sessions",
        defaults: { inapp: true, email: false }
    },
    {
        id: "account.session.opened",
        group: "security",
        label: "A session was opened",
        description: "Your account was signed in to, and from where.",
        level: "info",
        target: "/account/sessions",
        // The bell rather than mail: on an account used daily this fires every
        // morning, and an alert that arrives that often stops being read.
        defaults: { inapp: true, email: false }
    },
    {
        id: "account.session.closed",
        group: "security",
        label: "A session ended",
        description: "A device was signed out, by you or by something else.",
        level: "info",
        target: "/account/sessions",
        defaults: { inapp: true, email: false }
    },
    {
        id: "account.session.compromised",
        group: "security",
        label: "A session was used by somebody else",
        description:
            "A session of yours was used from a device or an address it is not tied to, and was ended.",
        // The most serious thing an account can be told about itself: somebody
        // was holding a session that was not theirs. It goes everywhere it can
        // and it is not something an account is allowed to switch off quietly.
        level: "danger",
        target: "/account/sessions",
        critical: true,
        defaults: { inapp: true, email: true }
    },
    {
        id: "account.session.sharedDevice",
        group: "security",
        label: "A device you share was reported lost",
        description:
            "Someone else signed in on a device you also use reported it lost, and you were signed out there.",
        // The account did nothing, and a session it may still be relying on is
        // gone: it is told why, and never by whom.
        level: "warning",
        target: "/account/sessions",
        critical: true,
        defaults: { inapp: true, email: true }
    },
    // Declared here and not by Places' manifest: an app's kind is never critical,
    // and a smoke alarm at night must not wait for quiet hours to end.
    {
        id: "security.hazardAlarm",
        group: "security",
        label: "A safety sensor went off",
        description:
            "Smoke, carbon monoxide, gas or a water leak. Reaches you during quiet hours.",
        level: "danger",
        target: "/places/devices",
        critical: true,
        defaults: { inapp: true, email: true }
    },
    {
        id: "org.member.deviceLost",
        group: "security",
        label: "A member reported a lost device",
        description:
            "A member of an organization you run reported a device lost. Review the keys and secrets they can reach.",
        level: "warning",
        target: "/account/organizations/[slug]/people",
        defaults: { inapp: true, email: true }
    },
    {
        id: "admin.safety.case",
        group: "system",
        label: "Something needs an administrator",
        description:
            "An account locked itself down, or somebody reported a person or a message. Only reaches administrators.",
        // An account shutting itself down means its owner believes somebody else
        // is in it. Whatever else an administrator has muted, they hear this.
        level: "warning",
        target: "/admin/safety",
        critical: true,
        defaults: { inapp: true, email: true }
    },
    {
        id: "admin.change.approval",
        group: "security",
        label: "A change needs a second administrator",
        description:
            "Another administrator asked for a change that needs your approval, or answered one of yours. Only reaches administrators.",
        level: "warning",
        target: "/admin/security",
        critical: true,
        defaults: { inapp: true, email: true }
    },
    {
        id: "account.link.suggested",
        group: "security",
        label: "Linking an account you already have",
        description:
            "Your address belongs to a service Polaris can sign you in with, and linking it would prove the address and give you a way in that is not a password.",
        // A suggestion, not a problem. It is raised once, when the account is
        // created, and goes away the moment it is acted on or dismissed - so
        // mailing it as well would be mailing somebody about something they are
        // about to see anyway.
        level: "info",
        target: "/account/connections",
        defaults: { inapp: true, email: false }
    },
    {
        id: "account.friend",
        group: "people",
        // One entry for both halves of the same exchange: being asked, and
        // being answered. Somebody who wants to know about one wants to know
        // about the other, and two switches for one thing is two switches to
        // get wrong.
        label: "Friend requests",
        description: "Somebody asked to be added, or answered a request you sent.",
        level: "info",
        target: "/account/friends",
        defaults: { inapp: true, email: false }
    },
    {
        id: "chat.callMissed",
        group: "chat",
        label: "Missed calls",
        description: "Somebody called you and nobody picked it up.",
        // A missed call is not an error, and it is not nothing either: it is the
        // one thing in Chat that is worth finding out about after the fact,
        // which is why it is the only thing in Chat that reaches the bell at all.
        level: "warning",
        target: "/chat/c/[channelId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "chat.groupInvite",
        group: "chat",
        label: "Group invitations",
        description: "Somebody asked you to join a group they could not add you to.",
        // Somebody's own "who can add me to groups" turned an add into a
        // question, and a question nobody hears about is a refusal by another
        // name - so it reaches the bell, quietly.
        level: "info",
        target: "/chat/c/[channelId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "chat.joinRequest",
        group: "chat",
        label: "Requests to join a space",
        description: "Somebody asked to join a space you run that asks before letting people in.",
        // The space asks first, so somebody is waiting on an answer only the
        // people who run it can give; a queue nobody hears about is a door
        // that never opens.
        level: "info",
        target: "/chat/s/[spaceId]/requests",
        defaults: { inapp: true, email: false }
    },
    {
        id: "chat.reminder",
        group: "chat",
        label: "Message reminders",
        description: "A reminder you set on a message came due.",
        // Asked for by the reader, at a time they chose: it is the point of the
        // feature that it reaches them, so it is on the bell by default.
        level: "info",
        target: "/chat/c/[channelId]/[messageId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "account.orgInvite",
        group: "people",
        // Both halves again, and for the same reason: whoever sent it wants to
        // know it was accepted as much as the person asked wants to know it is
        // there.
        label: "Organization invitations",
        description: "You were invited to an organization, or somebody accepted yours.",
        level: "info",
        target: "/account/organizations",
        // Mail as well, unlike a friend request: nothing happens until this one
        // is answered, and an invitation that expires unseen in a bell nobody
        // opened is an invitation that was never sent.
        defaults: { inapp: true, email: true }
    },
    {
        id: "account.transfer",
        group: "people",
        label: "Ownership transfers",
        description: "Somebody offered to hand you something, or answered your offer.",
        level: "info",
        target: "/account/organizations",
        // Mailed like an invitation: nothing moves until it is answered, and the
        // offer lapses after a day.
        defaults: { inapp: true, email: true }
    },
    {
        id: "account.security",
        group: "security",
        label: "Account security changed",
        description: "A password, a second factor, a passkey, a key or a sign-in rule changed.",
        level: "warning",
        target: "/account/security",
        // Critical, and mailed by default: this is the alert that tells somebody
        // their account is being taken over, and it is the first thing whoever
        // took it would otherwise turn off.
        critical: true,
        defaults: { inapp: true, email: true }
    },
    {
        id: "account.connection.expired",
        group: "security",
        label: "A connected account stopped working",
        description:
            "A token you linked ran out or was withdrawn, and what it was doing has stopped.",
        level: "danger",
        target: "/account/connections",
        // Mailed by default, and for the same reason the key expiry is: nobody
        // watches the bell for a thing that has not happened yet, and the first
        // sign otherwise is a deploy failing at the clone for a reason that
        // reads like anything but an expired token.
        defaults: { inapp: true, email: true }
    },
    {
        id: "account.connection.scopes",
        group: "security",
        label: "A connected account needs authorizing again",
        description:
            "Polaris now asks a service for more than it did when you linked your account, and it cannot use the new part until you approve it.",
        // Not danger: nothing has broken and nothing has been taken away. What is
        // waiting is a consent only the account's owner can give.
        level: "warning",
        target: "/account/connections",
        // The bell is enough. Nothing stops working while this is outstanding, so
        // mailing it would be mailing somebody about a feature they may not use.
        defaults: { inapp: true, email: false }
    },
    {
        id: "account.aiKey.expiring",
        group: "security",
        label: "An AI provider key is about to expire",
        description: "A key you gave an end date runs out within the week.",
        level: "warning",
        target: "/polar/settings/providers",
        // Mail on by default: the whole point of setting the date is being told
        // before the day it stops working, and nobody watches the bell for that.
        defaults: { inapp: true, email: true }
    },
    {
        id: "account.aiKey.expired",
        group: "security",
        label: "An AI provider key expired",
        description: "A key reached its end date and is no longer used by anything.",
        level: "danger",
        target: "/polar/settings/providers",
        defaults: { inapp: true, email: true }
    },
    {
        id: "drive.dropPoint.received",
        group: "drive",
        label: "Something arrived at a drop point",
        description: "A file or a piece of text was sent to one of your drop points.",
        level: "info",
        target: "/drive/drop-points/[id]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "scan.detection",
        group: "drive",
        label: "Malware in an upload",
        description: "A file sent to one of your drop points was flagged.",
        level: "danger",
        target: "/drive/drop-points/[id]",
        critical: true,
        defaults: { inapp: true, email: true }
    },
    {
        id: "scan.error",
        group: "drive",
        label: "Upload could not be scanned",
        description: "The scanner did not finish. The file was kept.",
        level: "info",
        target: "/drive/drop-points/[id]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "firewall.page-load",
        group: "deploy",
        label: "A page loads something new",
        description:
            "Pages of a service you watch started loading a script, or talking to a site, that they did not before.",
        level: "warning",
        target: "/firewall/protections",
        defaults: { inapp: true, email: false }
    },
    {
        id: "server.space",
        group: "deploy",
        label: "A server is running out of room",
        description:
            "Polaris freed everything nothing was using and the disk is still nearly full.",
        level: "warning",
        target: "/apps/servers/[serverId]",
        // On, and it means it. By the time this is raised the automatic
        // housekeeping has already run and not been enough, so what is left is
        // data only a person can decide about - and the next thing that happens
        // is a deploy or a recording failing.
        defaults: { inapp: true, email: true }
    },
    {
        id: "server.disk-health",
        group: "deploy",
        label: "A disk is failing",
        description:
            "A server's disk reported errors, the system logged failing reads, or a filesystem went read-only. Back up and replace the disk.",
        level: "danger",
        target: "/apps/servers/[serverId]",
        // On, by email too: a disk that is failing is the notice that has to
        // arrive before the machine stops, and nobody is looking at the screen.
        defaults: { inapp: true, email: true }
    },
    {
        id: "server.overload",
        group: "deploy",
        label: "A service nearly took a server down",
        description:
            "Polaris held back or restarted a service that was using up a server's memory or processor.",
        level: "warning",
        target: "/apps/servers/[serverId]",
        // On: the server is still up because of it, but the service has a leak or
        // a runaway query that will come back until somebody looks.
        defaults: { inapp: true, email: true }
    },
    {
        id: "server.failover",
        group: "deploy",
        label: "A service moved to its standby server",
        description:
            "A server stopped answering, and Polaris started its services on their standby server.",
        level: "warning",
        target: "/apps/deploy",
        // On: the service is up, but a server is down and somebody has to look at it.
        defaults: { inapp: true, email: true }
    },
    {
        id: "backups.protected",
        group: "deploy",
        label: "Polaris set up a backup",
        description: "Polaris started copying its own data, or a database it runs, every day.",
        level: "info",
        target: "/apps/backups",
        defaults: { inapp: true, email: false }
    },
    {
        id: "backups.historyLate",
        group: "deploy",
        label: "A database's history stopped being copied",
        description:
            "The record of changes that rebuilds a database at any moment has not reached its other machine for an hour.",
        level: "warning",
        target: "/apps/deploy",
        // On: the database is fine, but losing its server now would lose what was not copied.
        defaults: { inapp: true, email: true }
    },
    {
        id: "server.anomaly",
        group: "deploy",
        label: "A server is behaving unusually",
        description: "A server's CPU, memory, disk or traffic moved far from what it usually is.",
        level: "warning",
        target: "/apps/servers/insights",
        // In the bell only: an unusual hour is worth a look, not a mail, and a
        // busy machine can have several of them in a day.
        defaults: { inapp: true, email: false }
    },
    {
        id: "server.forecast",
        group: "deploy",
        label: "A server's disk will fill soon",
        description: "At the rate it has been growing, a server's disk fills within two weeks.",
        level: "warning",
        target: "/apps/servers/insights",
        defaults: { inapp: true, email: false }
    },
    {
        id: "ups.onBattery",
        group: "places",
        label: "The power went out",
        description: "A UPS is running on its battery.",
        level: "danger",
        target: "/places/ups/[upsId]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "ups.online",
        group: "places",
        label: "The power is back",
        description: "A UPS that was on battery runs from the mains again.",
        level: "success",
        target: "/places/ups/[upsId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "ups.lowBattery",
        group: "places",
        label: "A UPS battery is nearly empty",
        description:
            "A UPS on battery is about to run out, and the machines it protects may be shut down.",
        level: "danger",
        target: "/places/ups/[upsId]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "ups.test",
        group: "places",
        label: "A UPS battery test finished",
        description: "The result of a battery self-test.",
        level: "info",
        target: "/places/ups/[upsId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "ups.replaceBattery",
        group: "places",
        label: "A UPS battery needs replacing",
        description: "A UPS reports that its battery is worn out.",
        level: "warning",
        target: "/places/ups/[upsId]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "ups.shutdownFailed",
        group: "places",
        label: "A machine did not shut down",
        description: "A UPS ran low and Polaris could not power off a machine it protects.",
        level: "danger",
        target: "/places/ups/[upsId]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "ups.shutdown",
        group: "places",
        label: "A UPS is shutting machines down",
        description: "The battery ran low and the protected machines are being shut down.",
        level: "danger",
        target: "/places/ups/[upsId]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "ups.overload",
        group: "places",
        label: "A UPS is overloaded",
        description: "A UPS is asked for more power than it can give.",
        level: "danger",
        target: "/places/ups/[upsId]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "ups.commLost",
        group: "places",
        label: "A UPS stopped answering",
        description: "Polaris cannot read a UPS any more.",
        level: "warning",
        target: "/places/ups/[upsId]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "ups.commRestored",
        group: "places",
        label: "A UPS answers again",
        description: "A UPS that had stopped answering can be read again.",
        level: "success",
        target: "/places/ups/[upsId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "ups.powerIssue",
        group: "places",
        label: "A UPS corrected the power",
        description: "A UPS is trimming or boosting the voltage, on bypass, calibrating or off.",
        level: "warning",
        target: "/places/ups/[upsId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "ups.report",
        group: "places",
        label: "A UPS report is ready",
        description: "A scheduled UPS report was saved to your drive.",
        level: "info",
        target: "/drive",
        defaults: { inapp: true, email: false }
    },
    {
        id: "mailserver.inbound",
        group: "mail",
        label: "Mail matched a rule",
        description: "A message arrived at a mail server you run and matched one of its rules.",
        level: "info",
        target: "/mail-server/[id]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "mailserver.attention",
        group: "mail",
        label: "A mail server needs attention",
        description: "A mail server you run stopped answering, or answers again.",
        level: "warning",
        target: "/mail-server/[id]",
        defaults: { inapp: true, email: true }
    },
    {
        id: "mail.account.refused",
        group: "mail",
        label: "A mailbox stopped accepting its password",
        description:
            "A mailbox you connected refused its password or authorization, and Polaris paused checking it until you update it.",
        level: "warning",
        target: "/mail/settings/accounts",
        // Said once per refusal, not once per check: the mailbox stays paused
        // until its owner fixes it, and the notice in Mail says the rest.
        defaults: { inapp: true, email: false }
    },
    {
        id: "mail.message.bounced",
        group: "mail",
        label: "A message you sent did not arrive",
        description:
            "A delivery report came back about something you sent, saying it never reached the address it was for.",
        level: "warning",
        target: "/mail/t/[threadId]",
        // On, and it means it. A bounce arrives as an ordinary message from a
        // mail system, with a subject nobody reads, filed next to a newsletter -
        // so the ordinary outcome of one is that nobody notices, and the sender
        // goes on believing the message arrived.
        defaults: { inapp: true, email: false }
    },
    {
        id: "mail.message.unsent",
        group: "mail",
        label: "A message could not be sent",
        description:
            "The outgoing server refused a message for good, or refused it for some of the people it was for.",
        level: "warning",
        target: "/mail/drafts",
        // On. Said once, when Polaris gives up rather than on every attempt:
        // past this point the message sits in Drafts waiting for a person.
        defaults: { inapp: true, email: false }
    },
    {
        id: "mail.message.uncopied",
        group: "mail",
        label: "Sent messages are not being copied to Sent",
        description:
            "Your mail is going out, but the mail server would not keep a copy of it in your Sent folder.",
        level: "warning",
        target: "/mail/settings/accounts",
        // On, and said at most once a day per mailbox: what is missing is the
        // reader's own record of what they sent, and nothing else would ever
        // tell them - they would find out by looking for a message they know
        // they wrote.
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.router",
        group: "network",
        label: "Network needs attention",
        description: "Something outside Polaris is stopping your services being reached.",
        level: "warning",
        target: "/admin/domains",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.address",
        group: "network",
        label: "An address stopped answering",
        description: "One of the addresses this Polaris is reachable at went down, or came back.",
        level: "warning",
        target: "/admin/domains",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.internetDown",
        group: "network",
        label: "The internet goes down",
        description: "Polaris lost its connection, or the DNS server stopped answering.",
        level: "warning",
        target: "/router/connectivity",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.internetBack",
        group: "network",
        label: "The internet comes back",
        description: "The connection works again, with how long it was gone.",
        level: "success",
        target: "/router/connectivity",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.publicIp",
        group: "network",
        label: "Your public IP changes",
        description: "The address your connection has on the internet changed.",
        level: "warning",
        target: "/router/connectivity",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.unreachable",
        group: "network",
        label: "Polaris is unreachable from outside",
        description: "The public name no longer points at your connection.",
        level: "warning",
        target: "/admin/domains/remote-access",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.starlinkOffline",
        group: "network",
        label: "The Starlink dish goes offline",
        description: "Polaris can no longer reach the dish it was watching.",
        level: "warning",
        target: "/router/equipment",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.starlinkObstruction",
        group: "network",
        label: "The Starlink dish is blocked",
        description: "Something has been blocking part of the dish's view of the sky.",
        level: "warning",
        target: "/router/equipment",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.starlinkOutage",
        group: "network",
        label: "The Starlink dish records an outage",
        description: "The dish lost the satellites for a minute or more, with the cause it gives.",
        level: "warning",
        target: "/router/equipment",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.speedSlow",
        group: "network",
        label: "The connection gets slow",
        description: "Speed tests keep coming out well below what the line usually gives.",
        level: "warning",
        target: "/router/connectivity",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.speedBack",
        group: "network",
        label: "The connection's speed recovers",
        description: "Speed tests are back to what the line usually gives.",
        level: "success",
        target: "/router/connectivity",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.routerLineDown",
        group: "network",
        label: "A router's internet line goes down",
        description: "A line stayed down for several checks in a row.",
        level: "warning",
        target: "/router/connectivity",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.routerLineUp",
        group: "network",
        label: "A router's internet line comes back",
        description: "The line works again, with how long it was down.",
        level: "success",
        target: "/router/connectivity",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.routerApOffline",
        group: "network",
        label: "An access point goes offline",
        description: "An access point stopped answering for several checks in a row.",
        level: "warning",
        target: "/router/equipment",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.routerApOnline",
        group: "network",
        label: "An access point comes back",
        description: "The access point answers again, with how long it was gone.",
        level: "success",
        target: "/router/equipment",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.routerRebooted",
        group: "network",
        label: "A router restarts",
        description: "The router started again since the last check.",
        level: "warning",
        target: "/router/equipment",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.routerApRebooted",
        group: "network",
        label: "An access point restarts",
        description: "An access point started again since the last check.",
        level: "warning",
        target: "/router/equipment",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.routerNewDevice",
        group: "network",
        label: "A new device joins a network",
        description:
            "A device never seen on a network connects. Chosen per network in Router; on for trusted networks, off for guest and IoT.",
        level: "info",
        target: "/router/clients",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.routerApplyFailed",
        group: "network",
        label: "A router refuses a change",
        description: "A change saved from Router was not applied, with the reason the router gave.",
        level: "warning",
        target: "/router/equipment",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.routerLinesFound",
        group: "network",
        label: "A router has a second internet line",
        description:
            "A second line was found and Polaris set up the failover by itself: which line is primary and which takes over.",
        level: "info",
        target: "/router/equipment",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.routerRecommendation",
        group: "network",
        label: "Router finds something important to fix",
        description:
            "A new high-severity recommendation, such as a router open to the internet. Told once.",
        level: "warning",
        target: "/router",
        defaults: { inapp: true, email: false }
    },
    {
        id: "network.routerUnreachable",
        group: "network",
        label: "A router stops answering",
        description: "Polaris cannot reach a router or controller it manages.",
        level: "warning",
        target: "/router/equipment",
        defaults: { inapp: true, email: false }
    },
    {
        id: "year.recap",
        group: "system",
        label: "Your year in review is ready",
        description: "Once a year, when your recap can be watched.",
        level: "info",
        target: "/year",
        defaults: { inapp: true, email: false }
    },
    {
        id: "integration.attention",
        group: "system",
        label: "An integration needs attention",
        description: "A service somebody tried to connect an account of refused the authorization.",
        level: "warning",
        target: "/admin/integrations",
        // Mail on by default: the person who hit this cannot fix it and the
        // operator is not watching the bell of a service nobody could connect.
        defaults: { inapp: true, email: true }
    },
    {
        id: "storage.unreachable",
        group: "system",
        label: "Upload storage is not reachable",
        description:
            "The storage files are saved to stopped answering, so new uploads are kept on this server. Only reaches administrators.",
        // On, mail included: from this moment every upload lands somewhere the
        // operator did not choose, and nothing else would ever say so.
        level: "warning",
        target: "/admin/storage",
        defaults: { inapp: true, email: true }
    },
    {
        id: "storage.moved",
        group: "system",
        label: "Storage moved to a new address",
        description:
            "A NAS took a new address on the local network and Polaris found it and follows it. Only reaches administrators.",
        // Info, but with mail: the fix that stops it happening again is a
        // reservation in the router, which only a person can make.
        level: "info",
        target: "/admin/storage",
        defaults: { inapp: true, email: true }
    },
    {
        id: "storage.nasAlert",
        group: "places",
        label: "A UniFi NAS needs attention",
        description:
            "A storage pool lost its protection or is nearly full, a disk is failing or running hot, or a backup failed or did not run.",
        level: "warning",
        target: "/admin/storage",
        defaults: { inapp: true, email: true }
    },
    {
        id: "automations.message",
        group: "system",
        label: "Message from an automation",
        description: "A Notify step in one of your automations sent you a message.",
        level: "info",
        target: "/automations/[id]",
        unreadWhenViewing: true,
        defaults: { inapp: true, email: false }
    },
    {
        id: "system.update",
        group: "system",
        label: "Update available",
        description: "A new Polaris build is published and ready to install.",
        level: "info",
        target: "/admin/updates",
        offBell: true,
        defaults: { inapp: false, email: true }
    },
    {
        id: "agent.waiting",
        group: "polar",
        label: "An agent needs you",
        description:
            "A session stopped on a question or a permission prompt and is waiting for an answer.",
        level: "warning",
        target: "/polar",
        // On the bell and not in the mail: running an agent in the background is
        // the whole reason to want this, and a question asked twice in an hour
        // is two emails nobody wanted.
        defaults: { inapp: true, email: false }
    },
    {
        // The failure keeps the original id, so a rule somebody already saved for
        // "a background run finished" goes on applying to the half that needs one.
        id: "agent.run",
        group: "polar",
        label: "A background run failed",
        description: "An agent run started by a trigger or from Polaris failed.",
        level: "danger",
        target: "/polar/code-review/runs",
        defaults: { inapp: true, email: false }
    },
    {
        id: "agent.run.succeeded",
        group: "polar",
        label: "A background run succeeded",
        description:
            "An agent run started by a trigger or from Polaris finished without a problem.",
        level: "success",
        target: "/polar/code-review/runs",
        // Off: a trigger fires on every pull request, and a bell row for each one
        // that went fine is noise. The run is still listed under Agents.
        defaults: { inapp: false, email: false }
    },
    {
        id: "agent.ended",
        group: "polar",
        label: "A session ended on its own",
        description:
            "A session failed, stopped reporting, or its agent exited without anybody pressing Stop.",
        level: "warning",
        target: "/polar",
        defaults: { inapp: true, email: false }
    },
    {
        id: "agent.approval",
        group: "polar",
        label: "An agent asks for approval",
        description:
            "A session wants to run something and can be allowed or denied from the notification on your devices.",
        level: "warning",
        target: "/polar",
        // The prompt itself goes to devices only: the session's "needs you" notice
        // is the one on the bell, so this switch decides the Allow/Deny push.
        defaults: { inapp: true, email: false }
    },
    {
        id: "agent.ci.failed",
        group: "polar",
        label: "Checks failed on a session's pull request",
        description: "A check on the pull request a session opened finished with a failure.",
        level: "danger",
        target: "/polar",
        defaults: { inapp: true, email: false }
    },
    {
        id: "agent.pr.ready",
        group: "polar",
        label: "A session's pull request is ready",
        description: "A session's pull request was opened or marked ready for review.",
        level: "info",
        target: "/polar",
        defaults: { inapp: true, email: false }
    },
    {
        id: "agent.pr.merged",
        group: "polar",
        label: "A session's pull request was merged",
        description: "The pull request a session opened was merged.",
        level: "success",
        target: "/polar",
        defaults: { inapp: true, email: false }
    },
    {
        id: "agent.schedule",
        group: "polar",
        label: "A scheduled task finished",
        description:
            "The turn one of your scheduled tasks asked for finished, or the task could not run.",
        level: "info",
        target: "/polar/scheduled",
        defaults: { inapp: true, email: false }
    },
    {
        id: "agent.work",
        group: "polar",
        label: "A session's work could not be pushed",
        description:
            "A session ended with commits or changes Polaris could not push, so it kept them for you.",
        level: "danger",
        target: "/polar",
        // Mailed: until somebody pushes or discards it, that work exists in one
        // container and nowhere else.
        defaults: { inapp: true, email: true }
    },
    {
        id: "webhook.disabled",
        group: "system",
        label: "A webhook was switched off",
        description:
            "One of your webhooks failed five deliveries in a row, so Polaris stopped sending to it.",
        level: "warning",
        target: "/automations/webhooks",
        // Mailed by default: whatever reads that endpoint has stopped hearing
        // from Polaris, and nothing else will say so.
        defaults: { inapp: true, email: true }
    },
    {
        id: "system.updated",
        group: "system",
        label: "Update installed on its own",
        description: "A scheduled or automatic update ran, and how it went.",
        level: "success",
        target: "/admin/updates",
        defaults: { inapp: true, email: true }
    },
    {
        id: "apps.update",
        group: "system",
        label: "An app has an update",
        description: "A newer release of an installed app is published, and what changed.",
        level: "info",
        target: "/admin/apps/[appId]",
        // In the bell: an app's update is announced once per release, and the
        // one that waits on a person (new permissions, automatic updates off)
        // is the reason to have it at all.
        defaults: { inapp: true, email: false }
    },
    {
        id: "apps.updated",
        group: "system",
        label: "An app updated on its own",
        description: "An app took its newest release by itself, or went back when it failed.",
        level: "success",
        target: "/admin/apps/[appId]",
        defaults: { inapp: true, email: false }
    },
    {
        id: "instance.announcement",
        group: "system",
        label: "Announcement from your administrator",
        description:
            "A message an administrator of this instance sent to you or a group you are in.",
        level: "info",
        target: "/home",
        defaults: { inapp: true, email: false }
    },
    {
        id: "instance.announcement.critical",
        group: "system",
        label: "Critical announcement",
        description:
            "An urgent message from an administrator, such as an outage. Always reaches the bell.",
        level: "danger",
        target: "/home",
        // Critical by the administrator's choice: it is the one way to reach
        // everybody about an outage, so quiet hours and a muted rule do not hold it.
        critical: true,
        defaults: { inapp: true, email: true }
    },
    {
        id: "polar.chatReady",
        group: "polar",
        label: "Polar finished while you were away",
        description: "A Polar answer finished, stopped or needs you while you were elsewhere.",
        // Only the bell: the person was in Polaris a moment ago, and an answer
        // they walked away from is not worth a mail.
        level: "info",
        target: "/polar",
        defaults: { inapp: true, email: false }
    },
    {
        id: "polar.keyBudget",
        group: "polar",
        label: "An AI key or app is near its limit",
        description: "A provider key or an app reached 80% of a cap set on it.",
        // A warning at most: the router already steps over a capped key, so
        // nothing has failed; what is left to decide is whether to raise it.
        level: "warning",
        target: "/polar/settings/providers",
        defaults: { inapp: true, email: false }
    },
    // Alerts other systems post to an automation's alert address (lib/alerts). One event per
    // severity, so each can be muted or scheduled on its own; only urgent
    // breaks through quiet hours and do not disturb.
    {
        id: "alerts.min",
        group: "alerts",
        label: "Alerts: minimum",
        description: "An alert posted at the lowest severity. Kept on the bell, silently.",
        level: "info",
        target: "/automations",
        defaults: { inapp: true, email: false }
    },
    {
        id: "alerts.low",
        group: "alerts",
        label: "Alerts: low",
        description: "An alert posted at low severity.",
        level: "info",
        target: "/automations",
        defaults: { inapp: true, email: false }
    },
    {
        id: "alerts.default",
        group: "alerts",
        label: "Alerts: normal",
        description: "An alert posted at the normal severity.",
        level: "info",
        target: "/automations",
        defaults: { inapp: true, email: false }
    },
    {
        id: "alerts.high",
        group: "alerts",
        label: "Alerts: high",
        description: "An alert posted at high severity.",
        level: "warning",
        target: "/automations",
        defaults: { inapp: true, email: false }
    },
    {
        id: "alerts.urgent",
        group: "alerts",
        label: "Alerts: urgent",
        description: "An urgent alert. Reaches you through quiet hours.",
        level: "danger",
        target: "/automations",
        critical: true,
        defaults: { inapp: true, email: false }
    }
] as const;

const EVENT_BY_ID = new Map(NOTIFICATION_EVENTS.map((event) => [event.id, event]));

/**
 * Kinds of alert an installed app declares in its manifest, registered when the
 * manifest is read (docs/addons-delivery.md): an app never edits the list
 * above, which stays the built-in default. By default each is `<app id>.<kind>`,
 * filed under the "apps" group with the app's name, and goes when the app does -
 * an alert of a withdrawn kind is refused like any undeclared one.
 *
 * An app that brings a whole notifications section of its own (its
 * `polaris.integrations`, see `AppNotificationKindOptions.own`) keeps its kinds
 * in its own group, under the names it gave them, in every language it wrote.
 */
export interface AppNotificationKindDefinition {
    /** `<app id>.<kind>`, or `<namespace>.<kind>` for an app that registers its own (`own`). */
    readonly id: string;
    readonly label: string;
    readonly description: string;
    readonly level: NotificationLevel;
    /** The page it opens; must be one of the app's own (`/x/<id>` or `/<id>`, or what `own` says). */
    readonly target: string;
    readonly defaults?: { readonly inapp: boolean; readonly email: boolean };
    /** With `own`: the group it is filed under, one of its namespaces. */
    readonly group?: string;
    /** With `own`: the label and description in other languages. */
    readonly words?: Readonly<
        Record<string, { readonly label: string; readonly description: string }>
    >;
    /** The page it links to does not show what it says (see `NotificationEventInfo`). */
    readonly unreadWhenViewing?: boolean;
}

/** A group an app brings for its own kinds, shown beside core's. */
export interface AppNotificationGroupDefinition {
    readonly id: string;
    readonly label: string;
    /** The label in other languages. */
    readonly words?: Readonly<Record<string, string>>;
    /** The group it is listed after; before "apps" when absent or unknown. */
    readonly after?: string;
}

export interface AppNotificationKindOptions {
    /**
     * Which registration this is. Each source replaces and retains its own
     * kinds only, so the published catalog's and the loaded bundles' never wipe
     * each other. "catalog" when absent.
     */
    readonly source?: string;
    /**
     * Keep each kind's own group and label instead of filing it under "apps"
     * with the app's name in front: an app's own notifications section.
     */
    readonly own?: {
        /** What its kinds' ids and groups may start with besides its id: the top
         *  segments of the routes it serves, for an app whose id is not the name its pages go by. */
        readonly namespaces: readonly string[];
        /** Whether a page is one of its own: `/x/<app>/...` or a route under its id when absent. */
        readonly ownsTarget?: (target: string) => boolean;
        readonly groups?: readonly AppNotificationGroupDefinition[];
    };
}

type RegisteredKind = NotificationEventInfo & { readonly app: string; readonly source: string };

interface RegisteredGroup {
    readonly id: string;
    readonly app: string;
    readonly source: string;
    readonly label: string;
    readonly words: Readonly<Record<string, string>>;
    readonly after?: string;
}

const kindRegistry = ((globalThis as Record<symbol, unknown>)[
    Symbol.for("polaris.notifications.app-kinds")
] ??= new Map()) as Map<string, RegisteredKind>;

const groupRegistry = ((globalThis as Record<symbol, unknown>)[
    Symbol.for("polaris.notifications.app-groups")
] ??= new Map()) as Map<string, RegisteredGroup>;

/** What an alert kind's id looks like: `<namespace>.<kind>` (`server.space`, `ups.onBattery`, `<app>.sync-failed`). */
const KIND_ID = /^[a-z][a-z0-9-]{1,47}\.[a-z][a-zA-Z0-9.-]{0,63}$/;
/** What a group's id looks like. */
const GROUP_ID = /^[a-z][a-z0-9-]{1,47}$/;
const LEVELS: readonly NotificationLevel[] = ["info", "success", "warning", "danger"];
/** Core's groups no app may keep its kinds in as its own: Polaris's, and the shared ones. */
const RESERVED_GROUPS: ReadonlySet<string> = new Set(["security", "alerts", "apps", "system"]);
const CORE_GROUPS: ReadonlySet<string> = new Set(NOTIFICATION_GROUPS);

/** Whether `value` is a non-empty text of at most `max` characters. */
const textOf =
    (max: number) =>
    (value: unknown): value is string =>
        typeof value === "string" && value.trim().length > 0 && value.length <= max;

/** The entries of an app's per-language words that are a language tag and a valid value, at most 16. */
function cleanWords<T>(
    words: Readonly<Record<string, T>> | undefined,
    valid: (value: T) => boolean
): Record<string, T> {
    const out: Record<string, T> = {};
    for (const [locale, value] of Object.entries(words ?? {}).slice(0, 16)) {
        if (/^[a-z]{2}(-[A-Z]{2})?$/.test(locale) && valid(value)) out[locale] = value;
    }
    return out;
}

/** Register (or replace) the kinds an app declares; one outside its id, a built-in id or a page not its own is left out. */
export function registerAppNotificationKinds(
    app: string,
    appName: string,
    definitions: readonly AppNotificationKindDefinition[],
    options: AppNotificationKindOptions = {}
): void {
    const source = options.source ?? "catalog";
    for (const [id, kind] of kindRegistry)
        if (kind.app === app && kind.source === source) kindRegistry.delete(id);
    for (const [id, group] of groupRegistry)
        if (group.app === app && group.source === source) groupRegistry.delete(id);
    const own = options.own;
    const namespaces = new Set([app, ...(own?.namespaces ?? [])]);
    for (const group of (own?.groups ?? []).slice(0, 4)) {
        if (!GROUP_ID.test(group.id) || !namespaces.has(group.id) || CORE_GROUPS.has(group.id))
            continue;
        if (groupRegistry.has(group.id) || !textOf(40)(group.label)) continue;
        groupRegistry.set(group.id, {
            id: group.id,
            app,
            source,
            label: group.label,
            words: cleanWords(group.words, textOf(40)),
            ...(group.after && GROUP_ID.test(group.after) ? { after: group.after } : {})
        });
    }
    for (const definition of definitions.slice(0, 32)) {
        if (!KIND_ID.test(definition.id) || !namespaces.has(definition.id.split(".")[0]!)) continue;
        if (EVENT_BY_ID.has(definition.id) || !LEVELS.includes(definition.level)) continue;
        const taken = kindRegistry.get(definition.id);
        if (taken && taken.app !== app) continue;
        const target = definition.target;
        const ownsTarget = own?.ownsTarget
            ? own.ownsTarget(target)
            : target === `/x/${app}` ||
              target.startsWith(`/x/${app}/`) ||
              target === `/${app}` ||
              target.startsWith(`/${app}/`);
        if (!ownsTarget) continue;
        // Its own group only when it is one of its namespaces and a group exists there.
        const wanted = own ? definition.group : undefined;
        const group =
            wanted &&
            namespaces.has(wanted) &&
            !RESERVED_GROUPS.has(wanted) &&
            (CORE_GROUPS.has(wanted) || groupRegistry.get(wanted)?.app === app)
                ? wanted
                : null;
        const words = group
            ? cleanWords(
                  definition.words,
                  (value) => textOf(160)(value?.label) && textOf(300)(value?.description)
              )
            : {};
        kindRegistry.set(definition.id, {
            id: definition.id,
            app,
            source,
            group: group ?? "apps",
            label: (group ? definition.label : `${appName}: ${definition.label}`).slice(0, 160),
            description: definition.description.slice(0, 300),
            ...(Object.keys(words).length > 0 ? { words } : {}),
            level: definition.level,
            target,
            ...(definition.unreadWhenViewing ? { unreadWhenViewing: true } : {}),
            // Never critical: only Polaris's own alerts break through do not disturb.
            defaults: definition.defaults ?? { inapp: true, email: false }
        });
    }
}

/** Forget every app's kinds registered from `source` except those of `keep`. */
export function retainAppNotificationKinds(keep: Iterable<string>, source = "catalog"): void {
    const kept = new Set(keep);
    for (const [id, kind] of kindRegistry)
        if (kind.source === source && !kept.has(kind.app)) kindRegistry.delete(id);
    for (const [id, group] of groupRegistry)
        if (group.source === source && !kept.has(group.app)) groupRegistry.delete(id);
}

/**
 * Every group, in the order the settings page lists them: core's, with each
 * group an installed app registered after the one it names, else before "apps".
 */
export function notificationGroups(): readonly NotificationGroup[] {
    if (groupRegistry.size === 0) return NOTIFICATION_GROUPS;
    const groups: string[] = [...NOTIFICATION_GROUPS];
    let pending = [...groupRegistry.values()].sort((left, right) =>
        left.id.localeCompare(right.id)
    );
    while (pending.length > 0) {
        // One that follows another app's group waits for it; a cycle goes before "apps".
        const ready = pending.filter(
            (group) =>
                !group.after || groups.includes(group.after) || !groupRegistry.has(group.after)
        );
        const batch = ready.length > 0 ? ready : pending;
        for (const group of batch) {
            const at = group.after ? groups.indexOf(group.after) : -1;
            groups.splice(at === -1 ? groups.indexOf("apps") : at + 1, 0, group.id);
        }
        pending = pending.filter((group) => !batch.includes(group));
    }
    return groups;
}

/** Whether a group is core's or one an installed app registered now. */
export function isNotificationGroup(id: string): boolean {
    return CORE_GROUPS.has(id) || groupRegistry.has(id);
}

/** The groups of apps delivered by the published catalog, which kept their kinds in "apps" before they had their own. */
export function catalogAppGroups(): string[] {
    return [...groupRegistry.values()]
        .filter((group) => group.source === "catalog")
        .map((group) => group.id);
}

/** The app that registered a group, or null for one of core's (or none). */
export function notificationGroupApp(id: string): string | null {
    return groupRegistry.get(id)?.app ?? null;
}

/** The entry for `locale`, else for its language, else none. */
function wordIn<T>(words: Readonly<Record<string, T>> | undefined, locale: string): T | undefined {
    if (!words) return undefined;
    const language = locale.split("-")[0];
    const near = Object.keys(words).find((key) => key.split("-")[0] === language);
    return words[locale] ?? (near ? words[near] : undefined);
}

/** A group's name in `locale`: an app's in the words it gave, core's in English (translated where drawn). */
export function notificationGroupLabel(id: string, locale = "en-US"): string {
    const registered = groupRegistry.get(id);
    if (registered) return wordIn(registered.words, locale) ?? registered.label;
    return CORE_GROUPS.has(id) ? NOTIFICATION_GROUP_LABEL[id as CoreNotificationGroup] : id;
}

/** An app kind's label and description in `locale`, or null for one with no words of its own there. */
export function notificationEventWords(
    id: string,
    locale: string
): { label: string; description: string } | null {
    return wordIn(kindRegistry.get(id)?.words, locale) ?? null;
}

/**
 * Whether a stored rule or hold may name this id: one declared now, or one
 * shaped like an app's kind that no app has registered yet - its bundle still
 * loading, or the app uninstalled and coming back. Keeping those keeps an
 * account's settings across that moment; they apply again once the kind is
 * back and never apply to anything before. New ones are only ever written for
 * kinds declared now.
 */
export function storedEventIdKept(id: string): boolean {
    return isNotificationEvent(id) || KIND_ID.test(id);
}

/** The same for a group (see `storedEventIdKept`). */
export function storedGroupIdKept(id: string): boolean {
    return isNotificationGroup(id) || GROUP_ID.test(id);
}
/** Every kind an alert can be now: the built-in ones, then those installed apps registered. */
export function notificationEvents(): readonly NotificationEventInfo[] {
    return kindRegistry.size === 0
        ? NOTIFICATION_EVENTS
        : [...NOTIFICATION_EVENTS, ...kindRegistry.values()];
}

/** The catalog entry for an event id, or null when nothing declares it. */
export function notificationEvent(id: string): NotificationEventInfo | null {
    return EVENT_BY_ID.get(id) ?? kindRegistry.get(id) ?? null;
}

/**
 * The page an alert of this kind opens when its call site named none: the
 * event's target up to its first item segment, which is the list that item
 * sits in. A one-letter segment before the item ("/tasks/t/[taskId]") only
 * marks the item's kind, so the list is the page above it ("/tasks").
 */
export function eventFallbackHref(event: Pick<NotificationEventInfo, "target">): string {
    const segments: string[] = [];
    for (const segment of event.target.split("/").filter(Boolean)) {
        if (segment.startsWith("[")) {
            if (segments.length > 1 && segments.at(-1)?.length === 1) segments.pop();
            break;
        }
        segments.push(segment);
    }
    return `/${segments.join("/")}`;
}

/**
 * Whether an event of this type is heard through do not disturb.
 *
 * The critical ones - a sign-in to approve, a security change - break through,
 * the way Slack, Teams and macOS Focus let the urgent few through a silenced
 * device. Everything else still lands in the bell, without a sound or a notice.
 */
export function breaksDoNotDisturb(type: string): boolean {
    return notificationEvent(type)?.critical === true;
}

/**
 * Whether these new arrivals may make a sound or raise a notice: always when
 * not in do not disturb, and in it only when one of them is critical.
 */
export function arrivalsMayAlert(quiet: boolean, arrivals: readonly { type: string }[]): boolean {
    return !quiet || arrivals.some((arrival) => breaksDoNotDisturb(arrival.type));
}

export function isNotificationEvent(id: string): boolean {
    return EVENT_BY_ID.has(id) || kindRegistry.has(id);
}

/** Where one event goes. Destination ids point at the account's own rows. */
export const notificationRuleSchema = z.object({
    inapp: z.boolean(),
    email: z.boolean(),
    destinations: z.array(z.string().uuid()).max(20)
});

export type NotificationRule = z.infer<typeof notificationRuleSchema>;

/** Every rule an account has set, keyed by event id. Events left out follow
 *  their catalog default, so a new event starts sensible without a migration. */
export const notificationPreferencesSchema = z.record(
    z.string().refine(isNotificationEvent, "Unknown event"),
    notificationRuleSchema
);

export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

/** The rule an event starts with. */
export function defaultRule(event: NotificationEventInfo): NotificationRule {
    return { inapp: event.defaults.inapp, email: event.defaults.email, destinations: [] };
}

/**
 * The rule in force for one event: what the account saved, else the catalog
 * default. A critical event always keeps the bell, so muting one can silence
 * mail and webhooks but never the record itself; an off-bell one never has it.
 */
export function resolveRule(
    preferences: NotificationPreferences,
    eventId: string
): NotificationRule {
    const event = notificationEvent(eventId);
    if (!event) return { inapp: true, email: false, destinations: [] };
    const saved = preferences[eventId];
    const rule = saved ? { ...saved, destinations: [...saved.destinations] } : defaultRule(event);
    if (event.critical) rule.inapp = true;
    if (event.offBell) rule.inapp = false;
    return rule;
}

/** Whether a rule sends anywhere at all, for the "Muted" badge. */
export function isMuted(rule: NotificationRule): boolean {
    return !rule.inapp && !rule.email && rule.destinations.length === 0;
}

/** Parse the stored JSON blob, tolerating anything that is no longer valid -
 *  a rule naming an event nobody declares just stops applying. */
export function parseNotificationPreferences(
    raw: string | null | undefined
): NotificationPreferences {
    if (!raw) return {};
    let stored: unknown;
    try {
        stored = JSON.parse(raw);
    } catch {
        return {};
    }
    // Rule by rule: one that no longer parses drops alone, and one for a kind
    // no app has registered right now is kept for when it is (`storedEventIdKept`).
    const map = z.record(z.string(), z.unknown()).safeParse(stored);
    if (!map.success) return {};
    const preferences: NotificationPreferences = {};
    for (const [id, entry] of Object.entries(map.data)) {
        const rule = notificationRuleSchema.safeParse(entry);
        if (rule.success && storedEventIdKept(id)) preferences[id] = rule.data;
    }
    return preferences;
}

export function stringifyNotificationPreferences(preferences: NotificationPreferences): string {
    return JSON.stringify(preferences);
}

/** A webhook endpoint as the add form submits it. */
export const webhookDestinationSchema = z.object({
    label: z.string().trim().min(1).max(60),
    url: z
        .string()
        .trim()
        .url("Enter the full URL the platform gave you")
        .max(2048)
        .refine((value) => value.startsWith("https://"), "The URL has to be https")
        .refine((value) => webhookUrlProblem(value) === null, TELEGRAM_URL_HINT),
    format: z.enum([...WEBHOOK_FORMATS, "auto"]).default("auto"),
    /** The lowest severity sent here. */
    minLevel: alertMinLevelSchema.default("info")
});

/** An SMS recipient. Stored in E.164 so a provider never has to guess a country. */
export const smsDestinationSchema = z.object({
    label: z.string().trim().min(1).max(60),
    phone: z
        .string()
        .trim()
        .regex(/^\+[1-9]\d{6,14}$/, "Enter the number in international form, like +34600111222")
        .refine(
            (value) => toE164(value) !== null,
            "Enter the number in international form, like +34600111222"
        ),
    minLevel: alertMinLevelSchema.default("info")
});

export const destinationInputSchema = z.discriminatedUnion("kind", [
    webhookDestinationSchema.extend({ kind: z.literal("webhook") }),
    smsDestinationSchema.extend({ kind: z.literal("sms") })
]);

export type DestinationInput = z.infer<typeof destinationInputSchema>;

/** How many signed webhooks one account may keep. */
export const MAX_OUTBOUND_WEBHOOKS = 20;

/** A signed webhook as the account's Webhooks page submits it. Unlike an alert
 *  destination, the body is always Polaris's own JSON, signed with a secret
 *  only the account was shown. */
export const outboundWebhookInputSchema = z.object({
    name: z.string().trim().min(1).max(60),
    url: z
        .string()
        .trim()
        .url("Enter the full URL, starting with https://")
        .max(2048)
        .refine(
            (value) => /^https?:\/\//i.test(value),
            "The URL has to start with https:// or http://"
        ),
    events: z
        .array(z.string().trim().min(1).max(80))
        .min(1, "Pick at least one event")
        .max(NOTIFICATION_EVENTS.length + 2_048)
        .refine(
            // An app's own event is named by its manifest, which a browser may not have read:
            // its shape is checked here, and what the account may receive when it is sent.
            (ids) => ids.every((id) => isNotificationEvent(id) || hookAppEvent(id) !== null),
            "One of those events does not exist"
        )
        .transform((ids) => [...new Set(ids)])
});

export type OutboundWebhookInput = z.infer<typeof outboundWebhookInputSchema>;

/**
 * The body shape a webhook URL wants, guessed from its host. Discord, Slack,
 * Teams (a connector on webhook.office.com, or a Workflows trigger on Logic Apps
 * or Power Platform) and Telegram are guessable; everything else gets the raw
 * event, which is the only safe assumption about somebody else's endpoint.
 */
export function detectWebhookFormat(url: string): WebhookFormat {
    let host: string;
    try {
        host = new URL(url).hostname.toLowerCase();
    } catch {
        return "generic";
    }
    if (host === "discord.com" || host.endsWith(".discord.com") || host.endsWith("discordapp.com"))
        return "discord";
    if (host === "slack.com" || host.endsWith(".slack.com")) return "slack";
    if (
        host.endsWith(".webhook.office.com") ||
        host.endsWith(".logic.azure.com") ||
        host.endsWith(".api.powerplatform.com")
    )
        return "teams";
    if (host === TELEGRAM_HOST) return "telegram";
    return "generic";
}

/**
 * What is shown in place of a webhook URL. The URL is the credential - anyone
 * holding it can post as you - so only its host and a stub of the path are ever
 * rendered back.
 */
export function maskWebhookUrl(url: string): string {
    // The bot token is the path's first segment, so the usual stub would print it.
    const telegram = telegramTarget(url);
    if (telegram) return `${TELEGRAM_HOST} - chat ${telegram.chatId}`;
    try {
        const parsed = new URL(url);
        const tail = parsed.pathname
            .replace(/\/+$/, "")
            .split("/")
            .filter(Boolean)
            .slice(0, 2)
            .join("/");
        return tail ? `${parsed.host}/${tail}/...` : parsed.host;
    } catch {
        return "webhook";
    }
}

/** How many extra headers one signed webhook may send. */
export const MAX_WEBHOOK_HEADERS = 20;

/** RFC 7230 `token`: the only characters a header name may be made of. */
const HEADER_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** Headers the transport or Polaris's own signature owns. A receiver that needs
 *  one of these changed is not something a header here can fix. */
const RESERVED_WEBHOOK_HEADERS = new Set([
    "host",
    "content-length",
    "content-type",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "upgrade",
    "te",
    "trailer"
]);

/** Whether a header name is one an endpoint may not set: the transport's own,
 *  or any `X-Polaris-*` (the signature, its timestamp, the event, the delivery). */
export function isReservedWebhookHeader(name: string): boolean {
    const lower = name.trim().toLowerCase();
    return RESERVED_WEBHOOK_HEADERS.has(lower) || lower.startsWith("x-polaris-");
}

/** Codes, not sentences: the page puts each one into words. */
export const WEBHOOK_REQUEST_ISSUES = [
    "headerName",
    "headerReserved",
    "headerAuthorization",
    "headerValue",
    "headerDuplicate",
    "required",
    "username"
] as const;
export type WebhookRequestIssue = (typeof WEBHOOK_REQUEST_ISSUES)[number];

const noLineBreak = (value: string) => !/[\r\n\0]/.test(value);

/** A header value: no CR, LF or NUL anywhere - checked before it is trimmed, so
 *  a trailing line break is refused rather than quietly cut off. */
const headerValueSchema = z
    .string()
    .max(4096, "headerValue")
    .refine(noLineBreak, "headerValue")
    .transform((value) => value.trim())
    .pipe(z.string().min(1, "required"));

const headerNameSchema = z
    .string()
    .trim()
    .min(1, "required")
    .max(100, "headerName")
    .regex(HEADER_TOKEN, "headerName")
    .refine((name) => !isReservedWebhookHeader(name), "headerReserved");

/**
 * One extra header. A secret one is stored encrypted and never read back; its
 * `value` left out keeps the one already stored.
 */
export const webhookHeaderInputSchema = z.object({
    name: headerNameSchema.refine(
        (name) => name.toLowerCase() !== "authorization",
        "headerAuthorization"
    ),
    secret: z.boolean(),
    value: headerValueSchema.optional()
});

/**
 * How the endpoint is signed in to, beside the signature every body carries.
 * Every credential is write-only: left out, the stored one is kept.
 */
export const webhookAuthInputSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("none") }),
    z.object({ type: z.literal("bearer"), token: headerValueSchema.optional() }),
    z.object({
        type: z.literal("basic"),
        username: z
            .string()
            .max(200, "username")
            .refine((value) => noLineBreak(value) && !value.includes(":"), "username")
            .transform((value) => value.trim())
            .pipe(z.string().min(1, "required")),
        password: headerValueSchema.optional()
    }),
    z.object({
        type: z.literal("header"),
        name: headerNameSchema,
        value: headerValueSchema.optional()
    })
]);

/** The extra headers and the sign-in of one signed webhook, as the page sends them. */
export const webhookRequestInputSchema = z
    .object({
        auth: webhookAuthInputSchema,
        headers: z.array(webhookHeaderInputSchema).max(MAX_WEBHOOK_HEADERS)
    })
    .superRefine((input, ctx) => {
        const seen = new Set<string>();
        if (input.auth.type === "header") seen.add(input.auth.name.toLowerCase());
        if (input.auth.type === "bearer" || input.auth.type === "basic") seen.add("authorization");
        input.headers.forEach((header, index) => {
            const lower = header.name.toLowerCase();
            if (seen.has(lower)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["headers", index, "name"],
                    message: "headerDuplicate"
                });
            }
            seen.add(lower);
            if (!header.secret && header.value === undefined) {
                ctx.addIssue({
                    code: "custom",
                    path: ["headers", index, "value"],
                    message: "required"
                });
            }
        });
    });

export type WebhookAuthInput = z.infer<typeof webhookAuthInputSchema>;
export type WebhookRequestInput = z.infer<typeof webhookRequestInputSchema>;
