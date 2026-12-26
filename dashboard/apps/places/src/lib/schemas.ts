/**
 * What a camera's settings have to look like, for the form and for the server.
 *
 * One schema and one normalizer, imported by both, so the browser cannot be
 * shown a rule the server does not enforce and the server cannot reject
 * something the form called fine. Normalizing runs first and everywhere: a
 * hostname typed with a capital, a path pasted without its leading slash and a
 * name with a trailing space are the same camera, and deciding that at the last
 * moment is how a house ends up with two of it.
 */

import { z } from "zod";
import { reportsOwnAlerts } from "./vendors";
import { MATTER_VENDOR, matterCodeIssue, normalizeMatterCode } from "./matter-code";
import { BATTERY_LINE_LIMITS } from "./automation-kinds";
import {
    POWER_SOURCES,
    askPowerFor,
    cameraModel,
    drawsFromBattery,
    vendorForModel
} from "./camera-models";
import { DETECTORS, LOCAL_MACHINE, OBJECT_CLASSES, type Detector } from "./detection";
import { MAX_ZONE_POINTS, MIN_ZONE_POINTS, ZONE_KINDS } from "@polaris/core";

/** How a camera's address is written down, whatever was typed. Hostnames are
 *  case-insensitive and an address is compared, so it is lowered; an IP is
 *  unaffected by that. Any scheme or path somebody pasted in front is dropped -
 *  people paste whole RTSP URLs into address fields, and always will. */
export function normalizeAddress(value: string): string {
    const trimmed = value.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    return (trimmed.split("/")[0] ?? "").replace(/\/+$/, "").toLowerCase();
}

/** A stream path as the camera wants it: leading slash, no trailing one, and
 *  empty left empty (which means "ask the camera"). */
