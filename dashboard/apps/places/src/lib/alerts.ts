/**
 * Telling somebody, in the place they will actually see it.
 *
 * The bell is a record - a list you come back to and clear - and that is right
 * for "an update is available" and wrong for somebody at the door at three in
 * the morning. That is worth interrupting for, once, and then it is over. So an
 * alert is delivered as a message in a conversation: it arrives the way a
 * message arrives, it can be muted the way a conversation is muted, and it
 * leaves a thread to scroll rather than a badge to clear.
 *
 * The conversation is made the first time a rule fires, not when it is written.
 * A rule nobody ever triggers should not leave a room in everybody's sidebar.
 *
 * A rule can ask for the bell as well, and that is asked for rather than
 * assumed. Everything a camera sees is written down in Events either way, so the
 * bell is for the handful of things somebody wants pushed at them - it goes
 * through the dispatcher, which is what makes it obey each recipient's own
 * notification settings and reach their mail or a webhook without this knowing
 * anything about either.
 *
 * Server-only.
 */

import { thoseWhoMayHear } from "./limit";
import { prisma } from "@polaris/db";
import { HomeError } from "./home-error";
import { withinHours } from "./detection";
import type { Detection } from "./events";
import type { AlertRuleInput } from "./schemas";
import { host } from "@polaris/app-host";
import { placesTFor, type PlacesTranslator } from "./i18n";
import { placesRefusalText } from "./refusal-text";
import { englishPlaces, type PlacesKey } from "../../messages";

/** The kinds an alert names in its own words, as `alertSay.<kind>`. */
const SAYS = new Set(["person", "vehicle", "animal", "package", "tamper", "motion"]);

const { publishChatChange } = host.chatLive;
const { notify } = host.notificationsDispatch;

export interface AlertRuleView {
    readonly id: string;
    readonly name: string;
    readonly placeId: string | null;
    readonly cameraId: string | null;
    readonly kinds: readonly string[];
    readonly label: string | null;
    /** Only what was standing in one of these areas, by name. Empty is
     *  anywhere the camera can see, which is what every rule written before
     *  areas existed means and what most rules mean anyway. */
    readonly zones: readonly string[];
    readonly hours: { from: number; to: number } | null;
    readonly recipients: readonly string[];
    /** Whether it also reaches their notifications, and from there mail or
     *  wherever else the account sends an alert. */
    readonly notify: boolean;
    readonly enabled: boolean;
    /** The conversation it posts into, once it has fired at least once. */
    readonly channelId: string | null;
}

/** A stored JSON column, or the fallback. A malformed one means the rule falls
 *  back to its default rather than taking a screen down. */
function parseJson<T>(raw: string | null, fallback: T): T {
    if (!raw) return fallback;
    try {
        return JSON.parse(raw) as T;
    } catch {
        return fallback;
    }
}

type Row = Awaited<ReturnType<typeof prisma.alertRule.findFirst>>;

function toView(row: NonNullable<Row>): AlertRuleView {
    return {
        id: row.id,
        name: row.name,
        placeId: row.placeId,
        cameraId: row.cameraId,
        kinds: parseJson<string[]>(row.kinds, ["person"]),
        label: row.label,
        zones: parseJson<string[]>(row.zones, []),
        hours: parseJson<{ from: number; to: number } | null>(row.hours, null),
        recipients: parseJson<string[]>(row.recipients, []),
        notify: row.notify,
        enabled: row.enabled,
        channelId: row.channelId
    };
}

export async function listAlertRules(
    installedAppId: string,
    placeId?: string | null
): Promise<AlertRuleView[]> {
    const rows = await prisma.alertRule.findMany({
        where: { installedAppId, ...(placeId ? { OR: [{ placeId }, { placeId: null }] } : {}) },
        orderBy: { createdAt: "asc" }
    });
    return rows.map(toView);
}

export async function saveAlertRule(
    installedAppId: string,
    id: string | null,
    actorId: string,
    input: AlertRuleInput
): Promise<AlertRuleView> {
    const name = input.name.trim();
    if (!name) throw new HomeError("Give it a name");
    if (input.kinds.length === 0) throw new HomeError("Choose what it should tell you about");
    if (input.recipients.length === 0) throw new HomeError("Choose who to tell");

    const data = {
        name,
        placeId: input.placeId,
        cameraId: input.cameraId,
        kinds: JSON.stringify([...input.kinds]),
        label: input.label,
        zones: JSON.stringify([...input.zones]),
        hours: input.hours ? JSON.stringify(input.hours) : null,
        recipients: JSON.stringify([...input.recipients]),
        notify: input.notify,
        enabled: input.enabled
    };

    if (id) {
        const existing = await prisma.alertRule.findFirst({
            where: { id, installedAppId },
            select: { id: true, recipients: true, channelId: true }
        });
        if (!existing) throw new HomeError("Alert not found");
        // Its conversation follows the rule: somebody added to an alert should
        // see the ones that come after, and somebody taken off should stop
        // seeing them.
        if (existing.channelId) await syncMembers(existing.channelId, input.recipients);
        return toView(await prisma.alertRule.update({ where: { id }, data }));
    }
    return toView(
        await prisma.alertRule.create({ data: { ...data, installedAppId, createdById: actorId } })
    );
}

