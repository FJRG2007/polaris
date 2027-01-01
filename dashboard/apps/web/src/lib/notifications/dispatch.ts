/**
 * The one way an alert leaves Polaris.
 *
 * Everything that wants to tell somebody something calls `notify` with a
 * catalog event. This resolves that account's rule for it, writes the in-app
 * row, and fans out to mail and to whatever destinations the rule names,
 * recording each attempt so the history can say whether the alert actually
 * arrived rather than only that it was raised.
 *
 * Nothing here throws at its caller. An alert is a side effect of the thing that
 * happened, and a deploy must not fail twice because a webhook is down. The
 * fan-out is also not awaited by the caller's critical path beyond the in-app
 * write - see `notify`, which resolves once the record exists.
 */

import { prisma } from "@polaris/db";
import { isViewing } from "./presence";
import { sendSms } from "./sms-service";
import { sendWebhook } from "./webhook-sender";
import { queueOutboundHooks } from "./outbound-hooks";
import { sendAuthEmail } from "@/lib/auth-mail";
import { appBaseUrl } from "@/lib/domain-service";
import { wordsFor } from "./notice-words";
import { getNotificationHolds, getNotificationPreferences, getQuietHours } from "./preferences";
import {
    createNotification,
    raiseCondition,
    type RepeatPolicy,
    type NotificationAudience
} from "@/lib/notification-service";
import { destinationSummary, recordDestinationResult, resolveDestination } from "./destinations";
import {
    clearsMinLevel,
    eventFallbackHref,
    heldByQuietHours,
    holdMuted,
    holdSchedule,
    inSchedule,
    notificationEvent,
    resolveRule,
    type NotificationLevel,
    type NotificationRule,
    type WebhookFormat
} from "@polaris/core";
import { recipientShelf } from "@/lib/workspace-scope";
import { PERSONAL_SHELF } from "@/lib/shelf";
import { REPEAT_WINDOW_MS, derivedDedupKey as alertIdentity } from "./alert-identity";
import { deliveryText } from "./delivery-words";
import { pushToUser, type PushPayload } from "./web-push";
import { issueReceipt, receiptLine } from "@/lib/receipts/stamp";
import { destinationRecipient, type ReceiptChannel, type ReceiptKind } from "@/lib/receipts/seal";

/** The receipt channel each webhook format is. */
const WEBHOOK_CHANNELS: Record<string, ReceiptChannel> = {
    discord: "discord",
    slack: "slack",
    teams: "teams",
    telegram: "telegram"
};

/** A receipt for one of the account's own destinations, known by its id. */
async function webhookReceipt(
    userId: string,
    kind: ReceiptKind,
    destination: { id: string; format?: string | null },
    ref?: string
): Promise<{ token: string; line: string } | undefined> {
    const channel = WEBHOOK_CHANNELS[destination.format ?? ""] ?? "webhook";
    const token = await issueReceipt({
        accountId: userId,
        channel,
        kind,
        recipient: destinationRecipient(destination.id),
        ref
    });
    return token ? { token, line: await receiptLine(userId, channel, token) } : undefined;
}

/**
 * Whether Polaris can vouch for an alert's words with a receipt: only when the
 * caller said so with `vouch`, and never for one marked as carrying what a
 * person wrote (a `null` dedupKey), because a receipt on it would say "sent by
 * Polaris" about somebody else's link or request.
 */
function vouches(input: NotifyInput): boolean {
    return input.vouch === true && input.dedupKey !== null;
}

