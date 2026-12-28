"use server";

/**
 * Everything the Home screens call.
 *
 * Three gates, and which one applies is the whole permission model: looking at a
 * camera is `home.read`, pointing one is `home.control`, and deciding what
 * Polaris connects to is `home.manage` - which is administrative on purpose,
 * because adding a camera is the one place somebody can aim the server at an
 * address of their choosing.
 *
 * Failures come back as `{ error }` rather than thrown: every caller is a panel
 * with a line to put it on, and a camera's own refusal ("not authorized") is the
 * most useful sentence anybody gets here. What never comes back is the camera's
 * password or the relay's address.
 */

import { listed, markLiveRefused, placesLimit, requireCameras } from "../lib/limit";
import type { z } from "zod";
import { z as zod } from "zod";
import { dismissBanner } from "../lib/account-dismissals";
import * as ptz from "../lib/ptz";
import * as live from "../lib/live";
import { cookies } from "next/headers";
import * as relay from "../lib/relay";
import { untilTrue, untilWoken } from "../lib/camera-wake";
import { wakeForViewing } from "../lib/camera-wake-open";
import { sleepsOnLan, wakeOnLan } from "../lib/camera-lan-wake";
import { drawsFromBattery } from "../lib/camera-models";
import * as routing from "../lib/route-manager";
import { revalidatePath } from "next/cache";
import * as events from "../lib/events";
import * as timeline from "../lib/timeline";
import { type ClipRange, RANGE_CEILING, SAVE_CEILING } from "../lib/timeline-model";
import * as alerts from "../lib/alerts";
import * as places from "../lib/places";
import type { Coordinate, LanDetails } from "@polaris/core";
import * as cameraFind from "../lib/camera-find";
import { addressDetails, listAccountNetworks, type AccountNetwork } from "../lib/network-details";
import { assignRoom, listPlaceHardware, reachesListed } from "../lib/place-hardware";
import { HARDWARE_KINDS, type HardwareView } from "../lib/device-list";
import { NearbyRefusal, reportedLocation, type NearbyRefused } from "../lib/nearby";
import { normalizePlaceLocation, placeLocationSchema } from "../lib/place-kinds";
import * as people from "../lib/people";
import * as rooms from "../lib/rooms";
import * as labels from "../lib/labels";
import * as lightGroups from "../lib/light-groups";
import * as lightGroupKinds from "../lib/light-group-kinds";
import { replaceDevice } from "../lib/device-replace";
import * as automations from "../lib/automations";
import * as devices from "../lib/devices";
import * as devicePage from "../lib/device-page";
import { devicePageSchema, kindHeadings } from "../lib/device-page-query";
import * as readings from "../lib/readings";
import * as readingKinds from "../lib/reading-kinds";
import { operateFromBrowser, type OperateAnswer } from "../lib/device-operation";
import * as cameras from "../lib/cameras";
import * as privacy from "../lib/privacy";
import * as tapoControls from "../lib/tapo-controls";
import * as talk from "../lib/talk";
import * as matter from "../lib/matter-bridge";
import { MATTER_VENDOR, leavesMatterBridge } from "../lib/matter-code";
import { MATTER } from "../lib/drivers/matter";
import { tapoCommandSchema, type TapoControls } from "../lib/camera-control-kinds";
import * as cameraSets from "../lib/camera-sets";
import {
    cameraIdsSchema,
    cameraSetInputSchema,
    normalizeCameraSetInput,
    parseTarget,
    type CameraPrivacy,
    type CameraSetView
} from "../lib/privacy-kinds";
import * as schemas from "../lib/schemas";
import { probeCamera } from "../lib/onvif";
import { streamPathOf } from "../lib/stream-path";
import { HomeError } from "../lib/home-error";
import * as recording from "../lib/recording";
import { footageTarget } from "../lib/stills";
import { cameraVendor } from "../lib/vendors";
import { faceImageType } from "../lib/face-image";
import * as cameraZones from "../lib/camera-zones";
import { ensureVisionWorker } from "../lib/vision";
import * as defaults from "../lib/detection-defaults";
import { LOCAL_TARGET, marksForClip, type ClipMark } from "@polaris/core";
import * as deviceAccounts from "../lib/device-accounts";
import * as localBroker from "../lib/local-broker";
import * as deviceConnections from "../lib/device-connections";
import { cameraActivity, type CameraActivity } from "../lib/vision-activity";
import { REACH_TIMEOUT_MS, discoverCameras, portOpen } from "../lib/discovery";
import { managesHome, requireHome, requireHomeInstall, requireHomeShared } from "../lib/access";
import { LOCAL_MACHINE, needsSomewhereToRun, type Detector } from "../lib/detection";
import type { DeviceAction, DeviceEventView, DeviceView } from "../lib/device-kinds";
import { deviceCommandSchema, groupText } from "../lib/device-kinds";
import { currentPlace, PLACE_COOKIE, PLACE_COOKIE_MAX_AGE } from "../lib/current-place";
import { openPlaceShelf } from "../lib/shelf";
import { onlyReachable, reachesDevice, type PlacesReach } from "../lib/sharing";
import { seenBy } from "../lib/reach-view";
import {
    faceEndpoint,
    faceRecognitionSettings,
    installRecognizer,
    setFaceEnabled,
    setFaceRecognition
} from "../lib/recognizer";
import { host } from "@polaris/app-host";
import type { MessageParams } from "@polaris/core";
import { placesT } from "../lib/i18n";
import type { PlacesKey } from "../../messages";
import type {
    DiscoveredUnit,
    PairingAsked,
    PairingFoundIn,
    PairingLookup,
    PairingNext
} from "../lib/drivers/contract";
import { placesRefusalText } from "../lib/refusal-text";
import { guard, openPlaceId, overHouse, overLimit } from "../lib/action-guard";
import * as favorites from "../lib/favorites";
import { ORDER_LIMIT } from "../lib/device-order";
import * as deviceOrder from "../lib/device-order-store";
import { connectionWords } from "../lib/device-connections";

const { requireUser } = host.session;
const { readServerOptions } = host.serverOptions;
const { recordAudit } = host.auditService;
const { storageTargetOptions } = host.storageTarget;

const PATH = "/places";

/** A sentence of the action's own, in the language of whoever asked. */
async function say(key: PlacesKey, params?: MessageParams): Promise<string> {
    return (await placesT())(key, params);
}

/** A schema's first complaint in the reader's words, or the fallback when it
 *  gave none. */
async function schemaSay(message: string | undefined, fallback: PlacesKey): Promise<string> {
    const t = await placesT();
    return message ? placesRefusalText(t, message) : t(fallback);
}

const cameraIdSchema = zod.string().uuid();
const ptzPresetSchema = zod.object({
    cameraId: cameraIdSchema,
    preset: zod.string().trim().min(1).max(200)
});

/** Presses per minute, per person and camera. A siren is a few presses a
 *  minute at most; arrows are held and tapped, so they get room. Talking is
 *  started and stopped by hand, a few times a minute at the most. */
const CONTROL_LIMITS = { siren: 6, ptz: 120, setting: 30, talk: 10, hint: 20, find: 4 } as const;

async function withinControlLimit(
    kind: keyof typeof CONTROL_LIMITS,
    userId: string,
    cameraId: string
): Promise<boolean> {
    const limited = await host.rateLimitService.rateLimit(
        `places-camera-${kind}:${userId}:${cameraId}`,
        CONTROL_LIMITS[kind],
        60_000
    );
    return limited.ok;
}

/** Where a camera is on the network. `home.manage`: a camera lent to somebody
 *  shows them its picture, not this. */
export async function cameraNetworkAction(id: unknown): Promise<{
    details?: LanDetails | null;
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const parsed = zod.string().uuid().safeParse(id);
    if (!parsed.success) return { details: null };
    const over = await overLimit(user.id, "edit", { camera: parsed.data });
    if (over) return { error: over };
    const result = await guard(async () => {
        const camera = await cameras.getCamera(install.id, parsed.data);
        return camera ? addressDetails(camera.address) : null;
    });
    return result.error ? { error: result.error } : { details: result.value };
}

/** Whether a camera's stored address answers and, when it does not, where its
 *  MAC answers now. `home.manage`: it dials the network. */
export async function cameraAddressHintAction(id: unknown): Promise<{
    hint?: cameraFind.AddressHint;
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const parsed = cameraIdSchema.safeParse(id);
    if (!parsed.success) return { error: await say("actions.someWrong") };
    if (!(await withinControlLimit("hint", user.id, parsed.data)))
        return { error: await say("refusals.linkTooMany") };
    const over = await overLimit(user.id, "edit", { camera: parsed.data });
    if (over) return { error: over };
    const result = await guard(async () => {
        const camera = await cameras.getCamera(install.id, parsed.data);
        return camera ? cameraFind.addressHint(camera) : null;
    });
    return result.error || !result.value ? { error: result.error } : { hint: result.value };
}

/** Devices on the reached networks with a camera's port open, for one whose
 *  MAC is not known. */
export async function findCameraAction(id: unknown): Promise<{
    found?: cameraFind.FoundDevice[];
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const parsed = cameraIdSchema.safeParse(id);
    if (!parsed.success) return { error: await say("actions.someWrong") };
    if (!(await withinControlLimit("find", user.id, parsed.data)))
        return { error: await say("refusals.linkTooMany") };
    const over = await overLimit(user.id, "edit", { camera: parsed.data });
    if (over) return { error: over };
    const result = await guard(async () => {
        const camera = await cameras.getCamera(install.id, parsed.data);
        return camera ? cameraFind.findByPort(camera.rtspPort, camera.address) : [];
    });
    return result.error ? { error: result.error } : { found: result.value };
}

/** Where each account reached on the network is. One with no address gives
 *  nothing, which is every device behind a maker's cloud. */
export async function accountNetworksAction(): Promise<{
    networks?: AccountNetwork[];
    error?: string;
}> {
    const { install } = await requireHome("home.manage");
    const result = await guard(async () =>
        listAccountNetworks(await deviceAccounts.listAccounts(install.id))
    );
    return result.error ? { error: result.error } : { networks: result.value };
}

export async function listCamerasAction(): Promise<{
    cameras?: cameras.CameraView[];
    error?: string;
}> {
    // A visitor lent one camera is here too, and sees that one. Somebody who
    // lives here holds `home.read` and `onlyReachable` hands the list straight
    // back, so this costs them nothing.
    const { user, install, reach } = await requireHomeShared();
    const result = await guard(async () => {
        const { current } = await currentPlace(install.id);
        const list = await cameras.listCameras(install.id, current.id);
        return markLiveRefused(
            user.id,
            cameras.addressesFor(
                onlyReachable(list, seenBy(reach, "cameras")),
                await managesHome(user, reach)
            )
        );
    });
    return result.error ? { error: result.error } : { cameras: result.value };
}

/** The cameras, UPSes and NASes at the place being looked at, for the devices
 *  list: each only to whoever may open it. */
export async function listPlaceHardwareAction(): Promise<{
    hardware?: HardwareView[];
    error?: string;
}> {
    const { user, install, reach } = await requireHomeShared();
    const result = await guard(async () => {
        const { current } = await currentPlace(install.id);
        return listPlaceHardware(
            install.id,
            current.id,
            user,
            reach,
            await managesHome(user, reach)
        );
    });
    return result.error ? { error: result.error } : { hardware: result.value };
}

const roomAssignmentSchema = zod.object({
    kind: zod.enum(["device", ...HARDWARE_KINDS]),
    id: zod.string().uuid(),
    roomId: zod.string().uuid().nullable()
});

/** Put a device, camera, UPS or NAS in one of its place's rooms, or in none. */
export async function assignRoomAction(input: unknown): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const parsed = roomAssignmentSchema.safeParse(input);
    if (!parsed.success) return { error: await schemaSay(undefined, "actions.checkDetails") };
    const { kind, id, roomId } = parsed.data;
    const over = await overLimit(user.id, "edit", { camera: kind === "camera" ? id : null, device: kind === "device" ? id : null, room: roomId });
    if (over) return { error: over };
    const result = await guard(() => assignRoom(install.id, user, kind, id, roomId));
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.room.assign",
        targetType: kind === "device" ? "placeDevice" : kind,
        targetId: id
    });
    return {};
}

/** Remember which place this person is looking at. Not authorization: it narrows
 *  what is listed, and every screen still resolves what they may do. */