export async function deleteAlertRule(installedAppId: string, id: string): Promise<void> {
    const existing = await prisma.alertRule.findFirst({
        where: { id, installedAppId },
        select: { id: true }
    });
    if (!existing) throw new HomeError("Alert not found");
    // The conversation stays. What it holds is a record of things that actually
    // happened, and deleting the rule that reported them is not a reason to take
    // that away from the people who were told.
    await prisma.alertRule.delete({ where: { id } });
}

/** Everybody the rule tells, as members of its conversation. */
async function syncMembers(channelId: string, recipients: readonly string[]): Promise<void> {
    const wanted = new Set(recipients);
    const current = await prisma.chatChannelMember.findMany({
        where: { channelId },
        select: { userId: true }
    });
    const present = new Set(current.map((row) => row.userId));

    const added = [...wanted].filter((id) => !present.has(id));
    if (added.length > 0) {
        await prisma.chatChannelMember.createMany({
            data: added.map((userId) => ({ channelId, userId })),
            skipDuplicates: true
        });
    }
    const removed = [...present].filter((id) => !wanted.has(id));
    if (removed.length > 0) {
        await prisma.chatChannelMember.deleteMany({
            where: { channelId, userId: { in: removed } }
        });
    }
}

/** The conversation a rule posts into, made on first use. */
async function conversationFor(rule: AlertRuleView, actorId: string | null): Promise<string> {
    if (rule.channelId) return rule.channelId;
    const channel = await prisma.chatChannel.create({
        data: {
            kind: "group",
            name: rule.name,
            private: true,
            ...(actorId ? { createdById: actorId } : {}),
            members: { createMany: { data: rule.recipients.map((userId) => ({ userId })) } }
        },
        select: { id: true }
    });
    await prisma.alertRule.update({ where: { id: rule.id }, data: { channelId: channel.id } });
    void publishChatChange({
        channelId: channel.id,
        kind: "channels",
        actorId: "",
        audience: [...rule.recipients]
    }).catch((error) =>
        console.error("polaris: could not announce the alert conversation:", error)
    );
    return channel.id;
}

/** Whether one detection is what a rule was written for. */
function matches(
    rule: AlertRuleView,
    detection: Detection,
    cameraId: string,
    placeId: string | null,
    onlyZones?: readonly string[]
): boolean {
    if (!rule.enabled) return false;
    // A second look at an event that has since walked into somewhere. Only the
    // rules that named one of the areas it has just entered are in play: every
    // other rule already had its chance when the event was opened, and firing
    // them again would tell somebody twice about one arrival.
    if (onlyZones && !rule.zones.some((zone) => onlyZones.includes(zone))) return false;
    if (rule.cameraId && rule.cameraId !== cameraId) return false;
    if (rule.placeId && rule.placeId !== placeId) return false;
    if (!rule.kinds.includes(detection.kind)) return false;
    // A rule about one person only fires for that person. A rule about nobody in
    // particular fires for everybody, strangers included - which is usually the
    // point of writing one.
    if (rule.label && rule.label !== detection.label) return false;
    // "A person in the driveway", rather than "a person". A rule that names
    // areas only fires for something that was standing in one of them; a
    // detection that carries no areas at all - a camera's own alert, or a
    // camera nobody has drawn on - can never satisfy one, which is right: the
    // rule asked a question that camera cannot answer.
    if (rule.zones.length > 0) {
        const seen = detection.zones ?? [];
        if (!rule.zones.some((zone) => seen.includes(zone))) return false;
    }
    if (rule.hours && !withinHours({ hours: rule.hours } as never, new Date().getHours()))
        return false;
    return true;
}

/** What happened, in the words somebody would use, and where. Written once and
 *  read twice: the message says it with a link on the end, and a notification
 *  says the same sentence without the markup. */
function headline(
    detection: Detection,
    cameraName: string,
    placeName: string,
    t: PlacesTranslator
): { who: string; where: string } {
    const who =
        detection.kind === "face" && detection.label
            ? detection.label
            : detection.kind === "offline"
              ? detection.label
                  ? placesRefusalText(t, detection.label)
                  : t("alertSay.offline")
              : SAYS.has(detection.kind)
                ? t(`alertSay.${detection.kind}` as PlacesKey)
                : t("alertSay.motion");
    // An outage already names its camera and its place, and how much of that
    // place went with it - that count is the whole point of the sentence. Adding
    // "at Front door, Home" to the end of it says the same thing twice.
    if (detection.kind === "offline") return { who, where: "" };
    // The area is the useful half of "where" once somebody has drawn one: "at
    // the front door" is a sentence, "at Front camera" is a device name.
    const area = detection.zones?.[0];
    return { who, where: [area, cameraName, placeName].filter(Boolean).join(", ") };
}