/** One thing worth telling somebody about. */
export interface NotifyInput {
    userId: string;
    /** A catalog event id. An id nothing declares is refused. */
    event: string;
    title: string;
    body?: string | null;
    /** In-app path the alert points at, e.g. "/apps/deploy". */
    href?: string | null;
    /** Overrides the catalog severity when one event covers several outcomes. */
    level?: NotificationLevel;
    audience?: NotificationAudience;
    audienceLabel?: string | null;
    actionRequired?: boolean;
    metadata?: Record<string, unknown> | null;
    /**
     * The shelf the work this is about sits on: the organization that owns the
     * task, project or mailbox, or null for somebody's own. Left out for an
     * alert about the account or the instance, which every shelf shows. Given,
     * the bell counts it only while that shelf is open - so a company's deploy
     * failing is not a number on somebody's personal shelf that opening Deploy
     * there cannot explain.
     */
    shelf?: { readonly orgId: string | null };
    /** The Deploy project this is about, so a destination kept to some projects is
     *  sent only theirs. Left out for an alert that is not about one. */
    projectId?: string;
    /**
     * Write the bell row and nothing else the account's rule names (its email
     * and destinations). For a caller that was told exactly where to deliver,
     * such as an automation step with its own channels, and delivers the rest
     * itself through `emailNotice` and `deliverToDestination`.
     */
    bellOnly?: boolean;
    /**
     * The ongoing condition this alert is about, for a checker that runs on a
     * clock. The first raise is an ordinary alert; while the condition holds,
     * every later one rewrites that same notice in place and goes nowhere else -
     * no second row, no mail, no webhook. End it with `resolveCondition`.
     */
    condition?: string;
    /** With `condition`: put a rewritten notice back to unread (it got worse). */
    resurface?: boolean;
    /** With `condition`: a rewrite is a reminder, so it goes out on every channel again. */
    remind?: boolean;
    /**
     * What makes this alert the same incident as an earlier one, for a producer
     * that knows (an outage's place and start, a job's id). Left out, it is
     * derived from the event, title, body and link, so an exact repeat is
     * always caught. A repeat inside `REPEAT_WINDOW_MS` folds into the row
     * already on the bell and is sent nowhere else.
     *
     * `null` for an alert that carries what a person wrote (a comment, a
     * mention, a reminder, an automation's own message): two identical ones are
     * still two messages, so it is never folded and never held by the burst
     * ceiling.
     */
    dedupKey?: string | null;
    /**
     * Seal a receipt onto the mail, text and webhook copies, so the reader can
     * check it under Account > Security. Only for an alert whose every word is
     * Polaris's own: catalog text and values Polaris worked out, never a name,
     * a message, a user agent or anything else somebody else typed. Left out,
     * no receipt.
     */
    vouch?: boolean;
    /**
     * Also send it to the account's subscribed devices (Web Push), drawn with
     * these extras. Only while the bell rule is on and nothing holds it back -
     * a mute, the event's schedule, quiet hours - and never to somebody who has
     * the page it points at open.
     */
    push?: Omit<PushPayload, "title" | "body" | "href">;
}

/**
 * Anti-spam, after Alertmanager's notification pipeline: one alert per identity
 * per `repeat_interval` (a repeat folds into the open row, "x12", and is not
 * mailed, texted or posted again), and a per-reader, per-event ceiling on new
 * rows in a short span, past which the rest are held on one summary row - its
 * group_interval. A critical event is folded on exact repeats like any other
 * but never held by the ceiling: a break-in is not throttled.
 */
export { REPEAT_WINDOW_MS };
export const BURST_LIMIT = 10;
export const BURST_WINDOW_MS = 10 * 60 * 1000;

/** The delivery log's lines for a repeat that was folded rather than sent.
 *  Matched back to the reader's words by delivery-words. */
export const FOLDED = "Folded into the same alert already on the bell; sent nowhere else.";
export const HELD_BURST = "Held back: too many of these at once, so they are counted on one alert.";

/** The identity of an alert nobody named: the same words to the same place,
 *  on the same shelf - the same sentence about two organizations' work is two
 *  alerts, each on the shelf it belongs to. */
export function derivedDedupKey(
    input: Pick<NotifyInput, "event" | "title" | "body" | "href" | "shelf">
): string {
    return alertIdentity({
        type: input.event,
        title: input.title,
        body: input.body,
        href: input.href,
        shelf: input.shelf ? (input.shelf.orgId ?? PERSONAL_SHELF) : undefined
    });
}

/** How a repeat of this alert is folded. No burst ceiling for a critical
 *  event: a break-in is folded on exact repeats, never held back. */
function repeatPolicy(input: NotifyInput, critical: boolean): RepeatPolicy {
    if (critical) return { windowMs: REPEAT_WINDOW_MS };
    return {
        windowMs: REPEAT_WINDOW_MS,
        burst: {
            limit: BURST_LIMIT,
            windowMs: BURST_WINDOW_MS,
            summary: async () => {
                const t = await wordsFor(input.userId, "notices");
                return {
                    title: t("repeats.burstTitle"),
                    body: input.title,
                    href: "/account/notifications"
                };
            }
        }
    };
}

