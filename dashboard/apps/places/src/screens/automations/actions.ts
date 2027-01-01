"use server";

/**
 * Everything the automation screens call.
 *
 * Reading them is `home.read`, as reading the devices is. Writing one, switching
 * it, running it and removing it is `home.manage`: an automation is a standing
 * instruction to operate the house with nobody at the button, which is the same
 * kind of decision as connecting the account the doors are on - and somebody
 * lent one door holds neither. One that operates a device also needs the saver
 * to hold `home.control`, because it will act with their rights.
 *
 * Failures come back as `{ error }`, and a definition the schema refuses comes
 * back as `{ issues }` with where each one belongs, so the editor can put it
 * under the field rather than above the form.
 */

import { requireAt } from "../../lib/limit";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { host } from "@polaris/app-host";
import { placesT } from "../../lib/i18n";
import * as rooms from "../../lib/rooms";
import * as labels from "../../lib/labels";
import * as places from "../../lib/places";
import type { Coordinate } from "@polaris/core";
import * as devices from "../../lib/devices";
import { requireHome } from "../../lib/access";
import { openPlaceShelf } from "../../lib/shelf";
import { guard, overLimit, openPlaceId } from "../../lib/action-guard";
import * as auto from "../../lib/automation-kinds";
import * as automations from "../../lib/automations";
import { currentPlace } from "../../lib/current-place";
import * as cameras from "../../lib/cameras";
import * as cameraSets from "../../lib/camera-sets";
import { privacyGroups } from "../../lib/privacy-kinds";
import { moveAutomationNow } from "../../lib/automation-move";
import { draftGraph } from "../../lib/automation-convert";
import { autoOffName, issueText, temperatureOffName } from "../../lib/automation-words";
import type { DeviceView } from "../../lib/device-kinds";
import { HomeError } from "../../lib/home-error";
import { firstAndNamed, searchOptions } from "../../lib/automation-options";
import { targetScope } from "../../lib/automation-scope";
import * as purposes from "../../lib/automation-purposes";
import {
    DEVICE_FILTERS,
    DEVICE_LOOKUP_MAX,
    referencedDeviceIds,
    type DeviceFilter
} from "../../lib/automation-device-filters";
import type { FloorView, LabelView, RoomView } from "../../lib/room-kinds";

const { recordAudit } = host.auditService;
const { sessionCan, sessionCanAny } = host.session;

/** A complaint about one field, already in the reader's words. */
export interface AutomationFieldIssue {
    readonly path: readonly (string | number)[];
    readonly message: string;
}

/** Which places a list is of: one, every one, or (absent) the one being looked at. */
const listScope = z.union([z.object({ placeId: z.string().uuid() }), z.literal("all")]).optional();

/** The automations of the place being looked at - or of `scope` - and the devices they name. */
export async function listAutomationsAction(scope?: unknown): Promise<{
    automations?: auto.AutomationView[];
    devices?: DeviceView[];
    /** The place's rooms, which a block naming a room or a floor is told by. */
    rooms?: RoomView[];
    /** The labels at those places, which a block naming a label is told by. */
    labels?: LabelView[];
    placeId?: string;
    error?: string;
}> {
    const { install } = await requireHome("home.read");
    const asked = listScope.safeParse(scope);
    if (!asked.success) return { error: (await placesT())("automations.errors.placeGone") };
    const wanted = asked.data;
    const result = await guard(async () => {
        const { current, places: every } = await currentPlace(install.id);
        // An id from another install is not one of these, and lists nothing.
        const ids =
            wanted === "all"
                ? every.map((place) => place.id)
                : wanted
                  ? every.some((place) => place.id === wanted.placeId)
                      ? [wanted.placeId]
                      : []
                  : [current.id];
        const list = ids.length > 0 ? await automations.listAutomations(install.id, ids) : [];
        const unmoved = list.filter((automation) => !automation.movedTo);
        const [found, roomList, labelList] = unmoved.length
            ? await Promise.all([
                  devices.getDevices(
                      install.id,
                      referencedDeviceIds(unmoved.map((automation) => automation.definition))
                  ),
                  rooms.listRooms(install.id, ids),
                  labels.listLabels(install.id, ids)
              ])
            : [[], [], []];
        return {
            list,
            found,
            roomList,
            labelList,
            placeId: ids.length === 1 ? ids[0] : undefined
        };
    });
    if (result.error) return { error: result.error };
    return {
        automations: result.value?.list,
        devices: result.value?.found,
        rooms: result.value?.roomList,
        labels: result.value?.labelList,
        placeId: result.value?.placeId
    };
}

