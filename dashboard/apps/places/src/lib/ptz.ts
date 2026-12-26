/**
 * Pointing a camera somewhere else.
 *
 * Only some cameras move, and whether a particular one does is asked of it
 * rather than assumed from its make - a model that generally pans says nothing
 * about the one bolted to a wall bracket. What comes back decides whether the
 * arrows are drawn at all, because an arrow that does nothing is worse than no
 * arrow.
 *
 * Movement is continuous: the camera starts when the button goes down and keeps
 * going until it is told to stop. That is what a person holding an arrow
 * expects, and it is also the failure mode to respect - a camera left moving
 * keeps moving, so every start is paired with a stop, and the stop is sent on
 * release, on leaving the button, and when the page goes away.
 *
 * A Tapo camera can also be moved over its own API (`tapo-controls.ts`), which
 * has steps rather than a continuous move: a hold is one step after another
 * until it is let go. The C200 is moved that way first, since its ONVIF move is
 * the one that does not work; the other Tapos try ONVIF first. Whichever fails,
 * the other is tried, and what worked is remembered.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { cameraTarget } from "./cameras";
import { HomeError } from "./home-error";
import { hasNativePrivacy } from "./vendors";
import type { PtzAxes } from "./ptz-vector";
import * as tapo from "./tapo-controls";
import {
    getPresets,
    getProfiles,
    gotoPreset,
    removePreset,
    setPreset,
    ptzMove,
    ptzStop,
    OnvifError,
    type OnvifEndpoint
} from "./onvif";

/** How fast, as a fraction of the camera's own top speed. Deliberately not
 *  configurable: half speed is controllable on every camera anybody owns, and
 *  full speed on a cheap one overshoots the doorway every time. */
const SPEED = 0.5;

/** The camera's main profile token, which every PTZ call has to name.
 *
 *  Held for a few minutes: it never changes while a camera is a camera, and
 *  asking for it before every arrow press would put a round trip in front of
 *  something that has to feel immediate. */
const profiles = new Map<string, { token: string; at: number }>();
const PROFILE_TTL_MS = 5 * 60_000;

interface Controls {
    endpoint: OnvifEndpoint;
    profileToken: string;
}

type Driver = "onvif" | "tapo";

/** Models whose own API is tried before ONVIF. */
const TAPO_API_FIRST: ReadonlySet<string> = new Set(["tapo-c200"]);

/** What moved each camera last, so a driver that fails is not tried first on
 *  every press. */
const workingDriver = new Map<string, { driver: Driver; at: number }>();
const DRIVER_TTL_MS = 10 * 60_000;

/** The ways to move one camera, best first. */
async function driversFor(installedAppId: string, cameraId: string): Promise<Driver[]> {
    const row = await prisma.camera.findFirst({
        where: { id: cameraId, installedAppId },
        select: { vendor: true, modelId: true }
    });
    const order: Driver[] =
        row === null || !hasNativePrivacy(row.vendor)
            ? ["onvif"]
            : TAPO_API_FIRST.has(row.modelId ?? "")
              ? ["tapo", "onvif"]
              : ["onvif", "tapo"];
    const known = workingDriver.get(cameraId);
    if (!known || Date.now() - known.at >= DRIVER_TTL_MS || !order.includes(known.driver))
        return order;
    return [known.driver, ...order.filter((driver) => driver !== known.driver)];
}

/** What is needed to command one camera, or null when it does not speak ONVIF. */
async function controlsFor(installedAppId: string, cameraId: string): Promise<Controls | null> {
    const target = await cameraTarget(installedAppId, cameraId);
    if (!target?.onvifPort) return null;
    const endpoint: OnvifEndpoint = {
        address: target.address,
        port: target.onvifPort,
        username: target.username,
        password: target.password
    };
    const cached = profiles.get(cameraId);
    if (cached && Date.now() - cached.at < PROFILE_TTL_MS) {
        return { endpoint, profileToken: cached.token };
    }
    const found = await getProfiles(endpoint);
    const token = found[0]?.token;
    if (!token) return null;
    profiles.set(cameraId, { token, at: Date.now() });
    return { endpoint, profileToken: token };
}