export async function choosePlaceAction(placeId: string): Promise<{ error?: string }> {
    const { user, install, reach } = await requireHomeShared();
    const over = await overLimit(user.id, "view", { place: String(placeId) });
    if (over) return { error: over };
    const result = await guard(async () => {
        // Somebody who lives here chooses among the open workspace's places; a
        // visitor among whatever holds what they were lent.
        const shelf = reach.everything ? await openPlaceShelf(user) : undefined;
        const place = await places.getPlace(install.id, String(placeId), shelf);
        if (!place) throw new Error("No such place");
        // A visitor may only stand in a place that holds something of theirs.
        // Otherwise the switcher is a way to read every property's address.
        const allowed = await reachablePlaces(install.id, reach, [place]);
        if (allowed.length === 0) throw new HomeError("You do not have access to that");
        (await cookies()).set(PLACE_COOKIE, place.id, {
            path: "/",
            maxAge: PLACE_COOKIE_MAX_AGE,
            sameSite: "lax"
        });
    });
    if (result.error) return { error: result.error };
    revalidatePath(PATH);
    return {};
}

export async function listPlacesAction(): Promise<{ places?: places.PlaceView[]; error?: string }> {
    const { user, install, reach } = await requireHomeShared();
    const result = await guard(async () => {
        const shelf = reach.everything ? await openPlaceShelf(user) : undefined;
        const only = listed(await placesLimit(user.id), "view");
        return reachablePlaces(install.id, reach, await places.listPlaces(install.id, shelf, only));
    });
    return result.error ? { error: result.error } : { places: result.value };
}

/** The places somebody may be told about: all of them for the house's own
 *  people, and only the ones holding something they were lent for a visitor. */
async function reachablePlaces(
    installId: string,
    reach: PlacesReach,
    all: places.PlaceView[]
): Promise<places.PlaceView[]> {
    if (reach.everything) return all;
    return places.placesHolding(
        installId,
        all,
        [...reach.cameras.keys()],
        [...reach.devices.keys()]
    );
}

export async function savePlaceAction(
    id: string | null,
    input: { name: string; kind: string; address: string; location?: unknown }
): Promise<{ place?: places.PlaceView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    // Absent leaves the coordinate alone, so a caller from before it existed
    // cannot clear one by not knowing about it.
    let location: Coordinate | null | undefined;
    if (input && "location" in input && input.location !== undefined) {
        const parsed = placeLocationSchema.safeParse(normalizePlaceLocation(input.location));
        if (!parsed.success) return { error: await say("actions.placeLocation") };
        location = parsed.data;
    }
    const shape = {
        name: String(input?.name ?? ""),
        kind: String(input?.kind ?? "other"),
        address: String(input?.address ?? ""),
        ...(location !== undefined ? { location } : {})
    };
    const over = id
        ? await overLimit(user.id, "manage", { place: String(id) })
        : await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(async () => {
        const shelf = await openPlaceShelf(user);
        return id
            ? places.updatePlace(install.id, id, shape, shelf)
            : places.createPlace(install.id, shape, shelf);
    });
    if (result.error || !result.value)
        return { error: result.error ?? (await say("actions.placeNotSaved")) };
    revalidatePath(PATH);
    return { place: result.value };
}

/** Set where a place is, and nothing else about it: the sun block's own
 *  button, which has a coordinate and no name to send. */
export async function savePlaceLocationAction(
    id: string,
    location: unknown
): Promise<{ location?: Coordinate | null; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const parsed = placeLocationSchema.safeParse(normalizePlaceLocation(location));
    if (!parsed.success) return { error: await say("actions.placeLocation") };
    const over = await overLimit(user.id, "manage", { place: String(id) });
    if (over) return { error: over };
    const result = await guard(async () =>
        places.setPlaceLocation(install.id, String(id), parsed.data, await openPlaceShelf(user))
    );
    if (result.error || result.value === undefined)
        return { error: result.error ?? (await say("actions.placeNotSaved")) };
    revalidatePath(PATH);
    return { location: result.value };
}

export async function deletePlaceAction(id: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "manage", { place: id });
    if (over) return { error: over };
    const result = await guard(async () =>
        places.deletePlace(install.id, id, await openPlaceShelf(user))
    );
    if (result.error) return { error: result.error };
    revalidatePath(PATH);
    return {};
}

/** Everybody who could be told about something, for the alert form. Names and
 *  ids only - an alert names people, and that is all it needs of them. */
export async function listRecipientsAction(): Promise<{
    people?: { id: string; name: string }[];
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { place: await openPlaceId(install.id) });
    if (over) return { error: over };
    const result = await guard(async () => {
        const { prisma } = await import("@polaris/db");
        return prisma.user.findMany({
            orderBy: { name: "asc" },
            select: { id: true, name: true },
            take: 200
        });
    });
    return result.error ? { error: result.error } : { people: result.value };
}

export async function listAlertsAction(): Promise<{
    rules?: alerts.AlertRuleView[];
    error?: string;
}> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "recordings", { place: await openPlaceId(install.id) });
    if (over) return { error: over };
    const result = await guard(async () =>
        alerts.listAlertRules(install.id, (await currentPlace(install.id)).current.id)
    );
    return result.error ? { error: result.error } : { rules: result.value };
}

/**
 * Write or change an alert.
 *
 * `home.manage`, because an alert names other people and puts a conversation in
 * their sidebar. Being told about your own house is everyday; deciding who else
 * gets woken up at three in the morning is not.
 */
export async function saveAlertAction(
    id: string | null,
    input: unknown
): Promise<{ rule?: alerts.AlertRuleView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const parsed = schemas.alertRuleInputSchema.safeParse(input ?? {});
    if (!parsed.success) {
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.someWrong") };
    }
    const over = await overLimit(user.id, "edit", { alert: id, camera: parsed.data.cameraId, place: parsed.data.placeId ?? (id ? null : await openPlaceId(install.id)) });
    if (over) return { error: over };
    const result = await guard(async () => {
        // A rule with no place is one that watches everywhere, which is a
        // deliberate choice rather than a side effect of the switcher.
        const placeId = parsed.data.placeId ?? (await currentPlace(install.id)).current.id;
        return alerts.saveAlertRule(install.id, id, user.id, { ...parsed.data, placeId });
    });
    if (result.error || !result.value)
        return { error: result.error ?? (await say("actions.alertNotSaved")) };
    revalidatePath(`${PATH}/alerts`);
    return { rule: result.value };
}

export async function deleteAlertAction(id: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { alert: id });
    if (over) return { error: over };
    const result = await guard(() => alerts.deleteAlertRule(install.id, id));
    if (result.error) return { error: result.error };
    revalidatePath(`${PATH}/alerts`);
    return {};
}

/** What a new camera starts out believing about movement, and setting it. */
export async function detectionDefaultsAction(): Promise<{
    defaults?: defaults.DetectionDefaults;
    error?: string;
}> {
    await requireHome("home.read");
    const result = await guard(() => defaults.detectionDefaults());
    return result.error ? { error: result.error } : { defaults: result.value };
}

export async function setDetectionDefaultsAction(input: {
    sensitivity: number;
    settleSeconds: number;
    minGapSeconds: number;
}): Promise<{ error?: string }> {
    const { user } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() => defaults.setDetectionDefaults(input));
    return result.error ? { error: result.error } : {};
}

/** The disks a camera's footage can be pointed at: whatever Polaris is set to by
 *  default, this server, or any storage connection it has. */
export async function listStorageOptionsAction(): Promise<{
    options?: { id: string; label: string }[];
    error?: string;
}> {
    await requireHome("home.read");
    const t = await placesT();
    const result = await guard(async () => {
        const [fallback, connections] = await Promise.all([
            footageTarget(null),
            storageTargetOptions()
        ]);
        return [
            { id: "", label: t("actions.defaultStorage", { name: fallback.name }) },
            { id: LOCAL_TARGET, label: t("actions.thisServer") },
            ...connections.map((connection) => ({ id: connection.id, label: connection.name }))
        ];
    });
    return result.error ? { error: result.error } : { options: result.value };
}

/** One machine as a picker shows it. */
export interface MachineOption {
    id: string;
    name: string;
    address: string;
}

const machineOptionsInput = zod
    .object({
        query: zod.string().trim().max(120).default(""),
        cursor: zod.string().max(2048).nullable().default(null),
        /** Read these back by id - how a picker names what is chosen. */
        ids: zod
            .array(zod.union([zod.string().uuid(), zod.literal(LOCAL_MACHINE)]))
            .min(1)
            .max(50)
            .optional(),
        /** Offer the machine Polaris runs on first. */
        includeLocal: zod.boolean().default(false)
    })
    .strict();

const MACHINE_PAGE = 50;

/**
 * The machines a camera can be reached from, or have its detection run on, a
 * page at a time: the house owner's servers searched on the server, with the
 * machine Polaris runs on first where the screen offers it.
 */
export async function machineOptionsAction(
    input: unknown
): Promise<{ items: MachineOption[]; next: string | null } | { error: string }> {
    const { install } = await requireHome("home.read");
    const t = await placesT();
    const parsed = machineOptionsInput.safeParse(input);
    if (!parsed.success) return { error: t("refusals.failed") };
    const request = parsed.data;
    const result = await guard(async () => {
        const ids = request.ids?.filter((id) => id !== LOCAL_MACHINE);
        const page =
            ids && ids.length === 0
                ? { items: [], next: null }
                : await readServerOptions(install.ownerId, {
                      query: request.query,
                      cursor: request.cursor,
                      limit: MACHINE_PAGE,
                      ids,
                      filter: {}
                  });
        const items: MachineOption[] = page.items.map((server) => ({
            id: server.id,
            name: server.name,
            address: server.address
        }));
        const local = { id: LOCAL_MACHINE, name: t("actions.thisMachine"), address: "" };
        const wantsLocal =
            request.includeLocal &&
            request.cursor === null &&
            (request.ids
                ? request.ids.includes(LOCAL_MACHINE)
                : local.name.toLowerCase().includes(request.query.toLowerCase()));
        return { items: wantsLocal ? [local, ...items] : items, next: page.next };
    });
    return result.value ?? { error: result.error ?? t("refusals.failed") };
}

/**
 * Ask a camera what it is, before anybody commits to adding it.
 *
 * The answer replaces the guesses: a make's stream paths are a starting point,
 * and this is the camera itself saying. It is also the only honest test of the
 * credentials - a camera refuses this call first when they are wrong.
 */
export async function probeCameraAction(input: unknown): Promise<{
    probe?: {
        model: string;
        manufacturer: string;
        mainPath: string;
        subPath: string;
        ptz: boolean;
        /**
         * How much of this was actually established.
         *
         * "onvif" is the camera itself answering: the credentials are right and
         * the paths are its own. "reachable" is all a make that speaks no ONVIF
         * can be asked - something accepted a connection on its protocol's port
         * - and the screen must not round that up to "the camera answered", or
         * the one setup that is hardest to debug is the one that looks fine.
         */
        verified: "onvif" | "reachable";
    };
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const parsed = schemas.cameraProbeInputSchema.safeParse(
        schemas.normalizeCameraInput((input ?? {}) as Record<string, unknown>)
    );
    if (!parsed.success) return { error: await say("actions.checkAddress") };

    const vendor = cameraVendor(parsed.data.vendor);

    // A make that speaks no ONVIF has nothing to be asked. Probing it anyway is
    // not a harmless extra: the call fails on every one of them, and it fails
    // with the sentence a wrong password produces - so the reader is told to fix
    // a credential that was right, for a camera that is working.
    if (vendor.noOnvif) {
        const port = vendor.nativePort ?? parsed.data.onvifPort;
        if (!port) return { error: await say("actions.nothingToAsk") };
        // Two questions, because "nothing answered" has two causes with two
        // different fixes and the reader cannot tell them apart from one answer.
        // The video port is the one that matters; the control port only decides
        // which sentence to write when the video port is shut.
        // A battery camera's first connection is what wakes it, so its port
        // is asked about again for the wake window rather than judged on the
        // first refusal (see `untilTrue`).
        const sleeper = vendor.battery === true;
        if (sleepsOnLan({ vendor: parsed.data.vendor, power: "" }))
            await wakeOnLan(parsed.data.address);
        const [streaming, answering] = await Promise.all([
            sleeper
                ? untilTrue(() => portOpen(parsed.data.address, port, REACH_TIMEOUT_MS))
                : portOpen(parsed.data.address, port, REACH_TIMEOUT_MS),
            vendor.nativeControlPort
                ? portOpen(parsed.data.address, vendor.nativeControlPort, REACH_TIMEOUT_MS)
                : Promise.resolve(false)
        ]);
        if (!streaming) {
            // It answered somewhere, so the address is right and the camera is
            // awake - it is simply not sharing. On this make that is one switch,
            // and it lives in the account rather than on the camera, which is
            // why nobody finds it by looking at the camera's own settings.
            if (answering && vendor.appConsent) {
                return {
                    error: await say("actions.notSharing", { path: vendor.appConsent })
                };
            }
            return {
                error: vendor.battery
                    ? await say("actions.asleep")
                    : await say("actions.nothingAtAddress")
            };
        }
        return {
            probe: {
                model: "",
                manufacturer: "",
                // Its own protocol carries no paths; the stream is picked by
                // quality when the relay is told about it.
                mainPath: "",
                subPath: "",
                ptz: vendor.ptz === true,
                verified: "reachable"
            }
        };
    }

    const port = parsed.data.onvifPort ?? vendor.onvifPort ?? 80;
    const over = await overLimit(user.id, "edit", { place: await openPlaceId(install.id) });
    if (over) return { error: over };
    const result = await guard(() =>
        probeCamera({
            address: parsed.data.address,
            port,
            username: parsed.data.username,
            password: parsed.data.password ?? ""
        })
    );
    if (result.error || !result.value)
        return { error: result.error ?? (await say("dialog.noAnswer")) };

    // Only the path is kept from what the camera answered. Its URL carries the
    // host it thinks it is on, which on a camera behind a repeater is an address
    // nothing else can reach.
    return {
        probe: {
            model: result.value.device.model,
            manufacturer: result.value.device.manufacturer,
            mainPath: streamPathOf(result.value.mainUrl),
            subPath: streamPathOf(result.value.subUrl),
            ptz: result.value.ptz,
            verified: "onvif"
        }
    };
}