export interface DeviceAvailability {
    readonly watchable: boolean;
    readonly sensor: boolean;
    readonly operable: boolean;
    /** Two or more, which keeping devices in sync takes. */
    readonly mirrorable: boolean;
}

/** What the editor draws its pickers from, for one place. Devices are not in
 *  it: the pickers search them, and what an automation names is looked up. */
export interface EditorContext {
    readonly placeId: string;
    /** Whether the place has anything each kind of picker could offer. */
    readonly has: DeviceAvailability;
    readonly siblings: { readonly id: string; readonly name: string }[];
    /** The place's rooms, which the add dialog groups devices by. Absent reads
     *  as none. */
    readonly rooms?: RoomView[];
    /** The place's floors, a floor with no room on it among them. */
    readonly floors?: FloorView[];
    /** The place's labels, which a block can name or leave out. Absent reads
     *  as none. */
    readonly labels?: LabelView[];
    /** Where the place is, for the sun blocks' times. Null until set. */
    readonly location?: Coordinate | null;
    /** Whether the reader may set that location. */
    readonly canSetLocation?: boolean;
    /** The camera privacy targets of the place - its cameras, zones, rooms,
     *  sets and the place itself. Absent reads as none. */
    readonly privacyTargets?: { readonly target: string; readonly label: string }[];
}

async function editorContext(
    installedAppId: string,
    placeId: string,
    /** The automation, camera or privacy target the block on screen names. */
    named: readonly string[] = []
): Promise<EditorContext> {
    const count = (filter: DeviceFilter, enough = 1) =>
        devices.countDevices(installedAppId, placeId, filter, enough);
    const [has, list, roomList, floorList, labelList, place, cameraList, setList] =
        await Promise.all([
            Promise.all([
                count("watchable"),
                count("sensor"),
                count("operable"),
                count("mirrorable", 2)
            ]).then(([watched, sensors, operated, mirrored]) => ({
                watchable: watched > 0,
                sensor: sensors > 0,
                operable: operated > 0,
                mirrorable: mirrored > 1
            })),
            automations.listAutomationNames(installedAppId, placeId, named),
            rooms.listRooms(installedAppId, placeId),
            rooms.listFloors(installedAppId, placeId),
            labels.listLabels(installedAppId, placeId),
            places.getPlace(installedAppId, placeId),
            cameras.listCameras(installedAppId, placeId),
            cameraSets.listCameraSets(installedAppId, placeId)
        ]);
    const privacyTargets = firstAndNamed(
        privacyGroups(cameraList, {
            places: new Map(place ? [[place.id, place.name]] : []),
            rooms: new Map(roomList.map((room) => [room.id, room.name])),
            sets: setList
        }),
        (group) => group.target,
        named
    ).map((group) => ({ target: group.target, label: group.label }));
    return {
        placeId,
        has,
        siblings: list,
        rooms: roomList,
        floors: floorList,
        labels: labelList,
        location: place?.location ?? null,
        privacyTargets
    };
}

/** What a Places node in the central editor picks from: the place its config
 *  names, or the one being looked at for a node that names none yet. */