export function normalizeStreamPath(value: string): string {
    const trimmed = value.trim();
    if (!trimmed) return "";
    const withoutHost = trimmed.replace(/^rtsp:\/\/[^/]+/i, "");
    const path = withoutHost.startsWith("/") ? withoutHost : `/${withoutHost}`;
    return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** Everything a camera row's editable text is put through, on both sides. */
export function normalizeCameraInput<T extends Record<string, unknown>>(input: T): T {
    const value = { ...input } as Record<string, unknown>;
    if (typeof value.name === "string") value.name = value.name.trim();
    if (typeof value.zone === "string") value.zone = value.zone.trim();
    if (typeof value.address === "string") value.address = normalizeAddress(value.address);
    if (typeof value.mainPath === "string") value.mainPath = normalizeStreamPath(value.mainPath);
    if (typeof value.subPath === "string") value.subPath = normalizeStreamPath(value.subPath);
    if (typeof value.username === "string") value.username = value.username.trim();
    // A Matter pairing code is stored as the bridge reads it: no spaces or
    // dashes, a QR text upper-cased.
    if (value.vendor === MATTER_VENDOR && typeof value.password === "string")
        value.password = normalizeMatterCode(value.password);
    // The model narrows how the camera can be reached; it does not overrule how
    // it IS reached. A wired Tapo answers RTSP and TP-Link's own protocol both,
    // and a camera that has been streaming over one of them for months must not
    // be moved onto the other because somebody opened the form to fix its name.
    // So what it is on wins wherever the model still supports it.
    if (typeof value.modelId === "string" && cameraModel(value.modelId)) {
        value.vendor = vendorForModel(
            value.modelId,
            typeof value.vendor === "string" ? value.vendor : null
        );
    }
    // A camera that cannot run off a battery is not asked how it is powered, so
    // an answer arriving for one is not a preference to keep - it is a stale
    // field from a model that was chosen and then changed.
    if (typeof value.modelId === "string" && !askPowerFor(value.modelId)) {
        value.power = "mains";
    }
    // A camera on its own charge, with nothing said about what it should watch,
    // watches nothing. The defaults below are written for a camera on a wire,
    // where holding a stream open costs nothing - on a battery the same defaults
    // are a camera that runs flat and switches itself off.
    //
    // Only where the field is absent, which is what "nothing was said" looks
    // like: an answer that was given is its owner's, and they are warned what it
    // costs where they give it. Here rather than after the schema, because the
    // schema fills the field in before anything downstream can tell the two
    // apart.
    if (drawsFromBattery(value.power as string)) {
        if (value.detector === undefined) value.detector = "none";
        if (value.recording === undefined) value.recording = "off";
    }
    if (typeof value.vendor === "string" && typeof value.detector === "string") {
        value.detector = settledDetector(value.vendor, value.detector as Detector);
    }
    return value as T;
}

/**
 * The rung a camera is actually left on, once the make has had its say.
 *
 * The camera's own alerts arrive over ONVIF, and a make that speaks none cannot
 * send them - so a camera left on that rung would sit there having noticed
 * nothing, with no way to tell that from a quiet garden. It drops to "nothing"
 * rather than up to the rung that watches the stream: the makes this applies to
 * are the battery ones, and a detector reading a stream all day is the one thing
 * that flattens them. Anything above this is still choosable, and the form says
 * what it costs.
 */
function settledDetector(vendor: string, detector: Detector): Detector {
    return detector === "camera" && !reportsOwnAlerts(vendor) ? "none" : detector;
}

/** What a camera may keep: nothing, the moments something moved, or everything. */
export const RECORDING_MODES = ["off", "motion", "continuous"] as const;

/**
 * The two switches a camera is flipped by from the wall or the list, without
 * opening its form: whether Polaris uses it at all, and what it keeps. At least
 * one of them, and nothing else - the form is where the rest of a camera changes.
 */
export const cameraSwitchSchema = z
    .object({
        enabled: z.boolean().optional(),
        recording: z.enum(RECORDING_MODES).optional()
    })
    .strict()
    .refine((value) => value.enabled !== undefined || value.recording !== undefined);

export type CameraSwitch = z.infer<typeof cameraSwitchSchema>;

/** What the database will accept where it wants a uuid. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A host or address, once normalized. Deliberately permissive about shape - a
 *  camera can be at an IP, a hostname, or a name only the local network knows -
 *  and strict about what cannot be in one. */
const addressSchema = z
    .string()
    .trim()
    .min(1, "Where is the camera?")
    .max(255)
    .refine(
        (value) => !/[\s@/\\]/.test(value),
        "Just the address: no slashes, spaces or credentials"
    );

const portSchema = z.coerce.number().int().min(1).max(65535);

export const detectionSettingsSchema = z.object({
    sensitivity: z.coerce.number().int().min(1).max(100),
    // Floor of one second rather than zero: "as often as possible" is not a
    // setting anybody wants once they have it, and zero would let one camera
    // saturate whatever it runs on.
    minGapSeconds: z.coerce.number().int().min(1).max(3600),
    // Zero is allowed and means "report the instant anything moves", which is
    // what somebody watching a doorway for a courier wants and what a camera
    // pointed at a hedge must never be set to.
    settleSeconds: z.coerce.number().int().min(0).max(60),
    classes: z.array(z.enum(OBJECT_CLASSES)).max(OBJECT_CLASSES.length),
    faceThreshold: z.coerce.number().int().min(1).max(100),
    hours: z
        .object({
            from: z.coerce.number().int().min(0).max(23),
            to: z.coerce.number().int().min(0).max(23)
        })
        .nullable()
});

/** Where the RTSP connection is made from: here, or a server that can see the
 *  camera when Polaris cannot. */
const reachViaSchema = z
    .string()
    .trim()
    .regex(/^(direct|server:[0-9a-f-]{36})$/i, "Choose where this camera is reached from");

export const cameraFieldsSchema = z.object({
    name: z.string().trim().min(1, "Give it a name").max(64),
    /** The place it is in. Checked against this install's places before it is
     *  stored - an id in a form is a request, not a fact. */
    placeId: z.string().trim().max(64).default(""),
    zone: z.string().trim().max(64).default(""),
    /** Which of its place's rooms it is in; null or "" is none. Absent leaves it
     *  as it is, so a caller from before rooms saves without losing one. */
    roomId: z.string().trim().max(64).nullable().optional(),
    vendor: z.string().trim().min(1).max(32),
    /** The catalog model, when one was picked. Empty is allowed and means the
     *  make alone decides, which is what a camera added before the list existed
     *  carries and what an API call may reasonably send. */
    modelId: z.string().trim().max(64).default(""),
    power: z.enum(POWER_SOURCES).default("mains"),
    address: addressSchema,
    rtspPort: portSchema.default(554),
    onvifPort: portSchema.nullable().default(null),
    /** Empty means "ask the camera over ONVIF", which is what most cameras get. */
    mainPath: z.string().trim().max(255).default(""),
    subPath: z.string().trim().max(255).default(""),
    username: z.string().trim().max(128).default(""),
    /** Absent on an edit that is not changing it - a stored password is never
     *  sent back to the browser, so an empty field means "leave it alone" rather
     *  than "clear it". */
    password: z.string().max(255).optional(),
    reachVia: reachViaSchema.default("direct"),
    detector: z.enum(DETECTORS).default("camera"),
    /**
     * The server detection runs on, when the chosen rung runs anywhere at all.
     *
     * An enrolled server's id, or the word for Polaris' own machine, which has
     * none. Checked here rather than left open, because the column behind it
     * takes uuids and nothing else: anything that is neither is a request that
     * ends as a database error in front of whoever was adding a camera.
     */
    detectorTargetId: z
        .string()
        .trim()
        .max(64)
        .refine(
            (value) => value === "" || value === LOCAL_MACHINE || UUID.test(value),
            "Choose where detection should run"
        )
        .nullable()
        .default(null),
    detection: detectionSettingsSchema,
    recording: z.enum(RECORDING_MODES).default("motion"),
    /** A storage connection id, "local", or empty for the instance default. The
     *  value is checked against what this instance actually has before it is
     *  stored - an id in a form is a request, not a destination. */
    storageTarget: z.string().trim().max(64).default(""),
    // A month at the top. Longer than that is a storage decision that should be
    // made deliberately with a bigger disk, not typed into a box.
    retentionDays: z.coerce.number().int().min(1).max(365).default(7),
    enabled: z.boolean().default(true)
});

/**
 * A camera's settings, as they will be stored.
 *
 * The detector is settled here rather than only in the normalizer, because the
 * normalizer runs before Zod fills the field in: a payload that names a make
 * with no ONVIF and leaves `detector` out arrives with nothing to correct and
 * then defaults to the camera's own alerts - the exact dead setting the rule
 * exists to keep out of the database.
 */
export const cameraInputSchema = cameraFieldsSchema
    .superRefine((value, context) => {
        // The same check the form makes while the code is typed: a code with a
        // wrong check digit is refused here, not after a minute of the camera
        // not answering. Absent is fine - an added camera keeps no code to send.
        if (value.vendor !== MATTER_VENDOR || !value.password) return;
        if (matterCodeIssue(value.password) !== null)
            context.addIssue({
                code: "custom",
                path: ["password"],
                // i18n-ignore: shown through placesRefusalText (refusals.matterCodeInvalid)
                message: "That pairing code is not one a Matter camera gives"
            });
    })
    .transform((value) => ({
        ...value,
        detector: settledDetector(value.vendor, value.detector)
    }));

/** The few fields the reachability check needs, taken off the same object so the
 *  address and the account are judged by the rules that will store them. */
export const cameraProbeInputSchema = cameraFieldsSchema.pick({
    address: true,
    onvifPort: true,
    username: true,
    password: true,
    vendor: true
});

export type CameraInput = z.infer<typeof cameraInputSchema>;

/** Validate what arrived from a form or an API call, normalizing first so the
 *  rules judge the value that will actually be stored. */
export function parseCameraInput(input: unknown): CameraInput {
    return cameraInputSchema.parse(normalizeCameraInput((input ?? {}) as Record<string, unknown>));
}

/**
 * A zone drawn on a camera.
 *
 * The points arrive from a browser as pairs already in frame-relative units,
 * because the editor cannot know what size the detector will decode and the
 * detector cannot know what size the editor drew on. They are clamped rather
 * than rejected: a polygon dragged a few pixels past the edge of the picture is
 * somebody drawing to the corner, not somebody sending a bad request.
 */
const zonePointSchema = z.tuple([
    z.coerce.number().min(-1).max(2),
    z.coerce.number().min(-1).max(2)
]);

export const cameraZoneInputSchema = z.object({
    name: z.string().trim().min(1, "Give the area a name").max(64),
    kind: z.enum(ZONE_KINDS).default("watch"),
    points: z
        .array(zonePointSchema)
        .min(MIN_ZONE_POINTS, "An area needs at least three corners")
        .max(MAX_ZONE_POINTS, "That is more corners than an area needs"),
    /** Empty means every class this camera reports. */
    objects: z.array(z.enum(OBJECT_CLASSES)).max(OBJECT_CLASSES.length).default([]),
    // One frame means "the moment the box lands in it", which is right for a
    // doorway and wrong for anything with a boundary running through open
    // ground.
    inertia: z.coerce.number().int().min(1).max(30).default(3),
    // A quarter of an hour at the top. Longer than that is not loitering, it is
    // living there.
    loiterSeconds: z.coerce.number().int().min(0).max(900).default(0),
    enabled: z.boolean().default(true)
});

export type CameraZoneInput = z.infer<typeof cameraZoneInputSchema>;

/** What a zone's editable text is put through, on both sides. Trimmed first so
 *  two areas cannot be told apart by a trailing space, which the camera-unique
 *  name constraint would then let through. */
export function normalizeZoneInput(input: unknown): Record<string, unknown> {
    const value = { ...((input ?? {}) as Record<string, unknown>) };
    if (typeof value.name === "string") value.name = value.name.trim();
    return value;
}

/** What an alert can be written about. The detection ladder's vocabulary, and
 *  nothing else: a rule names a thing a camera saw. */
export const ALERT_KINDS = [
    "motion",
    "person",
    "face",
    "vehicle",
    "animal",
    "package",
    "tamper",
    "offline"
] as const;

/**
 * An alert, as the form fills it in and as the server stores it.
 *
 * Every field is a request rather than a fact: the recipients decide who is
 * added to a private conversation and the areas are matched against what an
 * event recorded, so both are shaped here before anything is written.
 */
export const alertRuleInputSchema = z.object({
    name: z.string().trim().min(1, "Give it a name").max(80),
    /** Filled in from the switcher when the form left it out. */
    placeId: z.string().regex(UUID, "Unknown place").nullable().default(null),
    cameraId: z.string().regex(UUID, "Unknown camera").nullable().default(null),
    kinds: z
        .array(z.enum(ALERT_KINDS))
        .min(1, "Choose what it should tell you about")
        .max(ALERT_KINDS.length),
    /** One person by the name the recognizer put to them, or anybody. */
    label: z.string().trim().max(120).nullable().default(null),
    zones: z.array(z.string().trim().min(1).max(64)).max(64).default([]),
    hours: z
        .object({
            from: z.coerce.number().int().min(0).max(23),
            to: z.coerce.number().int().min(0).max(23)
        })
        .nullable()
        .default(null),
    recipients: z.array(z.string().regex(UUID, "Unknown person")).min(1, "Choose who to tell"),
    notify: z.boolean().default(false),
    enabled: z.boolean().default(true)
});

export type AlertRuleInput = z.infer<typeof alertRuleInputSchema>;

/** What a discovery sweep is asked for: one subnet, or the one Polaris is on. */
export const discoveryInputSchema = z.object({
    /** CIDR to sweep, e.g. "192.168.1.0/24". Empty means the network Polaris
     *  itself sits on. */
    subnet: z
        .string()
        .trim()
        .max(64)
        .refine(
            (value) => value === "" || /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(value),
            "Write it as 192.168.1.0/24"
        )
        .default(""),
    /** A server to sweep from, for a network Polaris cannot see itself. */
    fromServerId: z.string().trim().max(64).nullable().default(null)
});

export type DiscoveryInput = z.infer<typeof discoveryInputSchema>;

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

/**
 * Connecting an account, hub or box a place's devices are reached through.
 *
 * The fields are not listed here, and that is the point: which ones a connection
 * needs is the connection's own business, and a schema that named them would have
 * to be edited every time a make was added. So this checks the envelope - which
 * connection, what to call it, and a flat set of strings - and the registry checks
 * the contents against the fields that connection actually declared.
 *
 * Whether the credential works is not a rule a schema can hold: that is the
 * account answering, and the call that connects is what asks.
 */
export const deviceAccountSchema = z.object({
    /** Which way in - see DEVICE_CONNECTIONS. */
    connection: z.string().trim().min(1, "Pick how to connect it").max(64),
    /** What to call it in the list, since a company may have more than one and
     *  the make alone stops telling them apart. */
    label: z.string().trim().max(60).default(""),
    fields: z.record(z.string().max(64), z.string().max(500)).default({})
});

export type DeviceAccountInput = z.infer<typeof deviceAccountSchema>;

/** One of a connected account's switches (`ConnectionOption`), on or off.
 *  Whether the connection has that switch is the service's to check. */
export const deviceAccountOptionSchema = z.object({
    accountId: z.string().uuid(),
    key: z.string().trim().min(1).max(64),
    on: z.boolean()
});

/** Asking a connection which units it finds on the network. `fresh` is the
 *  "look again" button: anything else may be answered from a scan a few
 *  seconds old. */
export const discoverUnitsSchema = z.object({
    connection: z.string().trim().min(1, "Pick how to connect it").max(64),
    fresh: z.boolean().default(false)
});

/**
 * One step of pairing: the same connection, label and fields, plus what the
 * attempt was started with and, when this is a reconnect, the account it is for.
 * The state is whatever the driver's `start` answered and is checked again by the
 * driver itself - it has been through a browser.
 */
export const devicePairingSchema = deviceAccountSchema.extend({
    // A Philips sign-in token is longer than a scanned code; nothing in the
    // state is a secret either way (`drivers/contract.ts`).
    state: z.record(z.string().max(64), z.string().max(4000)).default({}),
    accountId: z.string().trim().max(64).optional(),
    /** Answer as soon as the sign-in is accepted and stored, before the devices
     *  are read, so the screen can say so; `finishDevicePairingAction` reads them. */
    defer: z.boolean().optional()
});

/** What somebody can change about a device here. The rest belongs to the account
 *  it came from and is read back by every sync. */
/** A low-battery line, as a whole share between the limits. An empty field is
 *  NaN, which reads as the same complaint rather than a type error. */
export const batteryLineSchema = z
    .number({ invalid_type_error: "Between 1 and 99" })
    .int("Between 1 and 99")
    .min(BATTERY_LINE_LIMITS.min, "Between 1 and 99")
    .max(BATTERY_LINE_LIMITS.max, "Between 1 and 99");

export const deviceEditSchema = z.object({
    name: z.string().trim().min(1, "Give it a name").max(80),
    /** Where at the place it is ("Front door"), matching a camera's zone so the
     *  two group together on any screen that shows both. */
    zone: z.string().trim().max(60).default(""),
    placeId: z.string().trim().max(64).nullable().default(null),
    /** Off is a device somebody wants on the screen and off the controls - a lock
     *  on a door that is not theirs to open. */
    controllable: z.boolean().default(true),
    /** Which of its place's rooms it is in; null is none. Absent leaves it as it
     *  is, so a screen from before rooms saves without losing one. */
    roomId: z.string().trim().max(64).nullable().optional(),
    /** Where its battery reads as low, 1-99; null is its kind's line. Absent
     *  leaves it as it is, so a screen from before this saves without one. */
    batteryLowPercent: batteryLineSchema.nullable().optional(),
    /** The labels it carries; absent leaves them as they are. */
    labelIds: z.array(z.string().trim().min(1).max(64)).max(20).optional()
});

export type DeviceEditInput = z.infer<typeof deviceEditSchema>;

/** A room's name and floor, as both sides of the wire check them. */
export const roomInputSchema = z.object({
    name: z.string().trim().min(1, "Give it a name").max(60),
    floor: z.string().trim().max(40).default(""),
    /** The floor picked by id; wins over `floor`, empty is none. Absent is a
     *  screen from before floors were rows, which names the floor alone. */
    floorId: z.string().trim().max(64).optional()
});

/** A new room, at the place it is for. */
export const roomCreateSchema = roomInputSchema.extend({
    placeId: z.string().trim().min(1).max(64)
});

/** Every string a room carries, trimmed on both sides of the wire. */
export function normalizeRoomInput<T extends Record<string, unknown>>(input: T): T {
    const value = { ...input } as Record<string, unknown>;
    for (const key of ["name", "floor", "floorId", "placeId"]) {
        if (typeof value[key] === "string") value[key] = (value[key] as string).trim();
    }
    return value as T;
}

/** Every string a device edit carries, trimmed on both sides of the wire. */
export function normalizeDeviceInput<T extends Record<string, unknown>>(input: T): T {
    const value = { ...input } as Record<string, unknown>;
    if (typeof value.name === "string") value.name = value.name.trim();
    if (typeof value.zone === "string") value.zone = value.zone.trim();
    return value as T;
}

export type RoomCreateInput = z.infer<typeof roomCreateSchema>;

/** A label's name, as both sides of the wire check it. */
export const labelInputSchema = z.object({
    name: z.string().trim().min(1, "Give it a name").max(40)
});

/** A new label, at the place it is for. */
export const labelCreateSchema = labelInputSchema.extend({
    placeId: z.string().trim().min(1).max(64)
});

/** A floor's name, as both sides of the wire check it. */
export const floorInputSchema = z.object({
    name: z.string().trim().min(1, "Give it a name").max(40)
});

/** A new floor, at the place it is for. */
export const floorCreateSchema = floorInputSchema.extend({
    placeId: z.string().trim().min(1).max(64)
});

const chosenPosition = z.string().trim().min(1).max(64).nullable();

/** Where a camera turns as its privacy goes on and off; null leaves it. */
export const privacyPositionsSchema = z.object({
    cameraId: z.string().uuid(),
    on: chosenPosition,
    off: chosenPosition
});