/**
 * Open a saved camera's stream once, and say what happened.
 *
 * The reachability check above answers whether something is at that address. It
 * cannot answer the question everybody actually has, which is why there is no
 * picture - a password the camera refused, a model the relay cannot open and a
 * camera that has gone back to sleep all look identical from outside, and the
 * person reading the screen has no terminal and no container logs to tell them
 * apart. The relay knows. This asks it and carries its answer back.
 *
 * Only for a camera that already exists: it publishes the stream and consumes
 * one frame, which is the same path a viewer takes, so a pass here means the
 * camera really can be watched rather than that it is merely reachable.
 */
export async function testCameraStreamAction(
    id: string
): Promise<{ ok?: true; streams?: "both" | "main-only"; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { camera: id });
    if (over) return { error: over };
    const result = await guard(async () => {
        const camera = await cameras.getCamera(install.id, id);
        if (!camera) throw new Error("Camera not found");
        const target = await cameras.cameraTarget(install.id, id);
        if (!target) throw new Error("Camera not found");
        const endpoint = await relay.ensureRelay(
            install.ownerId,
            user.id,
            relay.relayServerFor(camera.reachVia, camera.activeRoute)
        );
        await relay.publishCamera(endpoint, target, camera.vendor, {
            warm: relay.keepsWarm(camera)
        });
        // Both streams, small one first, because which of them a camera actually
        // publishes is the answer here rather than a detail. A camera that has
        // only the good one draws nothing anywhere in Polaris while every check
        // says it is fine - the wall, the event pictures and the detector all
        // read the small stream - so finding that out is the point of asking.
        // A battery camera's first connection is the one that wakes it, so
        // silence in the first seconds is asked about again rather than
        // reported (see `untilWoken`).
        const battery = drawsFromBattery(camera.power);
        const routed = await routing.routedCamera(install.id, camera.id);
        if (routed) await wakeForViewing(install.id, routed);
        const ask = (quality: "main" | "sub") =>
            relay.frameOrReason(endpoint, camera.id, quality, { battery });
        // The window is spent once, on the small stream: the good one is asked
        // after the camera has had its chance to wake.
        const small = await (battery ? untilWoken(() => ask("sub")) : ask("sub"));
        if (!("reason" in small)) return { streams: "both" as const };
        const good = await ask("main");
        return "reason" in good ? { failed: small.reason } : { streams: "main-only" as const };
    });
    if (result.error) return { error: result.error };
    if (!result.value || "failed" in result.value) {
        return {
            error: result.value?.failed
                ? placesRefusalText(await placesT(), result.value.failed)
                : await say("refusals.relayQuiet2")
        };
    }
    return { ok: true, streams: result.value.streams };
}

/** Look for cameras nobody has added yet. */
export async function discoverCamerasAction(input: unknown): Promise<{
    found?: Awaited<ReturnType<typeof discoverCameras>>;
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const parsed = schemas.discoveryInputSchema.safeParse(input ?? {});
    if (!parsed.success) return { error: await say("actions.subnet") };
    // Looking from another server is only meaningful with a range to look at:
    // the multicast probe is a thing Polaris does on its own segment.
    if (parsed.data.fromServerId && !parsed.data.subnet) {
        return { error: await say("actions.subnetRemote") };
    }
    const over = await overLimit(user.id, "edit", { place: await openPlaceId(install.id) });
    if (over) return { error: over };
    const result = await guard(() =>
        discoverCameras(
            parsed.data.subnet,
            parsed.data.fromServerId
                ? { hostId: parsed.data.fromServerId, ownerId: install.ownerId }
                : null
        )
    );
    return result.error ? { error: result.error } : { found: result.value };
}

export async function saveCameraAction(
    id: string | null,
    input: unknown
): Promise<{ camera?: cameras.CameraView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const parsed = schemas.cameraInputSchema.safeParse(
        schemas.normalizeCameraInput((input ?? {}) as Record<string, unknown>)
    );
    if (!parsed.success) {
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.someWrong") };
    }
    const over = await overLimit(user.id, "edit", { camera: id, place: parsed.data.placeId || (id ? null : await openPlaceId(install.id)) });
    if (over) return { error: over };
    const result = await guard(async () => {
        const { current } = await currentPlace(install.id);
        const placeId = parsed.data.placeId || current.id;
        // Only a place on the open workspace's shelf, so a camera is never
        // filed under a place another workspace owns.
        if (!(await places.getPlace(install.id, placeId, await openPlaceShelf(user))))
            throw new Error("That place is not one of yours");
        parsed.data.placeId = placeId;
        if (parsed.data.storageTarget) {
            const allowed = new Set([
                LOCAL_TARGET,
                ...(await storageTargetOptions()).map((option) => option.id)
            ]);
            if (!allowed.has(parsed.data.storageTarget))
                throw new Error("That storage is not one of yours");
        }
        if (!id) return cameras.createCamera(install.id, parsed.data);
        const before = await cameras.getCamera(install.id, id);
        const saved = await cameras.updateCamera(install.id, id, parsed.data);
        if (before && leavesMatterBridge(before, saved)) {
            const bridge = await matter.matterBridge(relay.relayServerFor(before.reachVia));
            if (bridge) await matter.forgetMatter(bridge, before.mainPath);
        }
        return saved;
    });
    if (result.error || !result.value)
        return { error: result.error ?? (await say("actions.cameraNotSaved")) };
    revalidatePath(PATH);
    return { camera: result.value };
}

/**
 * Hand a camera to the relay, bringing the relay up if this is the first one on
 * that machine.
 *
 * Kept out of saving on purpose. Installing the relay is a deploy: it pulls an
 * image and starts a container, which is tens of seconds the first time and
 * nothing every time after. A form that waited for it would look broken, so
 * saving returns at once and the screen shows this step happening.
 */
export async function startCameraAction(id: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { camera: id });
    if (over) return { error: over };
    const result = await guard(async () => {
        const camera = await cameras.getCamera(install.id, id);
        if (!camera) throw new Error("Camera not found");
        if (!camera.enabled) return;
        let target = await cameras.cameraTarget(install.id, id);
        if (!target) throw new Error("Camera not found");
        const endpoint = await relay.ensureRelay(
            install.ownerId,
            user.id,
            relay.relayServerFor(camera.reachVia, camera.activeRoute)
        );
        if (camera.vendor === MATTER_VENDOR) {
            // Added to the bridge once, with the code the camera's app shared;
            // after that the camera is where the bridge keeps it.
            await matter.addMatterCamera(install.id, install.ownerId, user.id, target);
            target = await cameras.cameraTarget(install.id, id);
            if (!target) throw new Error("Camera not found");
        }
        await relay.publishCamera(endpoint, target, camera.vendor, {
            warm: relay.keepsWarm(camera)
        });
        // A rung Polaris runs itself needs something to run it on, and that
        // machine is the one the owner chose on the form. Installed here rather
        // than when the camera was saved, for the same reason as the relay: it is
        // a deploy, and a form should not wait on one.
        if (needsSomewhereToRun(camera.detector as Detector)) {
            await ensureVisionWorker(
                install.ownerId,
                user.id,
                camera.detectorTargetId ?? LOCAL_MACHINE
            );
        }
    });
    if (result.error) return { error: result.error };
    revalidatePath(PATH);
    return {};
}

export async function deleteCameraAction(id: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { camera: id });
    if (over) return { error: over };
    const result = await guard(async () => {
        const camera = await cameras.getCamera(install.id, id);
        if (!camera) throw new Error("Camera not found");
        // Told to stop serving it first: a relay that keeps a stream for a camera
        // nobody can open again holds a connection to it forever.
        const serverId = relay.relayServerFor(camera.reachVia, camera.activeRoute);
        const endpoint = await relay.relayEndpoint(serverId);
        if (endpoint) await relay.unpublishCamera(endpoint, id);
        await routing.releaseEverywhere(id);
        if (camera.vendor === MATTER_VENDOR && camera.mainPath.startsWith("/cameras/")) {
            // Off the fabric too, so the camera stops counting Polaris among the
            // apps it is shared with.
            const bridge = await matter.matterBridge(serverId);
            if (bridge) await matter.forgetMatter(bridge, camera.mainPath);
        }
        await cameras.deleteCamera(install.id, id);
    });
    if (result.error) return { error: result.error };
    revalidatePath(PATH);
    return {};
}

/**
 * The areas drawn on one camera.
 *
 * Reading them is `home.read`, because a zone is part of what a screen shows
 * over a live picture. Changing one is `home.manage`, alongside the camera
 * itself: an ignore area is a decision to stop reporting part of what a camera
 * can see, which is the same weight as deciding what it connects to.
 */
export async function listCameraZonesAction(cameraId: string): Promise<{
    zones?: cameraZones.CameraZoneView[];
    error?: string;
}> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "view", { camera: cameraId });
    if (over) return { error: over };
    const result = await guard(() => cameraZones.listCameraZones(install.id, cameraId));
    if (result.error || !result.value)
        return { error: result.error ?? (await say("actions.areasUnread")) };
    return { zones: result.value };
}

export async function saveCameraZoneAction(
    cameraId: string,
    id: string | null,
    input: unknown
): Promise<{ zone?: cameraZones.CameraZoneView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const parsed = schemas.cameraZoneInputSchema.safeParse(schemas.normalizeZoneInput(input));
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.someWrong") };
    const over = await overLimit(user.id, "edit", { camera: cameraId });
    if (over) return { error: over };
    const result = await guard(() =>
        id
            ? cameraZones.updateCameraZone(install.id, cameraId, id, parsed.data)
            : cameraZones.createCameraZone(install.id, cameraId, parsed.data)
    );
    if (result.error || !result.value)
        return { error: result.error ?? (await say("actions.areaNotSaved")) };
    revalidatePath(PATH);
    return { zone: result.value };
}

export async function deleteCameraZoneAction(
    cameraId: string,
    id: string
): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { camera: cameraId });
    if (over) return { error: over };
    const result = await guard(() => cameraZones.deleteCameraZone(install.id, cameraId, id));
    if (result.error) return { error: result.error };
    revalidatePath(PATH);
    return {};
}

/** The watched areas drawn on the cameras of this place, by name, so the events
 *  filter can offer them. Names rather than ids: an event records the name it
 *  was given, and names are what the filter has to match. */
export async function listPlaceZoneNamesAction(): Promise<{ zones?: string[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "view", { place: await openPlaceId(install.id) });
    if (over) return { error: over };
    const result = await guard(async () => {
        const { current } = await currentPlace(install.id);
        const here = new Set(
            (await cameras.listCameras(install.id, current.id)).map((camera) => camera.id)
        );
        const names = new Set<string>();
        for (const [cameraId, drawn] of await cameraZones.zonesByCamera(install.id)) {
            if (!here.has(cameraId)) continue;
            for (const zone of drawn) {
                if (zone.kind === "watch") names.add(zone.name);
            }
        }
        return [...names].sort((first, second) => first.localeCompare(second));
    });
    if (result.error || !result.value)
        return { error: result.error ?? (await say("actions.areasUnread")) };
    return { zones: result.value };
}