export async function nodeContextAction(
    placeId: string | null,
    /** What the node names, so it is drawn however long the lists are. */
    named?: unknown
): Promise<{ context?: EditorContext; error?: string }> {
    const { user, install } = await requireHome("home.read");
    const given = z.string().uuid().nullable().catch(null).parse(placeId);
    const over = await overLimit(user.id, "view", { place: given ?? (await openPlaceId(install.id)) });
    if (over) return { error: over };
    const result = await guard(async () =>
        editorContext(
            install.id,
            given ?? (await currentPlace(install.id)).current.id,
            z.array(z.string().max(80)).max(10).catch([]).parse(named)
        )
    );
    if (result.error || !result.value) return { error: result.error };
    const canSetLocation = await sessionCanAny(user, "home.manage");
    return { context: { ...result.value, canSetLocation } };
}

/** One automation with what its editor needs: its log, the devices its pickers
 *  offer and the automations a step can start. A null id is a new one, at the
 *  place being looked at. */
export async function getAutomationAction(
    id: string | null,
    /** For a new one: the place it is made at, when not the one being looked at. */
    atPlace?: string | null
): Promise<{
    automation?: auto.AutomationView;
    runs?: auto.RunView[];
    context?: EditorContext;
    error?: string;
}> {
    const { user, install } = await requireHome("home.read");
    const result = await guard(async () => {
        if (!id) {
            const { current, places: every } = await currentPlace(install.id);
            const at = every.find((place) => place.id === atPlace) ?? current;
            return {
                automation: undefined,
                runs: [],
                context: await editorContext(install.id, at.id)
            };
        }
        await requireAt(user.id, "view", { automation: String(id) });
        const automation = await automations.getAutomation(install.id, String(id));
        const [runs, context] = await Promise.all([
            automations.listRuns(install.id, automation.id),
            editorContext(install.id, automation.placeId)
        ]);
        return { automation, runs, context };
    });
    if (result.error) return { error: result.error };
    return {
        automation: result.value?.automation,
        runs: result.value?.runs,
        context: result.value?.context
    };
}

/**
 * Save an automation, new (`id` null) or changed.
 *
 * Normalized and checked with the editor's own schema, then against the devices
 * the place actually has - a device removed while the editor was open is caught
 * here and said under its field.
 */
export async function saveAutomationAction(
    id: string | null,
    input: unknown
): Promise<{ automation?: auto.AutomationView; issues?: AutomationFieldIssue[]; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const t = await placesT();
    const parsed = auto.automationInputSchema.safeParse(auto.normalizeAutomationInput(input));
    if (!parsed.success) {
        return {
            issues: parsed.error.issues.map((issue) => ({
                path: issue.path,
                message: issueText(issue.message, t)
            })),
            error: t("automations.errors.fix")
        };
    }
    if (auto.actsOnDevices(parsed.data.definition) && !(await sessionCan(user, "home.control"))) {
        return { error: t("automations.errors.noControl") };
    }
    const over = await overLimit(user.id, "edit", { automation: id ? String(id) : null, place: parsed.data.placeId });
    if (over) return { error: over };
    if (auto.actsOnDevices(parsed.data.definition)) {
        const blocked = await overLimit(user.id, "control", { place: parsed.data.placeId });
        if (blocked) return { error: blocked };
    }
    const self = id ? String(id) : null;
    const checked = await guard(() => automations.checkAutomation(install.id, parsed.data, self));
    if (checked.error) return { error: checked.error };
    if (checked.value && checked.value.length > 0) {
        return {
            issues: checked.value.map((issue) => ({
                path: issue.path,
                message: issueText(issue.message, t)
            })),
            error: t("automations.errors.fix")
        };
    }
    const result = await guard(() =>
        automations.saveAutomation(install.id, user.id, self, parsed.data)
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: self ? "places.automation.update" : "places.automation.create",
        targetType: "placeAutomation",
        targetId: result.value?.id ?? "",
        metadata: { name: parsed.data.name }
    });
    // Saved here, then moved at once: what was just made runs on the central
    // engine, and its screen is there. One that cannot move stays here.
    const saved = result.value;
    if (!saved) return { automation: saved };
    const movedTo = await moveAutomationNow(saved.id).catch(() => null);
    return { automation: movedTo ? { ...saved, movedTo } : saved };
}