/** What one attempt came to, as the delivery log recorded it. */
export interface DeliveryOutcome {
    status: "sent" | "failed" | "skipped";
    detail: string | null;
}

/**
 * What became of the bell row. `read`: written, but already marked read because
 * the page it points at was open; `off`: the account turned this event off;
 * `refused`: nothing was written - the event is not in the catalog, or the
 * bell's row could not be stored (the other channels were still handed it);
 * `updated`: a condition already open, whose notice was rewritten in place;
 * `collapsed`: a repeat folded into the alert already on the bell, or held on
 * the burst summary - sent nowhere else.
 */
export interface NotifyReport {
    inapp: "sent" | "read" | "off" | "refused" | "updated" | "collapsed";
    /**
     * The channels of the account's rule the alert was handed to in the
     * background (never with `bellOnly`). Left out when there were none.
     */
    handedOff?: ReadonlyArray<"email" | "destination">;
}

/** Log one attempt. Best effort: a history row is never worth failing over. */
async function record(input: {
    userId: string;
    event: string;
    kind: string;
    destinationId?: string | null;
    destinationHint?: string | null;
    status: "sent" | "failed" | "skipped";
    detail?: string | null;
}): Promise<void> {
    try {
        await prisma.notificationDelivery.create({
            data: {
                userId: input.userId,
                event: input.event,
                kind: input.kind,
                destinationId: input.destinationId ?? null,
                destinationHint: input.destinationHint ?? null,
                status: input.status,
                detail: input.detail ?? null
            }
        });
    } catch {
        // The delivery happened either way; losing its audit line is not fatal.
    }
}

/** The absolute link a webhook or an email points at. */
export async function absoluteHref(href: string | null | undefined): Promise<string | null> {
    if (!href) return null;
    if (!href.startsWith("/")) return href;
    try {
        return `${(await appBaseUrl()).replace(/\/+$/, "")}${href}`;
    } catch {
        return null;
    }
}

function emailBody(input: NotifyInput, link: string | null): { text: string; html: string } {
    const lines = [input.title];
    if (input.body) lines.push("", input.body);
    if (link) lines.push("", link);
    const escape = (value: string): string =>
        value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const html = [
        `<p><strong>${escape(input.title)}</strong></p>`,
        input.body ? `<p>${escape(input.body)}</p>` : "",
        link ? `<p><a href="${escape(link)}">Open in Polaris</a></p>` : ""
    ].join("");
    return { text: lines.join("\n"), html };
}

/** The address account mail goes to: the sign-in address, once it is proved. */
async function mailTarget(userId: string): Promise<string | null> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, emailVerified: true }
    });
    if (user?.emailVerified) return user.email;
    const alternate = await prisma.userEmail.findFirst({
        where: { userId, verifiedAt: { not: null } },
        orderBy: { createdAt: "asc" },
        select: { email: true }
    });
    return alternate?.email ?? null;
}

async function deliverEmail(
    input: NotifyInput,
    level: NotificationLevel
): Promise<DeliveryOutcome> {
    const address = await mailTarget(input.userId);
    if (!address) {
        const outcome: DeliveryOutcome = {
            status: "skipped",
            detail: "No confirmed address on the account."
        };
        await record({ userId: input.userId, event: input.event, kind: "email", ...outcome });
        return outcome;
    }
    const link = await absoluteHref(input.href);
    const { text, html } = emailBody(input, link);
    const prefix = level === "danger" ? "[Alert] " : "";
    const result = await sendAuthEmail(
        { to: address, subject: `${prefix}${input.title}`, text, html },
        vouches(input) ? { accountId: input.userId, kind: "notification", ref: input.event } : null
    );
    const outcome: DeliveryOutcome = {
        status: result.error ? "failed" : "sent",
        detail: result.error ?? null
    };
    await record({ userId: input.userId, event: input.event, kind: "email", ...outcome });
    return outcome;
}