export async function listEventsAction(input: {
    cameraId?: string | null;
    kind?: string | null;
    /** One person, by the name the recognizer put to them. */
    label?: string | null;
    /** One area of one camera, by name. */
    zone?: string | null;
    /** The window to look inside, as whatever a datetime field produced. */
    from?: string | null;
    to?: string | null;
    /** The timestamp of the oldest row already on screen, for the next page. */
    before?: string | null;
    /** Only the ones marked as worth keeping. */
    favorite?: boolean;
}): Promise<{ events?: events.EventView[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    /** A date that a browser may have sent as an empty string or as nonsense. */
    const when = (value: string | null | undefined): Date | null => {
        if (!value) return null;
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    };
    const before = when(input.before);
    const over = await overLimit(user.id, "recordings", { place: await openPlaceId(install.id), camera: input.cameraId });
    if (over) return { error: over };
    const result = await guard(async () =>
        events.listEvents(install.id, {
            placeId: (await currentPlace(install.id)).current.id,
            cameraId: input.cameraId ?? null,
            kind: input.kind ?? null,
            label: input.label ?? null,
            zone: input.zone ?? null,
            from: when(input.from),
            to: when(input.to),
            before,
            favorite: input.favorite === true
        })
    );
    return result.error ? { error: result.error } : { events: result.value };
}

/**
 * One event by id, for a link that points at a moment rather than at the log.
 *
 * Not filtered by the place in the switcher: a link is followed from a message
 * or a notification, and refusing it because somebody last looked at a
 * different house would be a dead end with nothing on screen to explain it.
 */
export async function getEventAction(
    id: string
): Promise<{ event?: events.EventView | null; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "recordings", { event: id });
    if (over) return { error: over };
    const result = await guard(() => events.getEvent(install.id, id));
    return result.error ? { error: result.error } : { event: result.value ?? null };
}

/**
 * What the camera found during one recording, ready to draw over it.
 *
 * Timed from the start of the clip rather than by wall clock, because that is
 * the only thing a player can answer with: `currentTime` is an offset into a
 * file. Done here rather than in the browser so the arithmetic - and the rule
 * that an event outside the recording is not drawn on its first frame - is the
 * one that is tested.
 */
export async function clipDetectionsAction(
    clipId: string
): Promise<{ marks?: ClipMark[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "recordings", { clip: clipId });
    if (over) return { error: over };
    const result = await guard(async () => {
        const clip = await recording.getClip(install.id, clipId);
        if (!clip) return [];
        const found = await events.listEvents(install.id, {
            cameraId: clip.cameraId,
            clipId: clip.id,
            limit: 200
        });
        return marksForClip(found, clip.startedAt, clip.durationMs);
    });
    return result.error ? { error: result.error } : { marks: result.value };
}

/**
 * Remove a detection, or everything the current filter matched.
 *
 * `home.control` rather than `home.manage`: clearing false positives is the
 * everyday work of whoever watches the cameras, and a log they cannot tidy is
 * one they stop reading. What it removes is a record of what a camera thought it
 * saw, never footage - a clip is removed from Clips, deliberately separately.
 */
export async function deleteEventAction(id: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.control");
    const over = await overLimit(user.id, "manage", { event: id });
    if (over) return { error: over };
    const result = await guard(() => events.deleteEvent(install.id, id));
    if (result.error) return { error: result.error };
    revalidatePath(`${PATH}/events`);
    return {};
}

export async function clearEventsAction(input: {
    cameraId?: string | null;
    kind?: string | null;
    label?: string | null;
    /** Whatever area the list was narrowed to. Carried here because this
     *  removes what the filter matched, and a filter the delete does not share
     *  is a delete that takes more than the screen was showing. */
    zone?: string | null;
    from?: string | null;
    to?: string | null;
    favorite?: boolean;
}): Promise<{ removed?: number; error?: string }> {
    const { user, install } = await requireHome("home.control");
    const when = (value: string | null | undefined): Date | null => {
        if (!value) return null;
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    };
    const over = await overLimit(user.id, "manage", { place: await openPlaceId(install.id), camera: input.cameraId });
    if (over) return { error: over };
    const result = await guard(async () =>
        events.deleteEvents(install.id, {
            placeId: (await currentPlace(install.id)).current.id,
            cameraId: input.cameraId ?? null,
            kind: input.kind ?? null,
            label: input.label ?? null,
            zone: input.zone ?? null,
            from: when(input.from),
            to: when(input.to),
            favorite: input.favorite === true
        })
    );
    if (result.error) return { error: result.error };
    revalidatePath(`${PATH}/events`);
    return { removed: result.value ?? 0 };
}

/** The footage of one moment and how far into it to start, or why there is none
 *  - which the screen says, with the button that fixes it. */
export async function momentAction(
    eventId: string
): Promise<{ footage?: recording.Footage | null; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "recordings", { event: eventId });
    if (over) return { error: over };
    const result = await guard(() => recording.footageOf(install.id, eventId));
    return result.error ? { error: result.error } : { footage: result.value ?? null };
}

/** Keep an event out of retention, or let it go. `home.control`, like the other
 *  changes to the log. */
export async function setEventFavoriteAction(
    id: string,
    favorite: boolean
): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.control");
    const over = await overLimit(user.id, "recordings", { event: id });
    if (over) return { error: over };
    const result = await guard(() => events.setEventFavorite(install.id, id, favorite === true));
    return result.error ? { error: result.error } : {};
}

/** A date from a browser: epoch milliseconds, or nothing usable. */
function instant(value: unknown): Date | null {
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    return new Date(value);
}

const clipRanges = zod
    .array(
        zod.object({
            cameraId: zod.string().uuid(),
            from: zod.number().int().nonnegative(),
            to: zod.number().int().nonnegative()
        })
    )
    .min(1)
    .max(RANGE_CEILING);

/** The recordings and events of the current place for a window of time, one lane
 *  per camera. Bounded by the window and by what one read returns. */
export async function timelineAction(input: {
    from: number;
    to: number;
    cameraIds?: readonly string[] | null;
    width?: number;
}): Promise<{ lanes?: timeline.TimelineLane[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const from = instant(input.from);
    const to = instant(input.to);
    if (!from || !to) return { error: await say("actions.someWrong") };
    const over = await overLimit(user.id, "recordings", { place: await openPlaceId(install.id) });
    if (over) return { error: over };
    const result = await guard(async () =>
        timeline.readTimeline(install.id, {
            placeId: (await currentPlace(install.id)).current.id,
            cameraIds: input.cameraIds ?? null,
            from,
            to,
            width: input.width
        })
    );
    return result.error ? { error: result.error } : { lanes: result.value };
}

/** The real recordings around an instant, for playing inside a dense lane. */
export async function clipsAroundAction(input: {
    at: number;
    cameraIds: readonly string[];
}): Promise<{ cameras?: timeline.CameraStretch[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const at = instant(input.at);
    if (!at || !Array.isArray(input.cameraIds)) return { error: await say("actions.someWrong") };
    const over = await overLimit(user.id, "recordings", { place: await openPlaceId(install.id) });
    if (over) return { error: over };
    const result = await guard(async () =>
        timeline.clipsAround(install.id, {
            placeId: (await currentPlace(install.id)).current.id,
            cameraIds: input.cameraIds.map(String),
            at
        })
    );
    return result.error ? { error: result.error } : { cameras: result.value };
}

/** The recordings inside some spans, to save: one more than can be, so the
 *  screen can say there were more. */
export async function clipIdsAction(input: {
    ranges: readonly ClipRange[];
}): Promise<{ ids?: string[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const ranges = clipRanges.safeParse(input.ranges);
    if (!ranges.success) return { error: await say("actions.someWrong") };
    const over = await overLimit(user.id, "recordings", { place: await openPlaceId(install.id) });
    if (over) return { error: over };
    const result = await guard(() => timeline.clipIdsIn(install.id, ranges.data, SAVE_CEILING));
    return result.error ? { error: result.error } : { ids: result.value };
}

/** The event before or after an instant, on one camera or on all of them. */
export async function neighborEventAction(input: {
    at: number;
    direction: "previous" | "next";
    cameraIds?: readonly string[] | null;
}): Promise<{ event?: { id: string; cameraId: string; at: number } | null; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const at = instant(input.at);
    if (!at || (input.direction !== "previous" && input.direction !== "next"))
        return { error: await say("actions.someWrong") };
    const over = await overLimit(user.id, "recordings", { place: await openPlaceId(install.id) });
    if (over) return { error: over };
    const result = await guard(async () =>
        timeline.neighborEvent(install.id, {
            placeId: (await currentPlace(install.id)).current.id,
            cameraIds: input.cameraIds ?? null,
            at,
            direction: input.direction
        })
    );
    return result.error ? { error: result.error } : { event: result.value ?? null };
}

/** The recordings covering a range of one camera, to save. */
export async function exportRangeAction(input: {
    cameraId: string;
    from: number;
    to: number;
}): Promise<{ clips?: { id: string; startedAt: number; fileName: string }[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const from = instant(input.from);
    const to = instant(input.to);
    if (!from || !to) return { error: await say("actions.someWrong") };
    const over = await overLimit(user.id, "recordings", { camera: String(input.cameraId) });
    if (over) return { error: over };
    const result = await guard(() =>
        timeline.exportRange(install.id, String(input.cameraId), from, to)
    );
    return result.error ? { error: result.error } : { clips: result.value };
}

/** Say that somebody has seen this one. Control rather than read: it changes
 *  what everybody else in the house sees waiting for them. */
export async function acknowledgeEventAction(id: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.control");
    const over = await overLimit(user.id, "recordings", { event: id });
    if (over) return { error: over };
    const result = await guard(() => events.acknowledgeEvent(install.id, id, user.id));
    return result.error ? { error: result.error } : {};
}

/** Everybody the house knows by sight, and whether there is a recognizer for
 *  those names to mean anything to yet. */
export async function listPeopleAction(): Promise<{
    people?: people.PersonView[];
    recognizerReady?: boolean;
    error?: string;
}> {
    const { user, install } = await requireHome("home.read");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(async () => ({
        people: await people.listPeople(install.id),
        recognizerReady: (await faceEndpoint()) !== null
    }));
    return result.error ? { error: result.error } : { ...result.value };
}

export async function addPersonAction(
    name: string
): Promise<{ person?: people.PersonView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() => people.addPerson(install.id, String(name)));
    if (result.error || !result.value)
        return { error: result.error ?? (await say("actions.personNotAdded")) };
    revalidatePath(`${PATH}/people`);
    return { person: result.value };
}

/**
 * Teach the recognizer a face.
 *
 * The photograph is passed straight through and is never written down by
 * Polaris. Capped here as well as at the recognizer: an action that accepts an
 * arbitrarily large upload is a way to spend a server's memory.
 */
export async function addFaceAction(
    id: string,
    image: Uint8Array,
    /** What the browser said the file is. Checked against the formats the
     *  recognizer reads rather than trusted, and anything unrecognized is sent
     *  as a JPEG - which is what every photograph came in as before this. */
    contentType?: string
): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    if (image.byteLength > 8_000_000) return { error: await say("actions.photoTooLarge") };
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() =>
        people.addFace(install.id, id, image, faceImageType(contentType))
    );
    return result.error ? { error: result.error } : {};
}

/** Correct what somebody is called. Their face is untouched - see `renamePerson`
 *  for why the two are not the same thing. */
export async function renamePersonAction(
    id: string,
    name: string
): Promise<{ person?: people.PersonView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() => people.renamePerson(install.id, id, String(name)));
    if (result.error || !result.value)
        return { error: result.error ?? (await say("actions.nameNotSaved")) };
    revalidatePath(`${PATH}/people`);
    return { person: result.value };
}

export async function setPersonNotifyAction(
    id: string,
    notify: boolean
): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.control");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() => people.setNotify(install.id, id, Boolean(notify)));
    return result.error ? { error: result.error } : {};
}

export async function removePersonAction(id: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() => people.removePerson(install.id, id));
    if (result.error) return { error: result.error };
    revalidatePath(`${PATH}/people`);
    return {};
}

/** What the settings screen shows about recognition: whether Home runs one, where
 *  it put it, and whether it is answering yet. The key itself never comes back. */
export async function homeSettingsAction(): Promise<{
    settings?: {
        faceEnabled: boolean;
        faceRunning: boolean;
        faceApiUrl: string;
        hasFaceKey: boolean;
        recognizerReady: boolean;
        installedOn: string | null;
        answering: boolean;
    };
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(async () => {
        const face = await faceRecognitionSettings(install.id);
        return {
            faceEnabled: face.enabled,
            faceRunning: face.running,
            faceApiUrl: face.baseUrl,
            hasFaceKey: face.hasKey,
            recognizerReady: (await faceEndpoint()) !== null,
            installedOn: face.installedOn,
            answering: face.answering
        };
    });
    return result.error ? { error: result.error } : { settings: result.value };
}