const startInput = z.object({
    name: z.string().trim().min(1).max(auto.LIMITS.name),
    placeId: z.string().min(1).max(64),
    definition: z.unknown()
});

/**
 * A new automation, made in the central editor from the start: a template or a
 * blank one laid out as a draft there, so every trigger, condition and step -
 * a web request, a webhook, another automation - is offered before the first
 * save. Nothing runs until it is published there.
 */
export async function startAutomationAction(
    input: unknown
): Promise<{ id?: string; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const t = await placesT();
    const parsed = startInput.safeParse(input);
    if (!parsed.success) return { error: t("automations.errors.name") };
    const over = await overLimit(user.id, "edit", { place: parsed.data.placeId });
    if (over) return { error: over };
    const blocked = await overLimit(user.id, "control", { place: parsed.data.placeId });
    if (blocked) return { error: blocked };
    const result = await guard(async () => {
        // An automation starts only in a place on the open workspace's shelf.
        const place = await places.getPlace(install.id, parsed.data.placeId, await openPlaceShelf(user));
        if (!place) return { refused: "automations.errors.placeGone" } as const;
        const graph = draftGraph(place.id, parsed.data.definition);
        if (!graph) return { refused: "automations.errors.template" } as const;
        const id = await host.automations
            .startAppAutomation({
                name: parsed.data.name,
                ownerId: user.id,
                origin: "home",
                originRef: place.id,
                graph
            })
            .catch((caught: unknown) => {
                if (atShelfLimit(caught)) return null;
                throw caught;
            });
        if (!id) return { refused: "automations.errors.limit" } as const;
        await recordAudit({
            actorId: user.id,
            action: "places.automation.create",
            targetType: "automation",
            targetId: id,
            metadata: { name: parsed.data.name }
        });
        return { id };
    });
    if (result.error) return { error: result.error };
    if (!result.value) return { error: t("refusals.failed") };
    if (result.value.refused) return { error: t(result.value.refused) };
    return { id: result.value.id };
}

function atShelfLimit(caught: unknown): boolean {
    return (
        caught instanceof Error &&
        caught.name === "AutomationAccessError" &&
        (caught as { code?: unknown }).code === "limit"
    );
}

export async function setAutomationEnabledAction(
    id: string,
    enabled: boolean
): Promise<{ automation?: auto.AutomationView; error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { automation: String(id) });
    if (over) return { error: over };
    const result = await guard(() =>
        automations.setAutomationEnabled(install.id, String(id), enabled === true)
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: enabled === true ? "places.automation.enable" : "places.automation.disable",
        targetType: "placeAutomation",
        targetId: String(id)
    });
    return { automation: result.value };
}

export async function deleteAutomationAction(id: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { automation: String(id) });
    if (over) return { error: over };
    const result = await guard(() => automations.deleteAutomation(install.id, String(id)));
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.automation.delete",
        targetType: "placeAutomation",
        targetId: String(id)
    });
    return {};
}

/** Run it now. The run is queued and started; the screen reads the log again
 *  rather than waiting on the steps. */
export async function runAutomationAction(id: string): Promise<{ error?: string }> {
    const { user, install } = await requireHome("home.manage");
    const over = await overLimit(user.id, "edit", { automation: String(id) });
    if (over) return { error: over };
    const blocked = await overLimit(user.id, "control", { automation: String(id) });
    if (blocked) return { error: blocked };
    const result = await guard(() =>
        automations.runAutomationNow(install.id, String(id), user.name, randomUUID())
    );
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: user.id,
        action: "places.automation.run",
        targetType: "placeAutomation",
        targetId: String(id)
    });
    return {};
}

/**
 * "Turn off after this many minutes on", from a device's own panel, in one press.
 *
 * The automation is written and switched on as it would be from the editor, by
 * the same checks, so opening it afterwards shows exactly what was made.
 */
