/**
 * The cameras in the house: reading them, adding one, changing one, removing one.
 *
 * Two shapes come out of here and the difference is the point. `CameraView` is
 * what a screen gets - everything except the password. `CameraTarget` is what the
 * relay and the detectors get, and it carries the decrypted credential, so it is
 * built only where a connection is about to be made and never returned to a
 * caller that renders.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { HomeError } from "./home-error";
import { dropFavoritesOf } from "./favorites";
import { loadEnv } from "@polaris/config";
import {
    cameraVendor,
    hasNativePrivacy,
    rtspUrl,
    talkSupport,
    usesAccountPassword,
    type TalkSupport
} from "./vendors";
import { drawsFromBattery, modelCanPan } from "./camera-models";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import { detectionSettingsSchema, type CameraInput, type CameraSwitch } from "./schemas";
import { DEFAULT_DETECTION, LOCAL_MACHINE, type DetectionSettings } from "./detection";
import { host } from "@polaris/app-host";
import * as rooms from "./rooms";
import { endCameraTalk } from "./talk";
import { MATTER_VENDOR, leavesMatterBridge } from "./matter-code";
import { sameMac } from "./address-follow";
import { macsAt } from "./integrations/mac-locate";

const { dropGrantsFor } = host.accessGrants;

/** A camera as a screen sees it. No credential, ever. */
export interface CameraView {
    readonly id: string;
    /** Set when the viewer's access limit keeps this camera's place out of live
     *  view (`markLiveRefused`); absent for everybody else. */
    readonly liveRefused?: true;
    readonly name: string;
    readonly placeId: string;
    readonly zone: string;
    /** The room of its place it is in, or "" for none. */
    readonly roomId: string;
    readonly vendor: string;
    readonly model: string | null;
    /** The catalog model its owner picked, or "" on one added before the list. */
    readonly modelId: string;
    /** mains | battery | battery-solar. What decides whether Polaris may hold a
     *  connection to this camera at all. */
    readonly power: string;
    readonly address: string;
    /** Where it was before it was found again by its hardware address at
     *  `address`, and when (ISO). Null when it has never moved. */
    readonly addressMovedFrom: string | null;
    readonly addressMovedAt: string | null;
    /** Its hardware address when known, for the address field's suggestion. */
    readonly hardwareAddress: string | null;
    readonly rtspPort: number;
    readonly onvifPort: number | null;
    readonly mainPath: string;
    readonly subPath: string;
    readonly username: string;
    /** Whether a password is stored, so the form can say "unchanged" instead of
     *  arriving blank and looking like there is none. */
    readonly hasPassword: boolean;
    readonly reachVia: string;
    /** The route carrying it now when the route manager moved it off the one
     *  `reachVia` names, else null. */
    readonly activeRoute: string | null;
    readonly detector: string;
    readonly detectorTargetId: string | null;
    readonly detection: DetectionSettings;
    readonly recording: string;
    /** Where its footage is written: a connection id, "local", or "" for
     *  whatever the instance is set to. */
    readonly storageTarget: string;
    readonly retentionDays: number;
    readonly enabled: boolean;
    /** Whether the camera can be pointed somewhere, which is only true when it
     *  answered ONVIF. */
    readonly ptz: boolean;
    /** The last time it answered, as ISO. Null on one nothing has reached yet -
     *  a camera added this morning and never opened has never had the chance. */
    readonly lastSeenAt: string | null;
    /** When it stopped answering, as ISO, and null while it is answering. What
     *  turns a tile that is not drawing into one that says how long it has been
     *  like that. */
    readonly offlineSince: string | null;
    /** Private: nothing Polaris runs reads a frame from it. */
    readonly privacy: boolean;
    /** Whether the camera has a privacy mode of its own that Polaris switches
     *  (Tapo), rather than only Polaris leaving it alone. */
    readonly privacyNative: boolean;
    /** The preset a pan-tilt camera is pointed at when it goes private, or "". */
    readonly privacyPreset: string;
    /** The preset it returns to when privacy goes off, or "". */
    readonly publicPreset: string;
    /** Whether a voice can be played on its speaker from here. */
    readonly talk: TalkSupport;
}