async function deliverDestination(
    input: NotifyInput,
    level: NotificationLevel,
    destinationId: string,
    critical: boolean
): Promise<DeliveryOutcome> {
    const destination = await resolveDestination(input.userId, destinationId);
    if (!destination) {
        const summary = await destinationSummary(input.userId, destinationId);
        const outcome: DeliveryOutcome = {
            status: "skipped",
            detail: "The destination is switched off, deleted, or its target cannot be read."
        };
        await record({
            userId: input.userId,
            event: input.event,
            kind: summary?.kind ?? "webhook",
            destinationId,
            destinationHint: summary?.targetHint ?? null,
            ...outcome
        });
        return outcome;
    }

    const elsewhere =
        input.projectId !== undefined &&
        destination.projectIds.length > 0 &&
        !destination.projectIds.includes(input.projectId);
    if (elsewhere || !clearsMinLevel(level, destination.minLevel, critical)) {
        const outcome: DeliveryOutcome = {
            status: "skipped",
            detail: elsewhere ? OTHER_PROJECT : QUIET_SEVERITY
        };
        await record({
            userId: input.userId,
            event: input.event,
            kind: destination.kind,
            destinationId: destination.id,
            destinationHint: destination.targetHint,
            ...outcome
        });
        return outcome;
    }

    const result =
        destination.kind === "sms"
            ? await sendSms(
                  input.userId,
                  destination.target,
                  input.body ? `${input.title}\n${input.body}` : input.title,
                  vouches(input)
                      ? {
                            accountId: input.userId,
                            kind: "notification",
                            ref: input.event,
                            recipient: destinationRecipient(destination.id)
                        }
                      : null
              )
            : await sendWebhook(
                  destination.target,
                  (destination.format ?? "generic") as WebhookFormat,
                  {
                      openLabel: (await wordsFor(input.userId, "notices"))(
                          "delivery.openInPolaris"
                      ),
                      event: input.event,
                      level,
                      title: input.title,
                      body: input.body ?? null,
                      url: await absoluteHref(input.href),
                      at: new Date().toISOString(),
                      receipt: vouches(input)
                          ? await webhookReceipt(
                                input.userId,
                                "notification",
                                destination,
                                input.event
                            )
                          : undefined
                  }
              );

    await recordDestinationResult(destination.id, result.error ?? null);
    const outcome: DeliveryOutcome = {
        status: result.error ? "failed" : "sent",
        detail: result.error ?? null
    };
    await record({
        userId: input.userId,
        event: input.event,
        kind: destination.kind,
        destinationId: destination.id,
        destinationHint: destination.targetHint,
        ...outcome
    });
    return outcome;
}

/** The delivery log's reasons for an alert held back on purpose. Matched back
 *  to the reader's words by delivery-words. */
export const QUIET_SEVERITY = "Below the lowest severity set for this destination.";
export const OTHER_PROJECT = "This destination is kept to other projects.";
export const QUIET_HOURS = "Held back: it arrived during your quiet hours.";

export const MUTED = "Held back: you muted it.";
export const OUTSIDE_SCHEDULE = "Held back: outside the hours you set for it.";
/** The bell's line for a held alert: kept, without a sound or a badge. */
export const RECORDED_QUIETLY =
    "Recorded without a sound or badge: it is muted or outside its hours.";

/**
 * Why this alert is held back now, as the delivery log's reason, or null to send
 * it. The one place every channel asks: a mute or the event's schedule first,
 * then quiet hours, all read on the account's own clock. Quiet hours only hold
 * back what `delivers` beyond the bell, so the clock is read only when a
 * schedule or a delivery needs it. Unreadable settings never hold anything
 * back: a missed alert costs more than an untimely one.
 */
async function heldNow(
    userId: string,
    eventId: string,
    critical: boolean,
    delivers = true
): Promise<string | null> {
    const holds = critical
        ? null
        : await Promise.resolve()
              .then(() => getNotificationHolds(userId))
              .catch(() => null);
    const now = new Date();
    if (holds && holdMuted(holds, eventId, now)) return MUTED;
    const schedule = holds ? holdSchedule(holds, eventId) : null;
    if (!schedule && !delivers) return null;
    try {
        // Loaded here rather than at the top: it reads the deployment's settings
        // on import, and most alerts never need a clock at all.
        const { resolveDisplayPreferencesFor } = await import("@/lib/display-prefs-service");
        const [quiet, display] = await Promise.all([
            delivers ? getQuietHours(userId) : null,
            resolveDisplayPreferencesFor(userId)
        ]);
        if (schedule && !inSchedule(schedule, now, display.timeZone)) return OUTSIDE_SCHEDULE;
        return quiet && heldByQuietHours(quiet, now, display.timeZone, critical)
            ? QUIET_HOURS
            : null;
    } catch {
        return null;
    }
}