export async function addAutoOffAction(
    deviceId: string,
    minutes: number,
    timeZone: string
): Promise<{ automation?: auto.AutomationView; issues?: AutomationFieldIssue[]; error?: string }> {
    const { install } = await requireHome("home.manage");
    const t = await placesT();
    const found = await guard(async () => {
        const device = await devices.getDevice(install.id, String(deviceId));
        const { current } = await currentPlace(install.id);
        return { device, placeId: device.placeId ?? current.id };
    });
    if (found.error || !found.value) return { error: found.error ?? t("refusals.failed") };
    const { device, placeId } = found.value;
    const definition = auto.autoOffDefinition(device, Number(minutes), String(timeZone));
    if (!definition) return { error: t("automations.errors.noAutoOff") };
    return saveAutomationAction(null, {
        name: autoOffName(device, Number(minutes), t),
        enabled: true,
        placeId,
        definition
    });
}

const temperatureOffInput = z
    .object({
        deviceId: z.string().trim().min(1).max(100),
        sourceId: z.string().trim().min(1).max(100),
        direction: z.enum(["above", "below"]),
        value: z.number().finite().min(-100).max(200),
        timeZone: z.string().trim().min(1).max(100)
    })
    .strict();

/** "Turn it off when the temperature goes past this": an ordinary automation,
 *  watching a temperature this place has - the device's own or another's. */
export async function addTemperatureOffAction(
    input: unknown
): Promise<{ automation?: auto.AutomationView; issues?: AutomationFieldIssue[]; error?: string }> {
    const { install } = await requireHome("home.manage");
    const t = await placesT();
    const parsed = temperatureOffInput.safeParse(input);
    if (!parsed.success) return { error: t("automations.errors.noTemperatureOff") };
    const { deviceId, sourceId, direction, value, timeZone } = parsed.data;
    const found = await guard(async () => {
        const device = await devices.getDevice(install.id, deviceId);
        const source = sourceId === deviceId ? device : await devices.getDevice(install.id, sourceId);
        const { current } = await currentPlace(install.id);
        return { device, source, placeId: device.placeId ?? current.id };
    });
    if (found.error || !found.value) return { error: found.error ?? t("refusals.failed") };
    const { device, source, placeId } = found.value;
    // Only a temperature this device's place has on offer, read the same way the
    // panel offered it.
    const offered = auto.temperatureSources(source, []).find((one) => one.deviceId === source.id);
    const definition = offered
        ? auto.temperatureOffDefinition(device, offered, direction, value, timeZone)
        : null;
    if (!definition) return { error: t("automations.errors.noTemperatureOff") };
    return saveAutomationAction(null, {
        name: temperatureOffName(device, source, direction, value, t),
        enabled: true,
        placeId,
        definition
    });
}

const uuid = z.string().uuid();
const query = z.string().trim().max(120).catch("");

const deviceSearchSchema = z
    .object({
        placeId: uuid,
        query,
        cursor: uuid.nullable(),
        filter: z.enum(DEVICE_FILTERS),
        kind: z.string().max(40).optional(),
        kindsIn: z.array(z.string().max(40)).max(40).optional(),
        roomId: z.union([uuid, z.literal("")]).optional(),
        exclude: z.array(uuid).max(DEVICE_LOOKUP_MAX).optional()
    })
    .refine((ask) => ask.filter !== "sameKind" || Boolean(ask.kind), { path: ["kind"] });

/** The install, once the place asked about is one of its own. */
async function readPlace(placeId: unknown): Promise<{ installId: string; placeId: string }> {
    const { user, install } = await requireHome("home.read");
    const id = uuid.safeParse(placeId);
    if (!id.success || !(await places.getPlace(install.id, id.data))) {
        throw new HomeError((await placesT())("automations.errors.placeGone"));
    }
    await requireAt(user.id, "view", { place: id.data });
    return { installId: install.id, placeId: id.data };
}

/** One page of a device picker, narrowed by name or zone in the database. */
export async function searchAutomationDevicesAction(
    input: unknown
): Promise<{ items?: DeviceView[]; next?: string | null; error?: string }> {
    const result = await guard(async () => {
        const ask = deviceSearchSchema.parse(input);
        const at = await readPlace(ask.placeId);
        return devices.searchDevices(at.installId, ask);
    });
    if (result.error) return { error: result.error };
    return { items: result.value?.items, next: result.value?.next };
}