/** A camera as something that is about to connect to it sees it. */
export interface CameraTarget {
    readonly id: string;
    readonly name: string;
    readonly address: string;
    readonly rtspPort: number;
    readonly onvifPort: number | null;
    readonly username: string | null;
    readonly password: string | null;
    readonly reachVia: string;
    readonly activeRoute: string | null;
    /** Full URL of the stream that gets watched and recorded. */
    readonly mainUrl: string;
    /** The small one detection reads. Falls back to the main stream when the
     *  camera publishes only one - detection still has to work there, it just
     *  costs more, and the settings screen says so. */
    readonly subUrl: string;
}

type CameraRow = Awaited<ReturnType<typeof prisma.camera.findFirst>>;

/** The stored detection tuning, or the defaults for a row written before a knob
 *  existed. A malformed blob is not an error a screen should die on: it means
 *  this camera falls back to the defaults, which is what it was doing anyway. */
export function parseDetection(raw: string): DetectionSettings {
    try {
        const parsed = detectionSettingsSchema.safeParse(JSON.parse(raw));
        return parsed.success ? { ...DEFAULT_DETECTION, ...parsed.data } : DEFAULT_DETECTION;
    } catch {
        return DEFAULT_DETECTION;
    }
}

function toView(row: NonNullable<CameraRow>): CameraView {
    return {
        id: row.id,
        name: row.name,
        placeId: row.placeId ?? "",
        zone: row.zone ?? "",
        roomId: row.roomId ?? "",
        vendor: row.vendor,
        model: row.model,
        modelId: row.modelId ?? "",
        power: row.power,
        address: row.address,
        addressMovedFrom: row.addressMovedFrom,
        addressMovedAt: row.addressMovedAt?.toISOString() ?? null,
        hardwareAddress: row.hardwareAddress,
        rtspPort: row.rtspPort,
        onvifPort: row.onvifPort,
        mainPath: row.mainPath ?? "",
        subPath: row.subPath ?? "",
        username: row.username ?? "",
        hasPassword: row.encryptedSecret !== null,
        reachVia: row.reachVia,
        activeRoute: row.activeRoute,
        detector: row.detector,
        detectorTargetId: row.detectorTargetId,
        detection: parseDetection(row.detectionConfig),
        recording: row.recording,
        storageTarget: row.storageTarget ?? "",
        retentionDays: row.retentionDays,
        enabled: row.enabled,
        // A camera that answered ONVIF can be pointed, and so can one whose
        // model says so - which is how a make reached over its own protocol
        // keeps its arrows, having never answered ONVIF to be asked.
        ptz: row.onvifPort !== null || modelCanPan(row.modelId),
        lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
        offlineSince: row.offlineSince?.toISOString() ?? null,
        privacy: row.privacy,
        privacyNative: hasNativePrivacy(row.vendor),
        privacyPreset: row.privacyPreset ?? "",
        publicPreset: row.publicPreset ?? "",
        talk: talkSupport(row.vendor)
    };
}

/** The cameras as somebody who may not manage them is told about them: where a
 *  camera sits on the network stays with whoever manages it. */
export function addressesFor(list: readonly CameraView[], canManage: boolean): CameraView[] {
    return list.map((camera) =>
        canManage
            ? camera
            : { ...camera, address: "", addressMovedFrom: null, hardwareAddress: null }
    );
}

/**
 * Every camera in one place, grouped the way the wall reads: by zone, then by
 * name. One query - a place has tens of cameras, not thousands.
 *
 * Scoped to a place rather than to the whole install, because every screen in
 * this app is about one building. Passing no place answers for all of them,
 * which is what the sweeps and the workers want.
 */