async function polarChoice(input: Pick<NotifyInput, "userId" | "event" | "metadata">) {
    if (!input.event.startsWith("agent.") && !input.event.startsWith("polar.")) return null;
    try {
        const read = await import("@/lib/polar/notice-choice-read");
        const choice = await read.polarNoticeChoice(input.userId, input.event, input.metadata);
        return choice ? { choice, inFront: read.polarInFront(input.userId) } : null;
    } catch {
        return null;
    }
}

/** Everything the rule asks for beyond the bell, run together. */
async function fanOut(
    input: NotifyInput,
    level: NotificationLevel,
    rule: NotificationRule,
    critical: boolean,
    held: string | null
): Promise<void> {
    if (held && (rule.email || rule.destinations.length > 0)) {
        const skipped: Array<Promise<void>> = [];
        if (rule.email) {
            skipped.push(
                record({
                    userId: input.userId,
                    event: input.event,
                    kind: "email",
                    status: "skipped",
                    detail: held
                })
            );
        }
        for (const destinationId of rule.destinations) {
            skipped.push(
                destinationSummary(input.userId, destinationId).then((summary) =>
                    record({
                        userId: input.userId,
                        event: input.event,
                        kind: summary?.kind ?? "webhook",
                        destinationId,
                        destinationHint: summary?.targetHint ?? null,
                        status: "skipped",
                        detail: held
                    })
                )
            );
        }
        await Promise.allSettled(skipped);
        return;
    }
    const work: Array<Promise<unknown>> = [];
    if (rule.email) work.push(deliverEmail(input, level));
    for (const destinationId of rule.destinations) {
        work.push(deliverDestination(input, level, destinationId, critical));
    }
    await Promise.allSettled(work);
}

/**
 * Raise one alert.
 *
 * Resolves once the in-app record is written, because that is the part a caller
 * could reasonably want to have happened before it moves on. Mail, webhooks and
 * texts are handed off and left running: they talk to other people's servers,
 * and none of them is worth holding a deploy or an alarm sweep open for.
 */