/**
 * What this camera's detector has actually been doing.
 *
 * The screen that asks this is the one somebody opens when a camera has noticed
 * nothing and they want to know why. Every state that produces no events looks
 * the same from outside - nothing moved, something moved and was not a person,
 * the worker has no model, the camera would not say how big its picture is -
 * and until now telling them apart needed a terminal.
 *
 * Null when no worker has said anything recently, which is its own answer: the
 * camera is not being watched by one.
 */
export async function cameraActivityAction(
    cameraId: string
): Promise<{ activity?: CameraActivity | null; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "recordings", { camera: String(cameraId) });
    if (over) return { error: over };
    const result = await guard(async () => {
        const camera = await cameras.getCamera(install.id, String(cameraId));
        return camera ? cameraActivity(camera.id) : null;
    });
    return result.error ? { error: result.error } : { activity: result.value ?? null };
}

/**
 * Turn recognition on or off.
 *
 * `home.manage` rather than `home.control`: it starts and stops a container, and
 * off is a real saving rather than a preference - the models sit in memory for
 * as long as it is up, whether or not a camera ever asks it anything.
 */
export async function setFaceEnabledAction(enabled: boolean): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() => setFaceEnabled(install.id, Boolean(enabled)));
    if (result.error) return { error: result.error };
    revalidatePath(`${PATH}/settings`);
    return {};
}

/**
 * Put a recognizer up, on a machine somebody chose.
 *
 * This is the whole reason the container in `dashboard/services/face` exists.
 * Recognition used to mean going away and running somebody else's five-container
 * stack by hand; it is part of Home now, and this is the button.
 *
 * Slow the first time - it is a deploy, and the image carries its models - and
 * instant afterwards.
 */
export async function installRecognizerAction(serverId: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() => installRecognizer(install.ownerId, user.id, String(serverId)));
    if (result.error) return { error: result.error };
    revalidatePath(`${PATH}/settings`);
    return {};
}

/**
 * Point the house at a recognizer somebody runs themselves.
 *
 * Still here after the button above, and on purpose: a house that already runs
 * one should not have to install a second, and this speaks the same dialect.
 * Clearing the address switches that pairing off.
 */
export async function setFaceRecognitionAction(
    baseUrl: string,
    apiKey: string
): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() =>
        setFaceRecognition(install.id, String(baseUrl), String(apiKey))
    );
    return result.error ? { error: result.error } : {};
}

export async function ptzPresetsAction(cameraId: string): Promise<{
    presets?: { token: string; name: string }[];
    error?: string;
}> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "live", { camera: cameraId });
    if (over) return { error: over };
    const result = await guard(() => ptz.presets(install.id, cameraId));
    return result.error ? { error: result.error } : { presets: result.value };
}

export async function ptzGoToAction(cameraId: string, preset: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.control");
    const parsed = ptzPresetSchema.safeParse({ cameraId, preset });
    if (!parsed.success) return { error: await say("actions.someWrong") };
    if (!(await withinControlLimit("ptz", user.id, parsed.data.cameraId)))
        return { error: await say("refusals.linkTooMany") };
    const over = await overLimit(user.id, "control", { camera: parsed.data.cameraId });
    if (over) return { error: over };
    const result = await guard(() =>
        ptz.goTo(install.id, parsed.data.cameraId, parsed.data.preset)
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.camera.preset",
        targetType: "camera",
        targetId: parsed.data.cameraId
    });
    return {};
}

/**
 * A Tapo camera's own controls: what it answered for and is set to now, and
 * one command at a time.
 *
 * `home.control`, the same as pointing a camera: sounding its siren, switching
 * its light or restarting it is using the house, not arranging it. The siren
 * and every move are rate limited per person and camera, so a held key or a
 * script cannot sound it over and over. Every command is audited.
 */
export async function tapoControlsAction(
    cameraId: string
): Promise<{ controls?: TapoControls; error?: string }> {
    const { user, install } = await requireHome("home.control");
    const id = cameraIdSchema.safeParse(cameraId);
    if (!id.success) return { error: await say("actions.someWrong") };
    const over = await overLimit(user.id, "control", { camera: id.data });
    if (over) return { error: over };
    const result = await guard(() => tapoControls.tapoControls(install.id, id.data));
    return result.error ? { error: result.error } : { controls: result.value };
}

export async function tapoCommandAction(
    cameraId: string,
    input: unknown
): Promise<{ controls?: TapoControls; error?: string }> {
    const { user, install } = await requireHome("home.control");
    const id = cameraIdSchema.safeParse(cameraId);
    const command = tapoCommandSchema.safeParse(input);
    if (!id.success || !command.success) return { error: await say("actions.someWrong") };
    const limit =
        command.data.kind === "siren"
            ? "siren"
            : command.data.kind === "preset"
              ? "ptz"
              : "setting";
    if (!(await withinControlLimit(limit, user.id, id.data)))
        return { error: await say("refusals.linkTooMany") };
    const over = await overLimit(user.id, "control", { camera: id.data });
    if (over) return { error: over };
    const result = await guard(() => tapoControls.tapoCommand(install.id, id.data, command.data));
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: `places.camera.${command.data.kind}`,
        targetType: "camera",
        targetId: id.data,
        metadata: { ...command.data }
    });
    return { controls: result.value };
}

/**
 * Talk through a camera's speaker: open it, and close it again.
 *
 * `home.control`, like its siren: speaking into somebody's house through a
 * camera is using the house. Starting is rate limited per person and camera
 * and both ends are audited; the voice itself goes to the talk route, which
 * only takes it for the talk this person started.
 */
export async function startTalkAction(
    cameraId: string
): Promise<{ talkId?: string; error?: string }> {
    const { user, install } = await requireHome("home.control");
    const id = cameraIdSchema.safeParse(cameraId);
    if (!id.success) return { error: await say("actions.someWrong") };
    if (!(await withinControlLimit("talk", user.id, id.data)))
        return { error: await say("refusals.linkTooMany") };
    const over = await overLimit(user.id, "control", { camera: id.data });
    if (over) return { error: over };
    const result = await guard(() => talk.startTalk(install.id, id.data, user.id));
    if (result.error || !result.value) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.camera.talk",
        targetType: "camera",
        targetId: id.data
    });
    return { talkId: result.value };
}

/** Whether this camera's speaker can be reached now: the Talk button shows
 *  only where it can. */
export async function talkAvailableAction(cameraId: string): Promise<{ available: boolean }> {
    const { install } = await requireHome("home.control");
    const id = cameraIdSchema.safeParse(cameraId);
    if (!id.success) return { available: false };
    return { available: await talk.talkAvailable(install.id, id.data) };
}

export async function stopTalkAction(
    cameraId: string,
    talkId: string
): Promise<{ error?: string }> {
    const { user } = await requireHome("home.control");
    const id = cameraIdSchema.safeParse(cameraId);
    const talkIdParsed = cameraIdSchema.safeParse(talkId);
    if (!id.success || !talkIdParsed.success) return { error: await say("actions.someWrong") };
    const result = await guard(() => talk.stopTalk(id.data, user.id, talkIdParsed.data));
    if (result.error) return { error: result.error };
    if (!result.value) return {};
    await recordAudit({
        actorId: user.id,
        action: "places.camera.talkEnd",
        targetType: "camera",
        targetId: id.data
    });
    return {};
}

/** Where the camera points now becomes where it turns when it goes private.
 *  For a camera that pans and has no privacy mode of its own. */
export async function savePrivacyPositionAction(
    cameraId: string
): Promise<{ privacyPreset?: string; error?: string }> {
    const { user, install } = await requireHome("home.control");
    const over = await overLimit(user.id, "control", { camera: String(cameraId) });
    if (over) return { error: over };
    const result = await guard(() => ptz.savePrivacyPosition(install.id, String(cameraId)));
    if (result.error) return { error: result.error };
    revalidatePath(PATH);
    return { privacyPreset: result.value };
}

/** Where a camera turns as its privacy goes on and off. */
export async function setPrivacyPositionsAction(input: {
    cameraId: string;
    on: string | null;
    off: string | null;
}): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.control");
    const parsed = schemas.privacyPositionsSchema.safeParse(input);
    if (!parsed.success) return { error: await say("actions.someWrong") };
    const { cameraId, on, off } = parsed.data;
    const over = await overLimit(user.id, "control", { camera: cameraId });
    if (over) return { error: over };
    const result = await guard(() => ptz.setPrivacyPositions(install.id, cameraId, on, off));
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.camera.privacyPositions",
        targetType: "camera",
        targetId: cameraId
    });
    revalidatePath(PATH);
    return {};
}

export async function clearPrivacyPositionAction(cameraId: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.control");
    const over = await overLimit(user.id, "control", { camera: String(cameraId) });
    if (over) return { error: over };
    const result = await guard(() => ptz.clearPrivacyPosition(install.id, String(cameraId)));
    if (result.error) return { error: result.error };
    revalidatePath(PATH);
    return {};
}

/**
 * Switch a camera on or off, or change what it keeps, from the wall or the list.
 *
 * The relay follows: a camera switched off is dropped from it, as a removed one
 * is, and one switched back on is handed to it again.
 */
export async function switchCameraAction(
    id: string,
    input: unknown
): Promise<{ camera?: cameras.CameraView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const parsed = schemas.cameraSwitchSchema.safeParse(input);
    if (!parsed.success) return { error: await say("actions.someWrong") };
    const over = await overLimit(user.id, "edit", { camera: String(id) });
    if (over) return { error: over };
    const result = await guard(async () => {
        const camera = await cameras.switchCamera(install.id, String(id), parsed.data);
        if (parsed.data.enabled === false) {
            const endpoint = await relay.relayEndpoint(
                relay.relayServerFor(camera.reachVia, camera.activeRoute)
            );
            if (endpoint) await relay.unpublishCamera(endpoint, camera.id);
        }
        return camera;
    });
    if (result.error || !result.value)
        return { error: result.error ?? (await say("actions.cameraNotSaved")) };
    // Handing it back to the relay can take a while the first time, so the
    // switch answers at once and the tile shows the camera starting.
    if (parsed.data.enabled === true && !result.value.privacy)
        void startCameraAction(result.value.id).catch(() => null);
    revalidatePath(PATH);
    return { camera: result.value };
}

/**
 * Turn privacy on or off for a camera, a zone or a whole place.
 *
 * `home.control`, the same as pointing a camera: somebody a camera was lent to
 * sees that it is private and cannot switch it. Every camera answers for
 * itself, so a group that half-switched says which ones did not.
 */
export async function cameraPrivacyAction(
    target: string,
    wanted: boolean
): Promise<{ results?: CameraPrivacy[]; error?: string }> {
    const { user, install } = await requireHome("home.control");
    const parsed = parseTarget(target);
    if (!parsed) return { error: await say("privacy.badTarget") };
    const result = await guard(async () => {
        await requireCameras(user.id, "control", () => privacy.camerasFor(install.id, parsed));
        return privacy.switchPrivacy(install.id, parsed, wanted);
    });
    if (result.error) return { error: result.error };
    revalidatePath(PATH);
    return { results: result.value };
}

/**
 * Accept the certificate these cameras answer with next, then switch them
 * again. `home.manage`: trusting a device at an address is arranging the house,
 * not using it.
 */
export async function trustCamerasAgainAction(
    cameraIds: unknown,
    target: string,
    wanted: boolean
): Promise<{ results?: CameraPrivacy[]; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const parsed = parseTarget(target);
    const ids = cameraIdsSchema.safeParse(cameraIds);
    if (!parsed || !ids.success) return { error: await say("privacy.badTarget") };
    const result = await guard(async () => {
        await requireCameras(user.id, "edit", () => privacy.camerasFor(install.id, parsed));
        await requireCameras(user.id, "edit", async () => ids.data);
        await privacy.trustCamerasAgain(install.id, ids.data);
        return privacy.switchPrivacy(install.id, parsed, wanted);
    });
    if (result.error) return { error: result.error };
    revalidatePath(PATH);
    return { results: result.value };
}

/** The camera sets of a place (the current one when none is named). */
export async function listCameraSetsAction(
    placeId?: string | null
): Promise<{ sets?: CameraSetView[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "view", { place: placeId ? String(placeId) : await openPlaceId(install.id) });
    if (over) return { error: over };
    const result = await guard(async () => {
        const id = placeId ? String(placeId) : (await currentPlace(install.id)).current.id;
        return cameraSets.listCameraSets(install.id, id);
    });
    return result.error ? { error: result.error } : { sets: result.value };
}

/** A new camera set (no id), or a set's new name and cameras. Arranging the
 *  house is `home.manage`; switching the set is `home.control`. */