/** Where the moment itself is, for anything that hands somebody a link. */
function eventHref(eventId: string): string {
    return `/places/events?event=${eventId}`;
}

/**
 * What has already been said, across a run of events that belong together.
 *
 * One thing happening can be several events: a place whose power went writes an
 * outage per camera, and each of them raises the alerts on its own. Without
 * this, a rule covering that place posts the same sentence once per camera into
 * the same conversation - four lines saying "Every camera at Home stopped
 * answering", which is the alert fatigue an alert exists to avoid.
 *
 * Held by the caller rather than in here because only the caller knows where one
 * batch stops. A caller that passes nothing gets the old behavior, which is
 * right for a detection: two people at the door are two arrivals.
 */
export type Said = Set<string>;

/**
 * Deliver an alert for one detection, if any rule asked for it.
 *
 * Never throws: an event that was recorded must not be reported as a failure
 * because a message could not be written, and the event itself is already in the
 * log either way.
 */
export async function raiseAlerts(
    installedAppId: string,
    detection: Detection,
    eventId: string,
    camera: { id: string; name: string; placeId: string | null },
    /** The areas this event has entered since it was opened. Set only on the
     *  second and later looks, and it narrows the rules considered to the ones
     *  that named one of them. */
    onlyZones?: readonly string[],
    /** What the batch this event belongs to has already delivered, so no rule
     *  says the same sentence twice for one thing that happened. */
    alreadySaid?: Said
): Promise<void> {
    try {
        const rules = (await listAlertRules(installedAppId)).filter((rule) =>
            matches(rule, detection, camera.id, camera.placeId, onlyZones)
        );
        if (rules.length === 0) return;

        const place = camera.placeId
            ? await prisma.place.findFirst({
                  where: { id: camera.placeId },
                  select: { name: true }
              })
            : null;
        // Named after where it has just walked into rather than where it came
        // in: "somebody at the driveway" is only a useful sentence if the
        // driveway is what set it off.
        const seen = onlyZones
            ? { ...detection, zones: [...onlyZones, ...(detection.zones ?? [])] }
            : detection;
        const sentence = (t: PlacesTranslator) => {
            const { who, where } = headline(seen, camera.name, place?.name ?? "", t);
            return {
                // With the way back to the moment on the end of it: an alert
                // somebody cannot act on is a line of text.
                said: where ? t("alertSay.at", { who, where }) : t("alertSay.bare", { who }),
                title: where ? t("alertSay.title", { who, where }) : who
            };
        };
        // The line the batch remembers, in one language whoever reads it.
        const said = sentence(englishPlaces).said;

        for (const found of rules) {
            // Nobody hears of a place their limit keeps them out of, however long
            // ago the rule was written; its conversation loses them too.
            const recipients = await thoseWhoMayHear(found.recipients, { camera: camera.id });
            if (recipients.length === 0) continue;
            const rule = { ...found, recipients };
            if (rule.channelId && recipients.length < found.recipients.length) {
                await syncMembers(rule.channelId, recipients);
            }
            // Per rule rather than per batch: a rule that names one camera and a
            // rule that covers the place are two different people asking, and
            // both are still told. It is the second copy of the sentence inside
            // one conversation that nobody needs.
            const line = `${rule.id}:${said}`;
            if (alreadySaid?.has(line)) continue;
            alreadySaid?.add(line);
            const channelId = await conversationFor(rule, rule.recipients[0] ?? null);
            // Written once into a conversation several people read, so in the
            // language of the first of them - the one it was opened for.
            const first = rule.recipients[0];
            const words = first ? await placesTFor(first) : englishPlaces;
            const text = words("alertSay.message", {
                said: sentence(words).said,
                href: eventHref(eventId)
            });
            await prisma.chatMessage.create({
                data: { channelId, kind: "system", authorId: null, body: text }
            });
            // Unlike a join notice, this one moves the conversation and lights
            // it: being told is the whole purpose, and a room that stays quiet
            // is a room somebody finds two days later.
            await prisma.chatChannel.update({
                where: { id: channelId },
                data: { lastMessageAt: new Date() }
            });
            // No actor: a camera saw it, not a person, so every recipient's tab
            // wakes rather than one of them skipping its own write.
            void publishChatChange({
                channelId,
                kind: "posted",
                actorId: "",
                audience: [...rule.recipients]
            }).catch((error) =>
                console.error("polaris: could not announce the alert message:", error)
            );

            // And the bell, for a rule that was asked for it. Through the
            // dispatcher rather than straight into the table, so it obeys the
            // routing each recipient set for Places - which is also how it
            // reaches their mail or a webhook without this knowing anything
            // about either.
            if (rule.notify) {
                await Promise.all(
                    rule.recipients.map(async (userId) =>
                        notify({
                            userId,
                            event: "places.alert",
                            title: sentence(await placesTFor(userId)).title,
                            body: rule.name,
                            href: eventHref(eventId),
                            metadata: { eventId, ruleId: rule.id }
                        })
                    )
                );
            }
        }
    } catch (error) {
        console.error("polaris: an alert could not be delivered:", error);
    }
}