/**
 * What each camera was last asked to do, so a start that answers late can tell
 * whether it was overtaken.
 *
 * The press and the release are separate requests, and on a slow camera the
 * release can reach Polaris - and its stop the camera - before the start has
 * been answered. A camera that takes the start after the stop is a camera left
 * moving with nobody holding the arrow, so a start that comes back to find a
 * stop was asked for since is followed by another stop.
 */
const lastAsked = new Map<string, { readonly press: number; readonly stopped: boolean }>();
let presses = 0;

/** Whether a start that has just been answered must be followed by a stop:
 *  the last thing asked of this camera since was a stop. Pure for the test. */
export function overtakenByStop(
    asked: { readonly press: number; readonly stopped: boolean } | undefined,
    press: number
): boolean {
    return asked !== undefined && asked.press === press && asked.stopped;
}

/** A start that ran into trouble, in the words the screen shows. */
function moveFailure(error: unknown): never {
    if (error instanceof OnvifError && error.failure === "timeout") {
        throw new HomeError("The camera did not take that move in time and was told to stop");
    }
    if (error instanceof OnvifError && error.failure === "unreachable") {
        throw new HomeError("Could not reach the camera to move it");
    }
    throw error;
}

/** Which press of which pad, so what arrives out of order can be told apart. */
export interface PtzOrder {
    readonly client: string;
    readonly seq: number;
}

/** The last stop heard from each pad, per camera, oldest dropped past a bound. */
const stoppedAt = new Map<string, number>();
const STOPS_HELD = 1000;
/** How many stops each camera has been sent. */
const stops = new Map<string, number>();
/** Moves still waiting for their answer, so repeats do not queue behind a slow
 *  camera. */
const inFlight = new Set<string>();
/** Cameras being stepped over the Tapo API, and until when without a repeat. */
const stepping = new Map<string, { pan: number; tilt: number; until: number }>();
export const STEP_LEASE_MS = 2500;

async function onvifMove(
    installedAppId: string,
    cameraId: string,
    axes: PtzAxes,
    press: number
): Promise<void> {
    const controls = await controlsFor(installedAppId, cameraId);
    if (!controls) throw new HomeError("This camera does not move");
    try {
        await ptzMove(controls.endpoint, controls.profileToken, {
            pan: axes.pan * SPEED,
            tilt: axes.tilt * SPEED,
            zoom: axes.zoom * SPEED
        });
    } catch (error) {
        // A start nobody heard back from may still be carried out, after
        // whatever stop the release sent. Another stop goes behind it, so a
        // camera that queues its requests stops after it moves.
        if (error instanceof OnvifError && error.failure !== "refused") {
            await ptzStop(controls.endpoint, controls.profileToken).catch(() => undefined);
        }
        throw error;
    }
    if (overtakenByStop(lastAsked.get(cameraId), press)) {
        await ptzStop(controls.endpoint, controls.profileToken).catch(() => undefined);
    }
}

async function tapoMove(
    installedAppId: string,
    cameraId: string,
    axes: PtzAxes,
    stopsBefore: number
): Promise<void> {
    if (axes.pan === 0 && axes.tilt === 0) throw new HomeError("This camera does not move");
    const running = stepping.get(cameraId);
    const lease = { pan: axes.pan, tilt: axes.tilt, until: Date.now() + STEP_LEASE_MS };
    // Released while this was on its way: the first step is still taken (a tap),
    // with no lease for a second one.
    const released = (stops.get(cameraId) ?? 0) !== stopsBefore;
    if (released && running) return;
    if (!released) stepping.set(cameraId, lease);
    // Already stepping: the loop reads the new heading on its next step.
    if (running && running.until > Date.now()) return;
    try {
        await tapo.tapoDrive(installedAppId, cameraId, axes, () => {
            const now = stepping.get(cameraId);
            return now && now.until > Date.now() ? now : null;
        });
    } catch (error) {
        stepping.delete(cameraId);
        throw error;
    }
}