export async function saveCameraSetAction(
    id: string | null,
    input: unknown
): Promise<{ set?: CameraSetView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const parsed = cameraSetInputSchema.safeParse(
        normalizeCameraSetInput((input ?? {}) as Record<string, unknown>)
    );
    if (!parsed.success) {
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.someWrong") };
    }
    const over = await overLimit(user.id, "edit", { cameraSet: id ? String(id) : null, place: parsed.data.placeId });
    if (over) return { error: over };
    const result = await guard(() =>
        cameraSets.saveCameraSet(install.id, id ? String(id) : null, parsed.data)
    );
    if (result.error) return { error: result.error };
    revalidatePath(PATH);
    return { set: result.value };
}

export async function deleteCameraSetAction(id: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { cameraSet: String(id) });
    if (over) return { error: over };
    const result = await guard(() => cameraSets.deleteCameraSet(install.id, String(id)));
    if (result.error) return { error: result.error };
    revalidatePath(PATH);
    return {};
}

export async function listClipsAction(input: {
    cameraId?: string | null;
    before?: string | null;
}): Promise<{ clips?: recording.ClipView[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const before = input.before ? new Date(input.before) : null;
    const over = await overLimit(user.id, "recordings", { place: await openPlaceId(install.id), camera: input.cameraId });
    if (over) return { error: over };
    const result = await guard(async () =>
        recording.listClips(install.id, {
            placeId: (await currentPlace(install.id)).current.id,
            cameraId: input.cameraId ?? null,
            before: before && !Number.isNaN(before.getTime()) ? before : null
        })
    );
    return result.error ? { error: result.error } : { clips: result.value };
}

/** Hold on to one clip past its retention, or stop. Control rather than manage:
 *  it keeps something rather than removing it, and everybody who watches the
 *  house should be able to say "not that one". */
export async function pinClipAction(id: string, pinned: boolean): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.control");
    const over = await overLimit(user.id, "recordings", { clip: id });
    if (over) return { error: over };
    const result = await guard(() => recording.pinClip(install.id, id, pinned));
    return result.error ? { error: result.error } : {};
}

export async function deleteClipAction(id: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "manage", { clip: id });
    if (over) return { error: over };
    const result = await guard(() => recording.deleteClip(install.id, id));
    return result.error ? { error: result.error } : {};
}

/**
 * Remove several at once, or everything the screen is showing.
 *
 * With `ids` or `ranges` (spans of the timeline), exactly those. Without, every clip of the place being looked at -
 * which is what the button says and what the screen used to only pretend to do,
 * by calling the single delete once per row until the request gave up.
 *
 * A kept clip is never taken either way.
 */
export async function deleteClipsAction(input: {
    ids?: readonly string[];
    cameraId?: string | null;
    ranges?: readonly ClipRange[];
}): Promise<{ removed?: number; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    // Checked before anything: a delete that names nothing takes everything.
    const ranges = input.ranges === undefined ? null : clipRanges.safeParse(input.ranges);
    if (ranges && !ranges.success) return { error: await say("actions.someWrong") };
    const over = await overLimit(user.id, "manage", { place: await openPlaceId(install.id), camera: input.cameraId });
    if (over) return { error: over };
    const result = await guard(async () =>
        recording.deleteClips(install.id, {
            placeId: (await currentPlace(install.id)).current.id,
            cameraId: input.cameraId ?? null,
            ids: input.ids && input.ids.length > 0 ? input.ids : undefined,
            ranges: ranges?.data
        })
    );
    if (result.error) return { error: result.error };
    revalidatePath(`${PATH}/clips`);
    return { removed: result.value ?? 0 };
}

/** Which cameras the relay is actually serving, so a tile can tell "not started
 *  yet" from "started and the camera is down". */
export async function liveCamerasAction(): Promise<{ live?: string[]; error?: string }> {
    // The wall asks for this the moment it has drawn a tile, so a visitor lent a
    // camera is a caller here. A permission check would redirect them, and a
    // redirect from an action navigates the screen that asked - out of Places.
    const { install, reach } = await requireHomeShared();
    const result = await guard(async () =>
        live.servedCameraIds(
            onlyReachable(await cameras.listCameras(install.id), seenBy(reach, "cameras"))
        )
    );
    return result.error ? { error: result.error } : { live: result.value };
}
// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------
//
// The same three gates as the cameras, applied to the one difference between a
// camera and a door: this half of the app does things rather than watches them.
// Reading a lock's state is `home.read`, operating it is `home.control`, and
// connecting the account it is on - or taking a door off the controls entirely -
// is `home.manage`. Every operation is written to the audit log as well as to the
// door's own history, because "who opened the office at 03:00" has to be
// answerable from Polaris' own side too, and the door's history is the vendor's.

const favoriteSchema = zod.object({
    kind: zod.enum(["device", ...HARDWARE_KINDS]),
    id: zod.string().uuid(),
    favorite: zod.boolean()
});

/** This person's own favorites on the devices screen. */
export async function listFavoritesAction(): Promise<{ keys?: string[]; error?: string }> {
    const { user, install } = await requireHomeShared();
    const result = await guard(() => favorites.listFavorites(user.id, install.id));
    return result.error ? { error: result.error } : { keys: result.value };
}

/** Keep, or stop keeping, something at the front of this person's own screen.
 *  Theirs alone, so a visitor may do it to what they were lent. */
export async function setFavoriteAction(input: unknown): Promise<{ error?: string }> {
    const { user, install, reach } = await requireHomeShared();
    const parsed = favoriteSchema.safeParse(input);
    if (!parsed.success) return { error: await schemaSay(undefined, "actions.checkDetails") };
    const { kind, id, favorite } = parsed.data;
    const result = await guard(async () => {
        // Taking one off needs no check: it may be of something no longer lent.
        if (favorite && !(await reachesListed(install.id, user, reach, kind, id)))
            throw new HomeError("You do not have access to that");
        await favorites.setFavorite(user.id, install.id, `${kind}:${id}`, favorite);
    });
    return result.error ? { error: result.error } : {};
}

const orderSchema = zod.object({
    keys: zod
        .array(zod.string().regex(/^(device|camera|ups|nas):[0-9a-f-]{36}$/i))
        .min(1)
        .max(ORDER_LIMIT)
});

/** The order this person put the current place's devices in. */
export async function listDeviceOrderAction(): Promise<{ keys?: string[]; error?: string }> {
    const { user, install } = await requireHomeShared();
    const result = await guard(async () => {
        const { current } = await currentPlace(install.id);
        return deviceOrder.readDeviceOrder({
            userId: user.id,
            installedAppId: install.id,
            placeId: current.id
        });
    });
    return result.error ? { error: result.error } : { keys: result.value };
}

/** Keep the new order of one room or tab. This person's own screen only, so a
 *  visitor may arrange what they were lent. */
export async function saveDeviceOrderAction(input: unknown): Promise<{ error?: string }> {
    const { user, install } = await requireHomeShared();
    const parsed = orderSchema.safeParse(input);
    if (!parsed.success) return { error: await schemaSay(undefined, "actions.checkDetails") };
    const result = await guard(async () => {
        const { current } = await currentPlace(install.id);
        await deviceOrder.saveDeviceOrder(
            { userId: user.id, installedAppId: install.id, placeId: current.id },
            parsed.data.keys
        );
    });
    return result.error ? { error: result.error } : {};
}

const batchSchema = zod.object({
    presses: zod
        .array(
            zod.object({
                deviceId: zod.string().min(1).max(64),
                action: zod.string().max(32),
                command: zod.unknown().optional(),
                where: zod.unknown().optional()
            })
        )
        .min(1)
        .max(200)
});

/**
 * Several presses in one call, run at once: server actions from one tab are
 * answered one after another, so sending them one by one would not be. Each is
 * checked and audited as a single press is.
 */
export async function operateDevicesAction(input: unknown): Promise<{ answers: OperateAnswer[] }> {
    const user = await requireUser();
    const install = await requireHomeInstall();
    const parsed = batchSchema.safeParse(input);
    if (!parsed.success) return { answers: [] };
    const answers = await Promise.all(
        parsed.data.presses.map((press) =>
            operateFromBrowser(
                user,
                install.id,
                press.deviceId,
                press.action,
                press.command,
                press.where
            )
        )
    );
    return { answers };
}

/**
 * One page of the devices screen. The first page also carries what the rest of
 * the screen is drawn from: the accounts and the counts.
 */
export async function devicePageAction(input: unknown): Promise<{
    page?: devicePage.DevicePage;
    summary?: devicePage.DeviceSummary;
    accounts?: deviceAccounts.DeviceAccountView[];
    /** The next departed devices, when those were asked for. */
    gone?: DeviceView[];
    error?: string;
}> {
    const { user, install, reach } = await requireHomeShared();
    const result = await guard(async () => {
        const ask = devicePageSchema.parse(input);
        const { current } = await currentPlace(install.id);
        const first = ask.cursor === null;
        // The accounts are read first: that read is what adopts a connection made
        // before they had a table of their own, and the devices it points at have
        // to be listed under it rather than under nothing.
        const connected = first ? await deviceAccounts.listAccounts(install.id) : undefined;
        const translate = await placesT();
        const [keys, order] = await Promise.all([
            favorites.listFavorites(user.id, install.id),
            deviceOrder.readDeviceOrder({
                userId: user.id,
                installedAppId: install.id,
                placeId: current.id
            })
        ]);
        const reader: devicePage.Reader = {
            installedAppId: install.id,
            placeId: current.id,
            favorites: keys,
            order,
            visible: seenBy(reach, "devices"),
            headings: kindHeadings((kind) => groupText(kind, translate))
        };
        if (ask.goneAfter)
            return { gone: await devicePage.readGoneDevices(reader, ask.goneAfter) };
        const [page, summary] = await Promise.all([
            devicePage.readDevicePage(reader, ask),
            first ? devicePage.readDeviceSummary(reader) : undefined
        ]);
        return {
            page,
            summary,
            // What Polaris is connected to is the house's business, not a
            // visitor's: somebody lent one door is told about that door.
            connected: connected && (reach.everything ? connected : [])
        };
    });
    if (result.error) return { error: result.error };
    return {
        page: result.value?.page,
        summary: result.value?.summary,
        accounts: result.value?.connected,
        gone: result.value?.gone
    };
}

/** The devices one may take the place of, a page at a time. */
export async function searchReplaceableAction(input: unknown): Promise<{
    items?: DeviceView[];
    next?: string | null;
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const result = await guard(async () => {
        const ask = zod
            .object({
                deviceId: zod.string().uuid(),
                query: zod.string().trim().max(120).catch(""),
                cursor: zod.string().uuid().nullable()
            })
            .parse(input);
        const over = await overLimit(user.id, "edit", { device: ask.deviceId });
        if (over) throw new HomeError(over);
        return devices.searchReplaceable(install.id, ask);
    });
    if (result.error) return { error: result.error };
    return { items: result.value?.items, next: result.value?.next };
}

/**
 * Go and ask the account what it has, now.
 *
 * A read rather than a control: it changes nothing at the door, and somebody
 * looking at a screen of locks has to be able to find out whether it is current.
 */
export async function syncDevicesAction(options: { probe?: boolean } = {}): Promise<{
    devices?: DeviceView[];
    accounts?: deviceAccounts.DeviceAccountView[];
    error?: string;
}> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "view", { place: await openPlaceId(install.id) });
    if (over) return { error: over };
    const result = await guard(async () => {
        const outcome = await devices.syncDevices(install.id, { probe: options.probe === true });
        return {
            outcome,
            connected: await deviceAccounts.listAccounts(install.id)
        };
    });
    if (result.error) return { error: result.error };
    // A sync that reached one account and not another has both an answer and a
    // complaint, so the screen gets the doors it did read alongside the line
    // about the ones it did not. The account comes back with them because when
    // it was last checked is the one thing on that screen that says whether any
    // of the rest is current.
    const failed = result.value?.outcome.error;
    return {
        accounts: result.value?.connected,
        // In the reader's language, as the banner beside it already is.
        error: failed ? placesRefusalText(await placesT(), failed) : undefined
    };
}

/**
 * Lock, unlock or open one door.
 *
 * Two ways to be allowed to. Somebody who lives here holds `home.control` and
 * every door answers to them. Somebody who was lent this one holds a grant, and
 * that is checked against this device, on this day, at this hour - and counted
 * afterwards, if it was lent a number of times.
 *
 * The count happens after the door has actually moved. A lock that would not
 * answer has not been used, and charging a visitor for it is how somebody ends
 * up locked out by a failure that was not theirs.
 */
export async function operateDeviceAction(
    deviceId: string,
    action: DeviceAction,
    command?: unknown,
    where?: unknown
): Promise<OperateAnswer> {
    const user = await requireUser();
    const install = await requireHomeInstall();
    return operateFromBrowser(user, install.id, String(deviceId), action, command, where);
}

