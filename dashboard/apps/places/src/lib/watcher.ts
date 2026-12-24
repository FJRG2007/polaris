/**
 * Listening to the cameras that do their own looking.
 *
 * This is the cheapest rung of the ladder and the one most houses should stay
 * on: the camera has already decided that something moved - it is doing that
 * whether or not Polaris exists - so Polaris subscribes and reads the decision
 * instead of looking at pixels. A camera on this rung costs one long-poll
 * connection and no CPU at all, which is what makes twenty of them affordable.
 *
 * Everything more expensive than this runs somewhere the owner chose, in the
 * vision worker (dashboard/services/vision), and reports back over HTTP. Nothing
 * in this process ever decodes video.
 *
 * One loop per camera, started when the server comes up and again whenever the
 * camera list changes. A camera that cannot be reached is retried on a slow
 * backoff rather than dropped: a camera that was unplugged for an afternoon
 * should come back on its own.
 */

import { prisma } from "@polaris/db";
import { withinHours } from "./detection";
import { parseDetection, cameraTarget } from "./cameras";
import { recordDetection, type Detection } from "./events";
import {
    createPullPoint,
    pullMessages,
    recentlySteered,
    OnvifError,
    type OnvifEndpoint
} from "./onvif";
import { host } from "@polaris/app-host";

const { isAppInstalled } = host.appsInstallPresence;

/** How long to wait after a camera refuses or disappears, before trying again.
 *  Long: a camera that is off is off, and hammering it helps nobody. */
const RETRY_MS = 60_000;

/** How often the camera list is re-read, so a camera added from a screen starts
 *  being watched without a restart. */
const RESCAN_MS = 30_000;

/** How often a watcher that is standing aside for somebody steering looks
 *  again. */
const STEERING_PAUSE_MS = 1000;

/** What each ONVIF topic means in the vocabulary events are written in.
 *
 *  Matched loosely on purpose: vendors spell these differently and add their own
 *  ("MyRuleDetector/PeopleDetect"), and the useful question is only which of the
 *  four things it is. Anything unrecognized is movement, which is what it always
 *  is underneath. */
export function kindForTopic(topic: string): Detection["kind"] {
    const text = topic.toLowerCase();
    if (text.includes("people") || text.includes("person") || text.includes("human"))
        return "person";
    if (text.includes("vehicle") || text.includes("car")) return "vehicle";
    if (text.includes("animal") || text.includes("pet")) return "animal";
    if (text.includes("face")) return "face";
    if (text.includes("tamper")) return "tamper";
    return "motion";
}

interface Watch {
    /** Canceled when the camera is removed or its settings change. */
    stop: () => void;
    /** What the loop was started for, so a change is noticed. */
    signature: string;
}

const watches = new Map<string, Watch>();
let started = false;

/**
 * Everything about a camera that, if changed, means the loop has to restart.
 *
 * Only what the subscription is made with. Not the row's `updatedAt`: the
 * availability sweep writes "seen just now" every minute, so every camera was
 * dropped and subscribed again every minute, losing what it reported in between
 * and leaving abandoned subscriptions behind on the camera.
 */
export function signatureOf(camera: {
    address: string;
    onvifPort: number | null;
    username: string | null;
    /** New whenever the password is written again. */
    secretNonce: Uint8Array | null;
    detector: string;
    enabled: boolean;
}): string {
    return [
        camera.address,
        camera.onvifPort,
        camera.username,
        camera.detector,
        camera.enabled,
        camera.secretNonce ? Array.from(camera.secretNonce).join(",") : ""
    ].join("|");
}

/**
 * Watch one camera's mailbox until told to stop.
 *
 * The subscription expires unless it is pulled from, and cameras forget them
 * freely, so a lost subscription is not an error - it is asked for again. What
 * counts as an error is the camera refusing, and that backs off.
 */
async function watchCamera(
    cameraId: string,
    endpoint: OnvifEndpoint,
    cancelled: () => boolean
): Promise<void> {
    let subscription: string | null = null;
    while (!cancelled()) {
        // Somebody is pointing this camera. A camera that answers one request
        // at a time would hold their arrow behind the pull, so the pull waits
        // instead: the subscription keeps what the camera notices meanwhile,
        // and most of it is the camera noticing itself move.
        if (recentlySteered(endpoint)) {
            await sleep(STEERING_PAUSE_MS);
            continue;
        }
        try {
            if (!subscription) {
                subscription = await createPullPoint(endpoint);
                if (!subscription) {
                    await sleep(RETRY_MS);
                    continue;
                }
            }
            const messages = await pullMessages(endpoint, subscription);
            if (cancelled()) return;
            // The camera reports both the start and the end of what it saw, and
            // both matter here: how long it lasted is the difference between a
            // person and a moth.
            for (const message of messages) {
                const kind = kindForTopic(message.topic);
                if (message.active) began(cameraId, kind);
                else await ended(cameraId, kind);
            }
            // A camera that reports a start and never a stop - some do, and some
            // simply stop being asked - must not leave something pending
            // forever. Anything that has outlasted its own settle window has
            // earned its event.
            await settleOverdue(cameraId);
        } catch (error) {
            // A camera that has forgotten the subscription says so as a fault, and
            // the next pass simply asks for a new one. One that did not answer,
            // or dropped the connection on an empty pull (a C210 does), still
            // has it: opening another would leave the first one occupying the
            // camera until it expires, and a camera that keeps only a few
            // refuses new ones once they are all taken.
            if (!(error instanceof OnvifError) || error.failure === "refused") subscription = null;
            if (!(error instanceof OnvifError)) await sleep(RETRY_MS);
            else await sleep(2000);
        }
    }
}