/** The devices a screen already names, so it can draw them. One that is not at
 *  the place any more is left out. */
export async function devicesByIdsAction(
    placeId: string,
    ids: unknown
): Promise<{ devices?: DeviceView[]; error?: string }> {
    const result = await guard(async () => {
        const at = await readPlace(placeId);
        const wanted = z.array(z.string()).max(DEVICE_LOOKUP_MAX).parse(ids);
        const found = await devices.getDevices(
            at.installId,
            wanted.filter((id) => uuid.safeParse(id).success)
        );
        return found.filter((device) => !device.placeId || device.placeId === at.placeId);
    });
    if (result.error) return { error: result.error };
    return { devices: result.value };
}

/** What the add dialog's "By target" is laid out from: where the devices are,
 *  and one device for each purpose some device here can answer. */
export async function automationTargetsAction(
    placeId: string,
    role: unknown
): Promise<{
    groups?: { roomId: string; kind: string }[];
    samples?: DeviceView[];
    error?: string;
}> {
    const result = await guard(async () => {
        const at = await readPlace(placeId);
        const tests =
            z.enum(["trigger", "condition"]).parse(role) === "trigger"
                ? purposes.TRIGGER_PURPOSES.map(
                      (id) => (device: DeviceView) => purposes.triggerFits(id, device)
                  )
                : purposes.CONDITION_PURPOSES.map(
                      (id) => (device: DeviceView) => purposes.conditionFits(id, device)
                  );
        const [groups, samples] = await Promise.all([
            devices.deviceGroups(at.installId, at.placeId, "watchable"),
            devices.firstDevicesFor(at.installId, at.placeId, "watchable", tests)
        ]);
        return { groups, samples };
    });
    if (result.error) return { error: result.error };
    return { groups: result.value?.groups, samples: result.value?.samples };
}

const areaRef = z.object({ kind: z.string().max(20), id: z.string().max(80) });
const areaBlockSchema = z.object({
    kind: z.string().max(20),
    deviceId: z.string().max(80).catch(""),
    targets: z.array(areaRef).max(auto.LIMITS.targets).optional(),
    only: z.array(z.string().max(40)).max(40).optional(),
    exclude: z.array(areaRef).max(auto.LIMITS.targets).optional(),
    attribute: z.string().max(200).optional(),
    measure: z.string().max(40).optional(),
    do: z.string().max(40).optional()
});

/** How many devices a block's areas come to now, read as a run reads them. */
export async function countAutomationTargetsAction(
    placeId: string,
    block: unknown
): Promise<{ count?: number; excluded?: number; error?: string }> {
    const result = await guard(async () => {
        const at = await readPlace(placeId);
        const split = auto.targetBreakdown(
            areaBlockSchema.parse(block),
            await targetScope(at.installId, at.placeId)
        );
        return { count: split.ids.length, excluded: split.excluded.length };
    });
    if (result.error) return { error: result.error };
    return { count: result.value?.count, excluded: result.value?.excluded };
}

const optionSearchSchema = z.object({
    placeId: uuid,
    list: z.enum(["room", "label", "camera", "automation", "privacy"]),
    query,
    cursor: z.string().max(200).nullable()
});

export interface AutomationOption {
    readonly value: string;
    readonly label: string;
    /** A room's floor, where it has one. */
    readonly floor?: string;
}

/** One page of the rooms, cameras, other automations or privacy targets a
 *  picker offers. */
export async function searchAutomationOptionsAction(
    input: unknown
): Promise<{ items?: AutomationOption[]; next?: string | null; error?: string }> {
    const result = await guard(async () => {
        const ask = optionSearchSchema.parse(input);
        const at = await readPlace(ask.placeId);
        return searchOptions(at.installId, ask);
    });
    if (result.error) return { error: result.error };
    return { items: result.value?.items, next: result.value?.next };
}