/** What a door is called, where it is, and whether Polaris may operate it. */
export async function saveDeviceAction(
    deviceId: string,
    input: unknown
): Promise<{ device?: DeviceView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const parsed = schemas.deviceEditSchema.safeParse(
        schemas.normalizeDeviceInput((input ?? {}) as Record<string, unknown>)
    );
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.checkDetails") };
    const over = await overLimit(user.id, "edit", { device: String(deviceId) });
    if (over) return { error: over };
    const result = await guard(() =>
        devices.updateDevice(install.id, String(deviceId), parsed.data)
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.device.update",
        targetType: "placeDevice",
        targetId: String(deviceId)
    });
    return { device: result.value };
}

/** What has happened at a door, or at every door of this place. */
export async function deviceHistoryAction(
    deviceId: string | null,
    limit = 100
): Promise<{ events?: DeviceEventView[]; error?: string }> {
    // Selecting a door opens the panel, and the panel asks for this at once, so a
    // visitor lent that door is a caller here as much as a resident is.
    const { install, reach } = await requireHomeShared();
    const result = await guard(async () => {
        const one = deviceId ? String(deviceId) : null;
        if (one && !reachesDevice(reach, one)) {
            throw new HomeError("That device is not shared with you");
        }
        const { current } = await currentPlace(install.id);
        return devices.listDeviceEvents(install.id, {
            deviceId: one,
            placeId: one ? null : current.id,
            // The whole place's history is the whole place's business. A visitor
            // asking for it is answered with the doors they hold and no others.
            deviceIds: one || reach.everything ? null : [...reach.devices.keys()],
            limit
        });
    });
    return result.error ? { error: result.error } : { events: result.value };
}

/** When a door was used, for the chart. Bare times: the day one falls in is the
 *  reader's own, and only their browser knows which zone that is. */
export async function deviceUsageAction(
    deviceId: string
): Promise<{ used?: number[]; error?: string }> {
    const { install, reach } = await requireHomeShared();
    const result = await guard(() => {
        const one = String(deviceId);
        if (!reachesDevice(reach, one)) throw new HomeError("That device is not shared with you");
        return devices.deviceUsage(install.id, one);
    });
    return result.error ? { error: result.error } : { used: result.value };
}

const readingHistoryInput = zod.object({
    deviceId: zod.string().uuid(),
    measure: readingKinds.readingMeasureSchema,
    range: readingKinds.readingRangeSchema
});

/** One measure's history on one device, for the Readings chart. Whoever may
 *  open the device may read it; a measure switched off reads as empty. */
export async function readingHistoryAction(
    input: unknown
): Promise<{ history?: readingKinds.ReadingHistory; error?: string }> {
    const { install, reach } = await requireHomeShared();
    const parsed = readingHistoryInput.safeParse(input);
    if (!parsed.success) return { error: await schemaSay(undefined, "actions.checkDetails") };
    const { deviceId, measure, range } = parsed.data;
    const result = await guard(() => {
        if (!reachesDevice(reach, deviceId))
            throw new HomeError("That device is not shared with you");
        return readings.readingHistory(install.id, deviceId, measure, range);
    });
    return result.error ? { error: result.error } : { history: result.value };
}

const readingTrackingInput = zod.object({
    deviceId: zod.string().uuid(),
    measure: readingKinds.readingMeasureSchema,
    on: zod.boolean()
});

/** Keep or stop keeping one measure's history. `home.manage`, like the rest of
 *  the device's settings; off deletes what was stored for it. */
export async function setReadingTrackingAction(
    input: unknown
): Promise<{ readingsOff?: string[]; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const parsed = readingTrackingInput.safeParse(input);
    if (!parsed.success) return { error: await schemaSay(undefined, "actions.checkDetails") };
    const { deviceId, measure, on } = parsed.data;
    const over = await overLimit(user.id, "edit", { device: parsed.data.deviceId });
    if (over) return { error: over };
    const result = await guard(() =>
        readings.setReadingTracking(install.id, deviceId, measure, on)
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: on ? "places.device.readings.on" : "places.device.readings.off",
        targetType: "placeDevice",
        targetId: deviceId
    });
    return { readingsOff: result.value };
}

/**
 * What a connect request asked for, checked: a connection that exists, and the
 * fields it declared - normalized, and complete - with anything else dropped.
 * Shared by typing a credential and by pairing, which ask the same questions
 * before either does anything.
 */
async function connectionRequest<
    S extends typeof schemas.deviceAccountSchema | typeof schemas.devicePairingSchema
>(
    schema: S,
    input: unknown
): Promise<
    | { error: string }
    | {
          data: z.infer<S>;
          connection: deviceConnections.DeviceConnection;
          fields: Record<string, string>;
      }
> {
    const parsed = schema.safeParse((input ?? {}) as Record<string, unknown>);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.checkDetails") };
    const connection = deviceConnections.deviceConnection(parsed.data.connection);
    if (!connection) return { error: await say("refusals.cannotConnect") };
    const fields = deviceConnections.normalizeFields(connection, parsed.data.fields);
    if (!deviceConnections.fieldsComplete(connection, fields)) {
        return {
            error: await say("actions.fillIn", {
                name: connectionWords(await placesT(), connection).label
            })
        };
    }
    return { data: parsed.data as z.infer<S>, connection, fields };
}

/**
 * Connect an account, hub or box the devices are on.
 *
 * Administrative, as adding a camera is, and for a stronger reason: this is the
 * credential to somebody's front door, and the account behind it can open every
 * lock on it.
 *
 * What the fields are is the connection's own business. They are checked against
 * the ones it actually declared, and anything else in the object is dropped
 * rather than stored - what arrives here is somebody else's shape.
 */
export async function connectDeviceAccountAction(input: unknown): Promise<{
    devices?: DeviceView[];
    accounts?: deviceAccounts.DeviceAccountView[];
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const request = await connectionRequest(schemas.deviceAccountSchema, input);
    if ("error" in request) return { error: request.error };
    const { data: parsed, connection, fields } = request;

    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(async () => {
        // A Matter device joins through the bridge, which is brought up on first use.
        if (connection.id === MATTER) {
            await matter.ensureMatterBridge(install.ownerId, user.id, "local");
        }
        await deviceAccounts.connectAccount(install.id, {
            connection: connection.id,
            label: parsed.label,
            fields
        });
        await devices.syncDevices(install.id);
        return {
            connected: await deviceAccounts.listAccounts(install.id)
        };
    });
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.deviceAccount.connect",
        targetType: "installedApp",
        targetId: install.id,
        metadata: { connection: connection.id }
    });
    return { accounts: result.value?.connected };
}

/**
 * Put a new credential on a connection that already exists.
 *
 * A replacement rather than an addition, which is what a revoked token needs. The
 * devices keep their names, their places and their history: it is the same house.
 */
export async function reconnectDeviceAccountAction(
    accountId: string,
    input: unknown
): Promise<{
    devices?: DeviceView[];
    accounts?: deviceAccounts.DeviceAccountView[];
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const request = await connectionRequest(schemas.deviceAccountSchema, input);
    if ("error" in request) return { error: request.error };
    const { data: parsed, connection, fields } = request;

    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(async () => {
        await deviceAccounts.reconnectAccount(install.id, String(accountId), {
            connection: connection.id,
            label: parsed.label,
            fields
        });
        await devices.syncDevices(install.id);
        return {
            connected: await deviceAccounts.listAccounts(install.id)
        };
    });
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.deviceAccount.reconnect",
        targetType: "installedApp",
        targetId: install.id,
        metadata: { connection: connection.id }
    });
    return { accounts: result.value?.connected };
}

/**
 * Begin connecting by pairing: what to show - a code to scan, or a wait for a
 * button - and the state the dialog hands back on every poll. Nothing is stored
 * yet; the account exists once `pollDevicePairingAction` has an answer.
 */
export async function startDevicePairingAction(input: unknown): Promise<{
    state?: Record<string, string>;
    qr?: string;
    error?: string;
}> {
    const { user } = await requireHome("home.manage");
    const request = await connectionRequest(schemas.devicePairingSchema, input);
    if ("error" in request) return { error: request.error };
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() =>
        deviceAccounts.startPairing(request.connection.id, request.fields)
    );
    if (result.error || !result.value) return { error: result.error };
    return { state: { ...result.value.state }, qr: result.value.qr };
}

/**
 * The units a connection finds on the network by itself (a Gree scan, a Philips
 * one), for the connect dialog to offer before anything is typed. Administrative,
 * as connecting is: it is a look around somebody's network.
 */
export async function discoverDeviceUnitsAction(input: unknown): Promise<{
    units?: DiscoveredUnit[];
    error?: string;
}> {
    const { user } = await requireHome("home.manage");
    const parsed = schemas.discoverUnitsSchema.safeParse(input ?? {});
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.checkDetails") };
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() =>
        deviceAccounts.discoverUnits(parsed.data.connection, parsed.data.fresh)
    );
    if (result.error || !result.value) return { error: result.error };
    return { units: result.value };
}

/**
 * Ask whether a pairing has been accepted, and connect the account the moment it
 * has - or put the new sign-in on an existing one, when that is what the dialog
 * was opened for. `waiting` is the normal answer, and the dialog asks again.
 */
export async function pollDevicePairingAction(input: unknown): Promise<{
    waiting?: boolean;
    /** The sign-in was accepted and stored, and the devices are still to be read
     *  (`defer`): what `finishDevicePairingAction` is for. */
    confirmed?: boolean;
    /** A step to draw before asking again: a file to upload, with the state
     *  to send back once it is, and what the attempt saw so far. */
    next?: {
        state: Record<string, string>;
        summary: string;
        skippable: boolean;
        asked?: PairingAsked;
        /** Every place looked, with what each answered. */
        lookups?: PairingLookup[];
        /** Units of the make found on Polaris's own network. */
        local?: DiscoveredUnit[];
    };
    /** Model codes connected that cannot be fully operated yet. */
    unsupported?: string[];
    /** Where the devices were found, when it was not where they were first
     *  looked for. */
    foundIn?: PairingFoundIn;
    devices?: DeviceView[];
    accounts?: deviceAccounts.DeviceAccountView[];
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const request = await connectionRequest(schemas.devicePairingSchema, input);
    if ("error" in request) return { error: request.error };
    const { data: parsed, connection, fields } = request;

    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(async () => {
        const answer = await deviceAccounts.pollPairing(connection.id, fields, parsed.state);
        if (!answer.done) {
            const next: PairingNext | undefined = answer.next;
            return next ? { next } : null;
        }
        if (parsed.accountId) {
            await deviceAccounts.reconnectAccount(install.id, parsed.accountId, {
                connection: connection.id,
                label: parsed.label,
                fields: answer.credentials
            });
        } else {
            await deviceAccounts.connectAccount(install.id, {
                connection: connection.id,
                label: parsed.label,
                fields: answer.credentials
            });
        }
        if (parsed.defer) {
            return {
                list: null,
                connected: null,
                unsupported: [...(answer.unsupported ?? [])],
                foundIn: answer.foundIn
            };
        }
        await devices.syncDevices(install.id);
        return {
            connected: await deviceAccounts.listAccounts(install.id),
            unsupported: [...(answer.unsupported ?? [])],
            foundIn: answer.foundIn
        };
    });
    if (result.error) return { error: result.error };
    if (!result.value) return { waiting: true };
    if ("next" in result.value && result.value.next) {
        const { state, summary, skippable, asked, lookups, local } = result.value.next;
        return {
            waiting: true,
            next: {
                state: { ...state },
                summary,
                skippable,
                ...(asked ? { asked: { ...asked } } : {}),
                ...(lookups
                    ? {
                          lookups: lookups.map((lookup) => ({
                              ...lookup,
                              models: [...lookup.models]
                          }))
                      }
                    : {}),
                ...(local ? { local: local.map((unit) => ({ ...unit })) } : {})
            }
        };
    }
    await recordAudit({
        actorId: user.id,
        action: parsed.accountId
            ? "places.deviceAccount.reconnect"
            : "places.deviceAccount.connect",
        targetType: "installedApp",
        targetId: install.id,
        metadata: { connection: connection.id, paired: true }
    });
    if (!result.value.connected) {
        return {
            confirmed: true,
            ...(result.value.unsupported.length > 0
                ? { unsupported: result.value.unsupported }
                : {}),
            ...(result.value.foundIn ? { foundIn: { ...result.value.foundIn } } : {})
        };
    }
    return {
        accounts: result.value.connected,
        ...(result.value.unsupported.length > 0 ? { unsupported: result.value.unsupported } : {}),
        ...(result.value.foundIn ? { foundIn: { ...result.value.foundIn } } : {})
    };
}

/**
 * The second half of a pairing answered with `defer`: read the devices, which
 * is where a connection that replaces another takes its devices over
 * (`device-handover`), and hand back the lists the screen redraws from.
 */