/** Start or keep moving. Pair it with `stop`. */
export async function move(
    installedAppId: string,
    cameraId: string,
    axes: PtzAxes,
    order?: PtzOrder & { readonly held?: boolean }
): Promise<void> {
    if (order && (stoppedAt.get(`${cameraId}:${order.client}`) ?? 0) >= order.seq) return;
    const flight = `${cameraId}:${axes.pan}:${axes.tilt}:${axes.zoom}`;
    if (order?.held && inFlight.has(flight)) return;
    // Recorded before anything is awaited, so a release that arrives while the
    // camera's profile is still being looked up already counts as after it.
    presses += 1;
    const press = presses;
    const stopsBefore = stops.get(cameraId) ?? 0;
    lastAsked.set(cameraId, { press, stopped: false });
    inFlight.add(flight);
    try {
        let failure: unknown = null;
        for (const driver of await driversFor(installedAppId, cameraId)) {
            // Released while the driver before this one was being tried.
            if (failure && overtakenByStop(lastAsked.get(cameraId), press)) break;
            try {
                if (driver === "tapo") await tapoMove(installedAppId, cameraId, axes, stopsBefore);
                else await onvifMove(installedAppId, cameraId, axes, press);
                workingDriver.set(cameraId, { driver, at: Date.now() });
                return;
            } catch (error) {
                failure = error;
                // A camera that did not answer in time may yet move: trying
                // another way behind it would only add travel.
                if (error instanceof OnvifError && error.failure === "timeout") break;
            }
        }
        if (failure) moveFailure(failure);
    } finally {
        inFlight.delete(flight);
    }
}

/** Stop moving. Never refuses loudly: a stop that fails because the camera has
 *  already stopped is the state we were asking for, and the one thing worse than
 *  a failed stop is a screen that hides it behind an error. */
export async function stop(
    installedAppId: string,
    cameraId: string,
    order?: PtzOrder
): Promise<void> {
    stops.set(cameraId, (stops.get(cameraId) ?? 0) + 1);
    if (order) {
        const key = `${cameraId}:${order.client}`;
        stoppedAt.delete(key);
        stoppedAt.set(key, order.seq);
        if (stoppedAt.size > STOPS_HELD) stoppedAt.delete(stoppedAt.keys().next().value!);
    }
    const asked = lastAsked.get(cameraId);
    if (asked) lastAsked.set(cameraId, { press: asked.press, stopped: true });
    // Stepping over the camera's own API has nothing to stop on ONVIF.
    if (stepping.delete(cameraId)) return;
    const controls = await controlsFor(installedAppId, cameraId);
    if (!controls) return;
    await ptzStop(controls.endpoint, controls.profileToken).catch(() => undefined);
}

/** The positions already saved on the camera itself. Polaris keeps none of its
 *  own: the camera remembers them, and it is the thing that has to reach them. */
export async function presets(
    installedAppId: string,
    cameraId: string
): Promise<{ token: string; name: string }[]> {
    const drivers = await driversFor(installedAppId, cameraId);
    const controls = drivers[0] === "tapo" ? null : await controlsFor(installedAppId, cameraId);
    if (!controls) {
        if (!drivers.includes("tapo")) return [];
        const found = await tapo.tapoControls(installedAppId, cameraId).catch(() => null);
        return (found?.presets ?? []).map((preset) => ({ token: preset.id, name: preset.name }));
    }
    return getPresets(controls.endpoint, controls.profileToken).catch(() => []);
}

export async function goTo(
    installedAppId: string,
    cameraId: string,
    preset: string
): Promise<void> {
    const drivers = await driversFor(installedAppId, cameraId);
    const controls = drivers[0] === "tapo" ? null : await controlsFor(installedAppId, cameraId);
    if (!controls) {
        if (!drivers.includes("tapo")) throw new HomeError("This camera does not move");
        await tapo.tapoCommand(installedAppId, cameraId, { kind: "preset", id: preset });
        return;
    }
    await gotoPreset(controls.endpoint, controls.profileToken, preset);
}