export async function listCameras(
    installedAppId: string,
    placeId?: string | null
): Promise<CameraView[]> {
    const rows = await prisma.camera.findMany({
        where: { installedAppId, ...(placeId ? { placeId } : {}) },
        orderBy: [{ zone: "asc" }, { name: "asc" }]
    });
    return rows.map(toView);
}

/** One camera of this house, or null. Scoped by the install on purpose: an id
 *  from somewhere else must not resolve. */
export async function getCamera(installedAppId: string, id: string): Promise<CameraView | null> {
    const row = await prisma.camera.findFirst({ where: { id, installedAppId } });
    return row ? toView(row) : null;
}

/** These cameras of this house at a place (or placed nowhere yet), in one
 *  read, in the order asked. */
export async function getCamerasAt(
    installedAppId: string,
    placeId: string,
    ids: readonly string[]
): Promise<CameraView[]> {
    if (ids.length === 0) return [];
    const rows = await prisma.camera.findMany({
        where: {
            installedAppId,
            id: { in: [...ids] },
            OR: [{ placeId }, { placeId: null }]
        }
    });
    const byId = new Map(rows.map((row) => [row.id, toView(row)]));
    return ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * Where this camera's detection runs.
 *
 * A camera reached through a server is analyzed on that server, whatever the
 * form said. The alternative is hauling its stream across the link Polaris could
 * not reach the camera over in the first place, to look at it somewhere else -
 * which is slower, costs the tunnel, and fails outright when the worker is on a
 * machine that cannot see the relay at all.
 */
function detectionRunsOn(input: CameraInput): string | null {
    if (input.reachVia.startsWith("server:")) return input.reachVia.slice("server:".length);
    // "This machine" is offered to the picker as `local`, because a machine that
    // is not an enrolled server has no id to offer. In the row it is simply no
    // server at all - which is what every reader of this column already treats
    // null as. Storing the word instead put a value that is not a uuid into a
    // uuid column, and the database said so in its own language, to the person
    // adding a camera.
    return input.detectorTargetId === LOCAL_MACHINE ? null : input.detectorTargetId;
}

/** The paths a camera ends up with: what was typed, else what its make uses. */
function resolvePaths(input: CameraInput): { mainPath: string; subPath: string } {
    const vendor = cameraVendor(input.vendor);
    return {
        mainPath: input.mainPath || vendor.mainPath,
        subPath: input.subPath || vendor.subPath || ""
    };
}

/** Encrypt a camera password for storage, or null to leave the stored one be. */
function secretColumns(password: string | undefined) {
    if (password === undefined || password === "") return null;
    const blob = encryptSecret(password, loadEnv().POLARIS_MASTER_KEY);
    return { encryptedSecret: blob.ciphertext, secretNonce: blob.nonce, secretKeyId: blob.keyId };
}

/**
 * The credential this house already holds for the same account, when the camera
 * being saved has been given none.
 *
 * On TP-Link's own protocol the password is the account's rather than the
 * camera's: a house with four of them is four copies of one password, typed four
 * times and mistyped once. So the second camera onwards can be added with the
 * field left empty and take the one already stored.
 *
 * Copied as the encrypted blob rather than decrypted and re-encrypted: nothing
 * here has to see the password to reuse it.
 */
async function sharedSecret(installedAppId: string, vendor: string) {
    if (!usesAccountPassword(vendor)) return null;
    const rows = await prisma.camera.findMany({
        where: { installedAppId, encryptedSecret: { not: null } },
        select: { vendor: true, encryptedSecret: true, secretNonce: true, secretKeyId: true },
        orderBy: { createdAt: "desc" }
    });
    for (const row of rows) {
        // Only from another camera on an account credential. A camera account is
        // made per camera, so taking one of those would be handing this camera a
        // password that was never its own.
        if (!usesAccountPassword(row.vendor)) continue;
        if (!row.encryptedSecret || !row.secretNonce || !row.secretKeyId) continue;
        return {
            encryptedSecret: row.encryptedSecret,
            secretNonce: row.secretNonce,
            secretKeyId: row.secretKeyId
        };
    }
    return null;
}

/**
 * The room a save leaves the camera in. A room is one of its place's: one at
 * another place is refused. Absent keeps the one it has, unless the camera
 * moved to another place, where that room is not; null or "" is none.
 */
async function settledRoom(
    installedAppId: string,
    input: { readonly roomId?: string | null; readonly placeId?: string | null },
    placeBefore: string | null | undefined
): Promise<string | null | undefined> {
    const wanted = input.roomId;
    if (wanted) {
        const room = await rooms.requireRoom(installedAppId, wanted);
        if (room.placeId !== (input.placeId || null))
            throw new HomeError("That room is at another place");
        return room.id;
    }
    if (wanted === undefined)
        return placeBefore !== undefined && placeBefore !== (input.placeId || null)
            ? null
            : undefined;
    return null;
}

export async function createCamera(
    installedAppId: string,
    input: CameraInput
): Promise<CameraView> {
    const vendor = cameraVendor(input.vendor);
    const paths = resolvePaths(input);
    const secret =
        secretColumns(input.password) ?? (await sharedSecret(installedAppId, input.vendor));
    const roomId = await settledRoom(installedAppId, input, undefined);
    const row = await prisma.camera.create({
        data: {
            installedAppId,
            placeId: input.placeId || null,
            name: input.name,
            zone: input.zone || null,
            roomId: roomId ?? null,
            vendor: input.vendor,
            modelId: input.modelId || null,
            power: input.power,
            address: input.address,
            rtspPort: input.rtspPort,
            // What the make listens on, unless the form was told otherwise. This
            // is the one that makes Tapo work without anybody knowing about 2020.
            onvifPort: input.onvifPort ?? vendor.onvifPort ?? null,
            mainPath: paths.mainPath || null,
            subPath: paths.subPath || null,
            username: input.username || null,
            reachVia: input.reachVia,
            detector: input.detector,
            detectorTargetId: detectionRunsOn(input),
            detectionConfig: JSON.stringify(input.detection),
            recording: input.recording,
            storageTarget: input.storageTarget || null,
            retentionDays: input.retentionDays,
            enabled: input.enabled,
            ...(secret ?? {})
        }
    });
    return toView(row);
}

export async function updateCamera(
    installedAppId: string,
    id: string,
    input: CameraInput
): Promise<CameraView> {
    const existing = await prisma.camera.findFirst({
        where: { id, installedAppId },
        select: {
            id: true,
            placeId: true,
            address: true,
            vendor: true,
            reachVia: true,
            mainPath: true,
            hardwareAddress: true
        }
    });
    if (!existing) throw new HomeError("Camera not found");
    const moved = existing.address !== input.address || existing.vendor !== input.vendor;
    const sameHardware = moved && (await stillAnswersAs(existing, input));
    const roomId = await settledRoom(installedAppId, input, existing.placeId);
    const vendor = cameraVendor(input.vendor);
    const rejoins = leavesMatterBridge(existing, input) && input.vendor === MATTER_VENDOR;
    if (rejoins && !input.password)
        throw new HomeError("Type the pairing code the camera's app shared");
    const paths = rejoins ? { mainPath: "", subPath: "" } : resolvePaths(input);
    // A battery camera is not dialed by the availability pass, and that pass is
    // the only thing that clears an outage. One moved onto a battery make while
    // it was down would keep the clock it was carrying for good: every screen
    // reading "not answering since" a date that can never advance, and the event
    // in the log left open on an outage nothing will ever close.
    const battery = drawsFromBattery(input.power);
    if (battery) {
        await prisma.cameraEvent.updateMany({
            where: { cameraId: id, kind: "offline", endedAt: null },
            data: { endedAt: new Date() }
        });
    }
    const row = await prisma.camera.update({
        where: { id },
        data: {
            ...(battery ? { offlineSince: null, offlineReportedAt: null } : {}),
            ...(moved ? { controlPin: null, addressMovedFrom: null, addressMovedAt: null } : {}),
            ...(moved && !sameHardware ? { hardwareAddress: null } : {}),
            placeId: input.placeId || null,
            name: input.name,
            zone: input.zone || null,
            ...(roomId !== undefined ? { roomId } : {}),
            vendor: input.vendor,
            modelId: input.modelId || null,
            power: input.power,
            address: input.address,
            rtspPort: input.rtspPort,
            onvifPort: input.onvifPort ?? vendor.onvifPort ?? null,
            mainPath: paths.mainPath || null,
            subPath: paths.subPath || null,
            username: input.username || null,
            reachVia: input.reachVia,
            // A new preferred route, or a camera somewhere else, is the owner's
            // word on how to reach it: whatever the route manager had moved it
            // onto is dropped, and it fails over again from there if it must.
            ...(moved || existing.reachVia !== input.reachVia
                ? { activeRoute: null, routeChangedAt: null }
                : {}),
            detector: input.detector,
            detectorTargetId: detectionRunsOn(input),
            detectionConfig: JSON.stringify(input.detection),
            recording: input.recording,
            storageTarget: input.storageTarget || null,
            retentionDays: input.retentionDays,
            enabled: input.enabled,
            // An empty password field on an edit means "leave it": the stored one
            // is never sent to the browser, so blank cannot mean "clear it"
            // without silently locking Polaris out of the camera.
            ...(secretColumns(input.password) ?? {})
        }
    });
    if (!input.enabled || moved || existing.reachVia !== input.reachVia) await endCameraTalk(id);
    return toView(row);
}

/** Whether the camera's new address is where its known MAC answers, as when the
 *  owner takes the address it was found at by that MAC: the same unit, so what
 *  identifies it is kept. */
async function stillAnswersAs(
    existing: { address: string; vendor: string; hardwareAddress: string | null },
    input: CameraInput
): Promise<boolean> {
    if (!existing.hardwareAddress || existing.vendor !== input.vendor) return false;
    const address = input.address.trim();
    const macs = await macsAt([address]).catch(() => new Map<string, string>());
    return sameMac(macs.get(address), existing.hardwareAddress);
}

/** Remove a camera and everything it recorded. The rows cascade; the files it
 *  wrote are dropped by the retention sweep, which is the one thing that knows
 *  how to reach the storage they went to. */
export async function deleteCamera(installedAppId: string, id: string): Promise<void> {
    const existing = await prisma.camera.findFirst({
        where: { id, installedAppId },
        select: { id: true }
    });
    if (!existing) throw new HomeError("Camera not found");
    // The shares go by hand: a grant addresses its subject by kind and id rather
    // than by foreign key, so nothing takes them away on the camera's behalf.
    await dropGrantsFor("place.camera", id);
    await dropFavoritesOf("camera", id);
    await prisma.camera.delete({ where: { id } });
    await endCameraTalk(id);
}

/** Flip a camera on or off, or change what it keeps, leaving the rest of it as
 *  it is. Returns the camera as it now stands. */
export async function switchCamera(
    installedAppId: string,
    id: string,
    change: CameraSwitch
): Promise<CameraView> {
    const existing = await prisma.camera.findFirst({
        where: { id, installedAppId },
        select: { id: true }
    });
    if (!existing) throw new HomeError("Camera not found");
    const row = await prisma.camera.update({
        where: { id },
        data: {
            ...(change.enabled !== undefined ? { enabled: change.enabled } : {}),
            ...(change.recording !== undefined ? { recording: change.recording } : {})
        }
    });
    if (change.enabled === false) await endCameraTalk(id);
    return toView(row);
}

/** The stored password, or null when the camera needs none. Throws only when the
 *  master key has changed under a stored credential, which is a real failure and
 *  has to be said rather than swallowed into "camera offline". */
async function cameraPassword(row: NonNullable<CameraRow>): Promise<string | null> {
    if (!row.encryptedSecret || !row.secretNonce || !row.secretKeyId) return null;
    return decryptSecret(
        {
            // Prisma hands bytes back as a Uint8Array; the envelope is written in
            // Buffers.
            ciphertext: Buffer.from(row.encryptedSecret),
            nonce: Buffer.from(row.secretNonce),
            keyId: row.secretKeyId
        },
        loadEnv().POLARIS_MASTER_KEY
    );
}

/**
 * A camera in the form something that connects to it needs, credential included.
 *
 * Never hand the result to a component. It is built for the relay's configuration
 * and for the ONVIF client, both of which run on the server and both of which
 * need the password to say anything to the camera at all.
 */
export async function cameraTarget(
    installedAppId: string,
    id: string
): Promise<CameraTarget | null> {
    const row = await prisma.camera.findFirst({ where: { id, installedAppId } });
    if (!row) return null;
    const password = await cameraPassword(row);
    const auth = { username: row.username, password };
    const endpoint = { address: row.address, rtspPort: row.rtspPort };
    const mainUrl = rtspUrl(endpoint, row.mainPath ?? "", auth);
    return {
        id: row.id,
        name: row.name,
        address: row.address,
        rtspPort: row.rtspPort,
        onvifPort: row.onvifPort,
        username: row.username,
        password,
        reachVia: row.reachVia,
        activeRoute: row.activeRoute,
        mainUrl,
        subUrl: row.subPath ? rtspUrl(endpoint, row.subPath, auth) : mainUrl
    };
}

/**
 * The sign-ins a camera's own control API may take, best first, password
 * included. Server-only, like `cameraTarget`.
 *
 * Tapo control wants the TP-Link account (user `admin`, the app password): the
 * camera account made for RTSP signs in as a third party and is refused on
 * current firmware. So the account password goes first - this camera's when
 * it is reached with it, otherwise one stored for another camera of the house,
 * since it is one password per account - and the camera's own account second,
 * for old firmware that takes it.
 */
export async function controlCredentials(
    installedAppId: string,
    id: string
): Promise<{ username: string; password: string }[]> {
    const row = await prisma.camera.findFirst({ where: { id, installedAppId } });
    if (!row) return [];
    const own = await cameraPassword(row);
    const tried: { username: string; password: string }[] = [];
    let account = usesAccountPassword(row.vendor) ? own : null;
    if (!account) {
        const shared = await sharedSecret(installedAppId, "tapo-cloud");
        account = shared ? await cameraPassword({ ...row, ...shared }) : null;
    }
    if (account) tried.push({ username: "admin", password: account });
    if (own && row.username && !usesAccountPassword(row.vendor))
        tried.push({ username: row.username, password: own });
    return tried;
}

/** Every enabled camera as a connection target, for the relay's configuration.
 *  One pass rather than a query per camera - the relay is written whole. */
export async function cameraTargets(installedAppId: string): Promise<CameraTarget[]> {
    const rows = await prisma.camera.findMany({
        where: { installedAppId, enabled: true, privacy: false }
    });
    return Promise.all(
        rows.map(async (row) => {
            const password = await cameraPassword(row);
            const auth = { username: row.username, password };
            const endpoint = { address: row.address, rtspPort: row.rtspPort };
            const mainUrl = rtspUrl(endpoint, row.mainPath ?? "", auth);
            return {
                id: row.id,
                name: row.name,
                address: row.address,
                rtspPort: row.rtspPort,
                onvifPort: row.onvifPort,
                username: row.username,
                password,
                reachVia: row.reachVia,
                activeRoute: row.activeRoute,
                mainUrl,
                subUrl: row.subPath ? rtspUrl(endpoint, row.subPath, auth) : mainUrl
            };
        })
    );
}