export async function finishDevicePairingAction(): Promise<{
    devices?: DeviceView[];
    accounts?: deviceAccounts.DeviceAccountView[];
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(async () => {
        await devices.syncDevices(install.id);
        return {
            connected: await deviceAccounts.listAccounts(install.id)
        };
    });
    if (result.error || !result.value) {
        const connected = await guard(() => deviceAccounts.listAccounts(install.id));
        return { error: result.error, accounts: connected.value };
    }
    return { accounts: result.value.connected };
}

/** Take one connection away, and the devices and their history with it. */
/**
 * A device that left and came back, made this house's again (`restore`), or one
 * that left removed for good (`forget`) - after which, if it came back, the next
 * read lists it as a new device with nothing of the old one's.
 */
export async function settleGoneDeviceAction(
    deviceId: string,
    choice: "restore" | "forget"
): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { device: String(deviceId) });
    if (over) return { error: over };
    const result = await guard(async () => {
        await devices.settleGoneDevice(install.id, String(deviceId), String(choice));
    });
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: choice === "restore" ? "places.device.restore" : "places.device.forget",
        targetType: "installedApp",
        targetId: install.id
    });
    return {};
}

export async function disconnectDeviceAccountAction(accountId: string): Promise<{
    devices?: DeviceView[];
    accounts?: deviceAccounts.DeviceAccountView[];
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(async () => {
        await deviceAccounts.disconnectAccount(install.id, String(accountId));
        return {
            connected: await deviceAccounts.listAccounts(install.id)
        };
    });
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.deviceAccount.disconnect",
        targetType: "installedApp",
        targetId: install.id
    });
    return { accounts: result.value?.connected };
}

/** Turn one of a connected account's switches on or off, without signing in. */
export async function setDeviceAccountOptionAction(input: unknown): Promise<{
    account?: deviceAccounts.DeviceAccountView;
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const parsed = schemas.deviceAccountOptionSchema.safeParse(input ?? {});
    if (!parsed.success) {
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.someWrong") };
    }
    const { accountId, key, on } = parsed.data;
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() =>
        deviceAccounts.setAccountOption(install.id, accountId, key, on)
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.deviceAccount.option",
        targetType: "installedApp",
        targetId: install.id,
        metadata: { accountId, key, on }
    });
    return { account: result.value };
}

/**
 * Link a Nuki account to the broker on this machine, starting the broker the
 * first time. Answers what to type into the Nuki app.
 */
export async function linkNukiLocallyAction(accountId: string): Promise<{
    state?: localBroker.LocalLinkState;
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(async () => {
        const broker = await localBroker.ensureLocalBroker(install.ownerId, user.id);
        await localBroker.linkNukiAccount(install.id, String(accountId), broker);
        return localBroker.localLinkState(install.id, String(accountId));
    });
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.deviceAccount.linkLocal",
        targetType: "installedApp",
        targetId: install.id
    });
    return { state: result.value };
}

/** Where a Nuki account's local link stands, for the dialog to watch. */
export async function nukiLocalStateAction(accountId: string): Promise<{
    state?: localBroker.LocalLinkState;
    error?: string;
}> {
    const { user, install } = await requireHome("home.manage");
    const over = await overHouse(user.id);
    if (over) return { error: over };
    const result = await guard(() => localBroker.localLinkState(install.id, String(accountId)));
    if (result.error) return { error: result.error };
    return { state: result.value };
}

/** A place's rooms, for the device dialog's room picker. */
export async function listRoomsAction(
    placeId: string
): Promise<{ rooms?: rooms.RoomView[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "view", { place: String(placeId) });
    if (over) return { error: over };
    const result = await guard(() => rooms.listRooms(install.id, String(placeId)));
    if (result.error) return { error: result.error };
    return { rooms: result.value };
}

/** A new room at a place (no id), or a room's new name and floor. */
export async function saveRoomAction(
    roomId: string | null,
    input: unknown
): Promise<{ room?: rooms.RoomView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const normalized = schemas.normalizeRoomInput((input ?? {}) as Record<string, unknown>);
    const parsed = roomId
        ? schemas.roomInputSchema.safeParse(normalized)
        : schemas.roomCreateSchema.safeParse(normalized);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.checkDetails") };
    const data = parsed.data;
    const over = await overLimit(user.id, "edit", { room: roomId ? String(roomId) : null, place: "placeId" in data ? String(data.placeId) : null });
    if (over) return { error: over };
    const result = await guard(() =>
        roomId
            ? rooms.updateRoom(install.id, String(roomId), data)
            : rooms.createRoom(install.id, data as schemas.RoomCreateInput)
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: roomId ? "places.room.update" : "places.room.create",
        targetType: "placeRoom",
        targetId: result.value?.id ?? String(roomId)
    });
    return { room: result.value };
}

/** A place's floors, for the room screen and the add dialog. */
export async function listFloorsAction(
    placeId: string
): Promise<{ floors?: rooms.FloorView[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "view", { place: String(placeId) });
    if (over) return { error: over };
    const result = await guard(() => rooms.listFloors(install.id, String(placeId)));
    if (result.error) return { error: result.error };
    return { floors: result.value };
}

/** A new floor at a place (no id), or a floor's new name. */
export async function saveFloorAction(
    floorId: string | null,
    input: unknown
): Promise<{ floor?: rooms.FloorView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const normalized = schemas.normalizeRoomInput((input ?? {}) as Record<string, unknown>);
    const parsed = floorId
        ? schemas.floorInputSchema.safeParse(normalized)
        : schemas.floorCreateSchema.safeParse(normalized);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.checkDetails") };
    const data = parsed.data;
    const over = await overLimit(user.id, "edit", { floor: floorId ? String(floorId) : null, place: "placeId" in data ? String(data.placeId) : null });
    if (over) return { error: over };
    const result = await guard(() =>
        floorId
            ? rooms.renameFloor(install.id, String(floorId), data.name)
            : rooms.createFloor(install.id, data as { placeId: string; name: string })
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: floorId ? "places.floor.update" : "places.floor.create",
        targetType: "placeFloor",
        targetId: result.value?.id ?? String(floorId)
    });
    return { floor: result.value };
}

/** A place's labels, for the device dialog and the room screen. */
export async function listLabelsAction(
    placeId: string
): Promise<{ labels?: labels.LabelView[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "view", { place: String(placeId) });
    if (over) return { error: over };
    const result = await guard(() => labels.listLabels(install.id, String(placeId)));
    if (result.error) return { error: result.error };
    return { labels: result.value };
}

/** A new label at a place (no id), or a label's new name. */
export async function saveLabelAction(
    labelId: string | null,
    input: unknown
): Promise<{ label?: labels.LabelView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const normalized = schemas.normalizeRoomInput((input ?? {}) as Record<string, unknown>);
    const parsed = labelId
        ? schemas.labelInputSchema.safeParse(normalized)
        : schemas.labelCreateSchema.safeParse(normalized);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.checkDetails") };
    const data = parsed.data;
    const over = await overLimit(user.id, "edit", { label: labelId ? String(labelId) : null, place: "placeId" in data ? String(data.placeId) : null });
    if (over) return { error: over };
    const result = await guard(() =>
        labelId
            ? labels.renameLabel(install.id, String(labelId), data.name)
            : labels.createLabel(install.id, data as { placeId: string; name: string })
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: labelId ? "places.label.update" : "places.label.create",
        targetType: "placeLabel",
        targetId: result.value?.id ?? String(labelId)
    });
    return { label: result.value };
}

/** Remove a label. Its devices stay as they are, without it. */
export async function deleteLabelAction(labelId: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { label: String(labelId) });
    if (over) return { error: over };
    const result = await guard(() => labels.deleteLabel(install.id, String(labelId)));
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.label.delete",
        targetType: "placeLabel",
        targetId: String(labelId)
    });
    return {};
}

/** The groups of lights at a place: the labels that have a light on them. */
export async function listLightGroupsAction(
    placeId: string
): Promise<{ groups?: lightGroupKinds.LightGroupView[]; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "view", { place: String(placeId) });
    if (over) return { error: over };
    const result = await guard(() => lightGroups.listLightGroups(install.id, String(placeId)));
    if (result.error) return { error: result.error };
    return { groups: result.value };
}

/** A new group of lights (no id) or a change to one: name, lights, keep in sync. */
export async function saveLightGroupAction(
    groupId: string | null,
    input: unknown
): Promise<{ group?: lightGroupKinds.LightGroupView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const normalized = schemas.normalizeRoomInput((input ?? {}) as Record<string, unknown>);
    const parsed = groupId
        ? lightGroupKinds.lightGroupInputSchema.safeParse(normalized)
        : lightGroupKinds.lightGroupCreateSchema.safeParse(normalized);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "actions.checkDetails") };
    const over = await overLimit(user.id, "edit", { lightGroup: groupId ? String(groupId) : null, place: "placeId" in parsed.data ? String(parsed.data.placeId) : null });
    if (over) return { error: over };
    const result = await guard(() =>
        lightGroups.saveLightGroup(install.id, groupId ? String(groupId) : null, parsed.data)
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: groupId ? "places.lightGroup.update" : "places.lightGroup.create",
        targetType: "placeLabel",
        targetId: result.value?.id ?? String(groupId)
    });
    return { group: result.value };
}

/** Switch, dim or color a whole group. Every light answers for itself: the ones
 *  that could not are named, and the rest still went. */
export async function controlLightGroupAction(
    groupId: string,
    action: string,
    command?: unknown,
    where?: unknown
): Promise<{
    devices?: DeviceView[];
    notDone?: string[];
    error?: string;
    nearby?: NearbyRefused;
}> {
    const user = await requireUser();
    const install = await requireHomeInstall();
    const known = (lightGroupKinds.GROUP_ACTIONS as readonly string[]).includes(action);
    const setting =
        command === undefined || command === null ? null : deviceCommandSchema.safeParse(command);
    if (!known || (setting !== null && !setting.success))
        return { error: await say("refusals.deviceCannot") };
    let near: NearbyRefused | undefined;
    const result = await guard(async () => {
        try {
            return await lightGroups.controlLightGroup(
                user,
                install.id,
                { id: String(groupId) },
                action as lightGroupKinds.GroupAction,
                setting?.success ? setting.data : undefined,
                reportedLocation(where)
            );
        } catch (caught) {
            if (caught instanceof NearbyRefusal) near = caught.verdict;
            throw caught;
        }
    });
    if (result.error || !result.value)
        return { error: result.error, ...(near ? { nearby: near } : {}) };
    return {
        devices: [...result.value.done],
        notDone: [...result.value.skipped, ...result.value.failed].map((light) => light.name)
    };
}

/** The device being added stands in for one that was reset or swapped: its name,
 *  place, room, groups, automations and lent access move over, the old one goes. */
export async function replaceDeviceAction(
    deviceId: string,
    replacesId: string
): Promise<{ device?: DeviceView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { device: String(deviceId) });
    if (over) return { error: over };
    const over2 = await overLimit(user.id, "edit", { device: String(replacesId) });
    if (over2) return { error: over2 };
    const result = await guard(() =>
        replaceDevice(install.id, String(deviceId), String(replacesId))
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.device.replace",
        targetType: "placeDevice",
        targetId: String(deviceId),
        metadata: { replaced: String(replacesId) }
    });
    return { device: result.value };
}

/** How many automations name each room and floor of a place, for the remove
 *  confirmation to say what stops. */
export async function placeUsesAction(
    placeId: string
): Promise<{ uses?: Record<string, number>; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const over = await overLimit(user.id, "view", { place: String(placeId) });
    if (over) return { error: over };
    const result = await guard(() => automations.placeUses(install.id, String(placeId)));
    if (result.error) return { error: result.error };
    return { uses: result.value };
}

/** Remove a floor. Its rooms stay at the place, on none. */
export async function deleteFloorAction(floorId: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { floor: String(floorId) });
    if (over) return { error: over };
    const result = await guard(() => rooms.deleteFloor(install.id, String(floorId)));
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.floor.delete",
        targetType: "placeFloor",
        targetId: String(floorId)
    });
    return {};
}

/** Remove a room. Its devices stay at the place, in no room. */
export async function deleteRoomAction(roomId: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { room: String(roomId) });
    if (over) return { error: over };
    const result = await guard(() => rooms.deleteRoom(install.id, String(roomId)));
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.room.delete",
        targetType: "placeRoom",
        targetId: String(roomId)
    });
    return {};
}

/** Put a connection's banner away, for this person on every device of theirs. */
export async function dismissAccountBannerAction(accountId: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.read");
    const result = await guard(async () =>
        dismissBanner(user.id, install.id, String(accountId).slice(0, 64))
    );
    return result.error ? { error: result.error } : {};
}