export async function notify(input: NotifyInput): Promise<NotifyReport> {
    const event = notificationEvent(input.event);
    if (!event) {
        console.error(`polaris: refusing to raise undeclared notification event "${input.event}"`);
        return { inapp: "refused" };
    }
    input = { ...input, href: input.href ?? eventFallbackHref(event) };
    const level = input.level ?? event.level;

    let rule: NotificationRule;
    try {
        rule = resolveRule(await getNotificationPreferences(input.userId), input.event);
    } catch (error) {
        console.error("polaris: could not resolve notification rules:", error);
        rule = { inapp: event.offBell !== true, email: false, destinations: [] };
    }

    // Asked once, before the bell is written: a muted or out-of-hours alert is
    // still recorded, read, so it rings nothing and badges nothing - Slack's
    // behavior. Quiet hours leave the bell alone, as they always have.
    const extras = input.bellOnly ? { ...rule, email: false, destinations: [] } : rule;
    const pushing = Boolean(input.push) && rule.inapp;
    const held = await heldNow(
        input.userId,
        input.event,
        event.critical === true,
        extras.email || extras.destinations.length > 0 || pushing
    );
    // Polar's own alerts also follow the person's never / in background /
    // always, except a critical one. Imported here: only these ever ask.
    const polar = event.critical ? null : await polarChoice(input);
    const silenced = held === MUTED || held === OUTSIDE_SCHEDULE || polar?.choice === "never";

    let watching = false;
    // The bell's row could not be stored: said so, never reported as on the bell.
    let unwritten = false;
    if (rule.inapp) {
        // Somebody with the page open has already been told by the page. The
        // record still belongs in their history, so it is written and marked
        // read rather than dropped: the bell stays quiet, and the alert is still
        // there to be found afterwards.
        //
        // Never for a critical event. Those are the ones the catalog keeps on
        // the bell however the account's rules are set, because they are what a
        // break-in looks like - and whoever is holding the session is also
        // whoever would be reporting the page as watched.
        //
        // Nor for one the page does not show (`unreadWhenViewing`): an
        // automation's message links to the automation, and somebody pressing
        // Test in its editor is looking at the editor, not at the message.
        watching =
            polar?.choice === "always"
                ? false
                : !event.critical &&
                  !event.unreadWhenViewing &&
                  (isViewing(input.userId, input.href) || (polar?.choice === "background" && polar.inFront));
        const row = {
            userId: input.userId,
            type: input.event,
            title: input.title,
            body: input.body ?? null,
            href: input.href ?? null,
            level,
            audience: input.audience,
            audienceLabel: input.audienceLabel,
            actionRequired: input.actionRequired,
            metadata: input.metadata,
            shelf: await recipientShelf(input.userId, input.shelf).catch(() => null),
            read: watching || silenced
        };
        if (input.condition) {
            // Still the same condition: the open notice now says the latest, and
            // that is all. Telling every channel again is the spam this prevents.
            const outcome = await raiseCondition(input.condition, row, {
                resurface: input.resurface && !watching && !silenced
            });
            if (outcome === "updated" && !input.remind) return { inapp: "updated" };
            unwritten = outcome === "failed";
        } else {
            const outcome = await createNotification(
                input.dedupKey === null
                    ? { ...row, dedupKey: null }
                    : {
                          ...row,
                          dedupKey: input.dedupKey ?? derivedDedupKey(input),
                          repeat: repeatPolicy(input, event.critical === true)
                      }
            );
            // A repeat: the bell already says it, now with one more on its
            // count. Mail, texts and webhooks were told the first time, and
            // telling them every minute is the spam this exists to stop.
            if (outcome === "collapsed" || outcome === "held") {
                await record({
                    userId: input.userId,
                    event: input.event,
                    kind: "inapp",
                    status: "skipped",
                    detail: outcome === "held" ? HELD_BURST : FOLDED
                });
                return { inapp: "collapsed" };
            }
            unwritten = outcome === "failed";
        }
        await record({
            userId: input.userId,
            event: input.event,
            kind: "inapp",
            status: unwritten ? "failed" : "sent",
            detail: unwritten
                ? "The notice could not be stored."
                : watching
                  ? "Marked read: you had the page it points at open."
                  : silenced
                    ? RECORDED_QUIETLY
                    : null
        });
    } else {
        await record({
            userId: input.userId,
            event: input.event,
            kind: "inapp",
            status: "skipped",
            detail: "Turned off for this event."
        });
    }

    if (pushing && !held && !watching && polar?.choice !== "never") {
        void pushToUser(input.userId, {
            ...input.push,
            title: input.title,
            body: input.body ?? null,
            href: input.href ?? null
        });
    }

    // Never: kept on the bell, read, and sent nowhere else. In front of them:
    // the page already says it.
    const quiet = polar?.choice === "never" || (polar?.choice === "background" && polar.inFront);
    const out = quiet ? { ...extras, email: false, destinations: [] } : extras;
    void fanOut(input, level, out, event.critical === true, held).catch((error) => {
        console.error("polaris: notification fan-out failed:", error);
    });

    // The account's signed webhooks choose their own events, so they follow
    // neither the rule above nor quiet hours: a program does not sleep.
    void (async () =>
        queueOutboundHooks(input.userId, {
            event: input.event,
            level,
            title: input.title,
            body: input.body ?? null,
            url: await absoluteHref(input.href),
            at: new Date().toISOString()
        }))().catch((error) => {
        console.error("polaris: queueing signed webhooks failed:", error);
    });

    const handedOff: Array<"email" | "destination"> = [];
    if (extras.email) handedOff.push("email");
    if (extras.destinations.length > 0) handedOff.push("destination");
    const inapp = !rule.inapp
        ? "off"
        : unwritten
          ? "refused"
          : watching || silenced
            ? "read"
            : "sent";
    return handedOff.length > 0 ? { inapp, handedOff } : { inapp };
}