/** The name the privacy position is saved under on the camera, so it is
 *  recognizable in the camera's own app. */
const PRIVACY_PRESET_NAME = "Polaris privacy";

/** The saved token when the preset behind it is the one Polaris made. A
 *  position somebody chose from the camera's own list is theirs: it is never
 *  overwritten or removed. */
async function ownPreset(
    controls: { endpoint: Parameters<typeof getPresets>[0]; profileToken: string },
    token: string | null
): Promise<string | null> {
    if (!token) return null;
    const list = await getPresets(controls.endpoint, controls.profileToken).catch(() => []);
    return list.some((each) => each.token === token && each.name === PRIVACY_PRESET_NAME)
        ? token
        : null;
}

async function privacyRow(installedAppId: string, cameraId: string) {
    const row = await prisma.camera.findFirst({
        where: { id: cameraId, installedAppId },
        select: { vendor: true, privacyPreset: true }
    });
    if (!row) throw new HomeError("Camera not found");
    // A camera with a privacy mode of its own is switched itself; Polaris never
    // points it anywhere for privacy.
    if (hasNativePrivacy(row.vendor)) throw new HomeError("This camera has its own privacy mode");
    return row;
}

/**
 * Where the camera points now becomes where it turns when it goes private:
 * saved as a preset on the camera (the one saved before is moved, not
 * duplicated) and its token stored. Answers the token.
 */
export async function savePrivacyPosition(
    installedAppId: string,
    cameraId: string
): Promise<string> {
    const row = await privacyRow(installedAppId, cameraId);
    const controls = await controlsFor(installedAppId, cameraId);
    if (!controls) throw new HomeError("This camera does not move");
    let token: string;
    try {
        token = await setPreset(
            controls.endpoint,
            controls.profileToken,
            PRIVACY_PRESET_NAME,
            await ownPreset(controls, row.privacyPreset)
        );
    } catch (error) {
        if (error instanceof OnvifError && error.failure !== "refused")
            throw new HomeError("Could not reach the camera to move it");
        throw new HomeError("The camera would not save that position");
    }
    await prisma.camera.update({ where: { id: cameraId }, data: { privacyPreset: token } });
    return token;
}

/** Forget the privacy position. The preset is taken off the camera too, best
 *  effort: a camera that cannot be reached still stops being turned. */
export async function clearPrivacyPosition(
    installedAppId: string,
    cameraId: string
): Promise<void> {
    const row = await privacyRow(installedAppId, cameraId);
    if (!row.privacyPreset) return;
    const controls = await controlsFor(installedAppId, cameraId).catch(() => null);
    const own = controls ? await ownPreset(controls, row.privacyPreset) : null;
    if (controls && own)
        await removePreset(controls.endpoint, controls.profileToken, own).catch(() => undefined);
    await prisma.camera.update({ where: { id: cameraId }, data: { privacyPreset: null } });
}

/** Store where the camera turns as privacy goes on and off. Each must be a
 *  position the camera holds now; null leaves the camera where it is. */
export async function setPrivacyPositions(
    installedAppId: string,
    cameraId: string,
    on: string | null,
    off: string | null
): Promise<void> {
    const row = await prisma.camera.findFirst({
        where: { id: cameraId, installedAppId },
        select: { id: true }
    });
    if (!row) throw new HomeError("Camera not found");
    if (on || off) {
        const known = new Set((await presets(installedAppId, cameraId)).map((each) => each.token));
        if ([on, off].some((token) => token && !known.has(token)))
            throw new HomeError("The camera does not have that position");
    }
    await prisma.camera.update({
        where: { id: cameraId },
        data: { privacyPreset: on, publicPreset: off }
    });
}