/**
 * What a camera says is happening right now, and since when.
 *
 * Nearly every false positive a camera reports is momentary: an insect crossing
 * the lens at night, a gust in a hedge, a lorry shaking the wall. All of them
 * start and stop within a second or two, so nothing is written down until the
 * camera has been saying it for as long as that camera's settle window - and
 * then it is written once.
 */
const pending = new Map<string, number>();

function pendingKey(cameraId: string, kind: string): string {
    return `${cameraId}:${kind}`;
}

function began(cameraId: string, kind: Detection["kind"]): void {
    const key = pendingKey(cameraId, kind);
    if (!pending.has(key)) pending.set(key, Date.now());
}

/** The camera says it stopped. Report it only if it lasted. */
async function ended(cameraId: string, kind: Detection["kind"]): Promise<void> {
    const key = pendingKey(cameraId, kind);
    const startedAt = pending.get(key);
    pending.delete(key);
    if (startedAt === undefined) return;
    const settle = (await settleWindow(cameraId)) * 1000;
    if (Date.now() - startedAt >= settle) await report(cameraId, kind);
}

/** Anything still going that has already outlasted its window. Reported now
 *  rather than when it stops, because somebody standing at a door for a minute
 *  should not be told about in a minute. */
async function settleOverdue(cameraId: string): Promise<void> {
    const settle = (await settleWindow(cameraId)) * 1000;
    for (const [key, startedAt] of pending) {
        if (!key.startsWith(`${cameraId}:`)) continue;
        if (Date.now() - startedAt < settle) continue;
        pending.delete(key);
        await report(cameraId, key.slice(cameraId.length + 1) as Detection["kind"]);
    }
}

/** How long this camera's movement has to last. */
async function settleWindow(cameraId: string): Promise<number> {
    const camera = await prisma.camera.findFirst({
        where: { id: cameraId },
        select: { detectionConfig: true }
    });
    return camera ? parseDetection(camera.detectionConfig).settleSeconds : 0;
}

/** Write a detection, if the camera's own window says it should be looking. */
async function report(cameraId: string, kind: Detection["kind"]): Promise<void> {
    const camera = await prisma.camera.findFirst({
        where: { id: cameraId },
        select: { detectionConfig: true }
    });
    if (!camera) return;
    // The hours are the owner's, so they are read in the server's local time,
    // which is the clock the house runs on.
    if (!withinHours(parseDetection(camera.detectionConfig), new Date().getHours())) return;
    await recordDetection({ cameraId, kind });
}

/** Wait, without holding the process open. A canceled watch is noticed by the
 *  check at the top of the loop rather than by cutting the wait short: the
 *  longest anybody waits for a stopped loop to notice is one backoff, and it is
 *  doing nothing in the meantime. */
function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms).unref?.();
    });
}

/** Start, stop and restart the loops so they match what is in the database. */
async function reconcile(): Promise<void> {
    // Places uninstalled: every camera stops being watched, and none is started.
    const cameras = !(await isAppInstalled("home"))
        ? []
        : await prisma.camera.findMany({
              where: {
                  enabled: true,
                  privacy: false,
                  detector: { notIn: ["none"] },
                  onvifPort: { not: null }
              },
              select: {
                  id: true,
                  address: true,
                  onvifPort: true,
                  username: true,
                  detector: true,
                  enabled: true,
                  secretNonce: true,
                  installedAppId: true
              }
          });
    const wanted = new Map(cameras.map((camera) => [camera.id, camera]));

    for (const [id, watch] of watches) {
        const camera = wanted.get(id);
        if (!camera || watch.signature !== signatureOf(camera)) {
            watch.stop();
            watches.delete(id);
        }
    }

    for (const [id, camera] of wanted) {
        if (watches.has(id)) continue;
        // The credential lives encrypted on the row, and the target is the one
        // thing that decrypts it.
        const target = await cameraTarget(camera.installedAppId, id).catch(() => null);
        if (!target?.onvifPort) continue;
        let stopped = false;
        const watch: Watch = { stop: () => (stopped = true), signature: signatureOf(camera) };
        watches.set(id, watch);
        void watchCamera(
            id,
            {
                address: target.address,
                port: target.onvifPort,
                username: target.username,
                password: target.password
            },
            () => stopped
        ).catch((error) => console.error("polaris: camera watch stopped:", error));
    }
}

/**
 * Begin watching, once per process.
 *
 * Started from instrumentation with everything else that runs on a timer. It
 * does nothing at all on an instance with no cameras, which is every instance
 * that has not installed Home.
 */
export function startCameraWatcher(): void {
    if (started) return;
    started = true;
    const tick = () =>
        void reconcile().catch((error) =>
            console.error("polaris: camera watcher could not reconcile:", error)
        );
    // Not immediately: boot is busy, and a camera that has been unwatched for a
    // week can wait another half minute.
    setTimeout(tick, 20_000).unref();
    setInterval(tick, RESCAN_MS).unref();
}