/**
 * Send a push about an alert already on the bell, without writing another row:
 * for a follow-up the device should show in place of the first one (same tag),
 * such as the buttons that answer a prompt. Follows the same rule and holds as
 * `push` on `notify`. Resolves to whether anything was sent.
 */
export async function pushNotice(
    input: Pick<NotifyInput, "userId" | "event" | "title" | "body" | "href"> & {
        push: NonNullable<NotifyInput["push"]>;
    }
): Promise<boolean> {
    const event = notificationEvent(input.event);
    if (!event) return false;
    input = { ...input, href: input.href ?? eventFallbackHref(event) };
    try {
        const rule = resolveRule(await getNotificationPreferences(input.userId), input.event);
        if (!rule.inapp) return false;
        if (await heldNow(input.userId, input.event, event.critical === true, true)) return false;
        if (!event.critical && isViewing(input.userId, input.href)) return false;
        const sent = await pushToUser(input.userId, {
            ...input.push,
            title: input.title,
            body: input.body ?? null,
            href: input.href ?? null
        });
        return sent > 0;
    } catch (error) {
        console.error("polaris: push notice failed:", error);
        return false;
    }
}

/**
 * Email one alert to the account's confirmed address now, recorded in the
 * delivery log like the rule's own email, and held back by a mute, a schedule or
 * quiet hours as that one is. For a caller that names its channels (see `bellOnly`).
 */
export async function emailNotice(input: NotifyInput): Promise<DeliveryOutcome> {
    const event = notificationEvent(input.event);
    if (!event) return { status: "skipped", detail: "Undeclared event." };
    input = { ...input, href: input.href ?? eventFallbackHref(event) };
    const held = await heldNow(input.userId, input.event, event.critical === true);
    if (held) {
        const outcome: DeliveryOutcome = { status: "skipped", detail: held };
        await record({ userId: input.userId, event: input.event, kind: "email", ...outcome });
        return outcome;
    }
    return deliverEmail(input, input.level ?? event.level);
}

/**
 * Send one alert to one of the account's own destinations now. The caller
 * chose it by name, so its lowest-severity setting does not hold it back;
 * a mute, a schedule and quiet hours still do.
 */
export async function deliverToDestination(
    input: NotifyInput,
    destinationId: string
): Promise<DeliveryOutcome> {
    const event = notificationEvent(input.event);
    if (!event) return { status: "skipped", detail: "Undeclared event." };
    input = { ...input, href: input.href ?? eventFallbackHref(event) };
    const held = await heldNow(input.userId, input.event, event.critical === true);
    if (held) {
        const summary = await destinationSummary(input.userId, destinationId);
        const outcome: DeliveryOutcome = { status: "skipped", detail: held };
        await record({
            userId: input.userId,
            event: input.event,
            kind: summary?.kind ?? "webhook",
            destinationId,
            destinationHint: summary?.targetHint ?? null,
            ...outcome
        });
        return outcome;
    }
    return deliverDestination(input, input.level ?? event.level, destinationId, true);
}

/**
 * Send a sample alert to one destination, so somebody adding a webhook or a
 * number finds out it works before an incident does. Returns the provider's
 * reason on failure, which is the whole point of the button.
 */
export async function testDestination(
    userId: string,
    destinationId: string
): Promise<{ error?: string }> {
    const destination = await resolveDestination(userId, destinationId);
    const t = await wordsFor(userId, "notices");
    if (!destination) return { error: t("test.gone") };

    const title = t("test.title");
    const body = t("test.body");
    const result =
        destination.kind === "sms"
            ? await sendSms(userId, destination.target, `${title}: ${body}`, {
                  accountId: userId,
                  kind: "test",
                  recipient: destinationRecipient(destination.id)
              })
            : await sendWebhook(
                  destination.target,
                  (destination.format ?? "generic") as WebhookFormat,
                  {
                      openLabel: t("delivery.openInPolaris"),
                      event: "test",
                      level: "info",
                      title,
                      body,
                      url: await absoluteHref("/account/notifications"),
                      at: new Date().toISOString(),
                      receipt: await webhookReceipt(userId, "test", destination)
                  }
              );

    await recordDestinationResult(destination.id, result.error ?? null);
    return result.error
        ? { error: deliveryText(await wordsFor(userId, "components"), result.error) }
        : result;
}
