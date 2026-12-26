/**
 * The house on a TV: the Places devices and routines of the account it belongs
 * to, and working them with the remote.
 *
 * Everything goes through the Places tools (`places_devices`,
 * `places_device_control`, `places_routines`, `places_routine_run`), as the
 * door widget does, so a TV reaches exactly what its owner does: the same
 * sharing checks, lent grants, budgets and audit line. Nothing here reads or
 * writes a device itself.
 *
 * A TV is a shared screen anybody in the room can press, so it never unlocks or
 * opens a door, whatever its owner may do elsewhere. Locking is offered.
 *
 * Server-only.
 */

import { z } from "zod";
import type { TvCaller } from "@/lib/tv/auth";
import { actingUser } from "@/lib/mcp/acting-user";
import type { McpCaller } from "@/lib/mcp/protocol";
import { callSessionTool, sessionCaller } from "@/lib/mcp/session-call";

const HOUSE_SCOPES = ["places.read", "places.control", "places.routines"] as const;

/** What a remote on a shared screen may tell a device. No `unlock`, no `open`. */
export const TV_HOUSE_ACTIONS = [
    "turn-on",
    "turn-off",
    "lock",
    "stop",
    "set-brightness",
    "set-temperature",
    "set-mode",
    "set-fan"
] as const;

type TvHouseAction = (typeof TV_HOUSE_ACTIONS)[number];

const deviceId = z.string().uuid();
const word = z.string().trim().min(1).max(40);

export const tvHouseCommandSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("turn-on"), deviceId }).strict(),
    z.object({ action: z.literal("turn-off"), deviceId }).strict(),
    z.object({ action: z.literal("lock"), deviceId }).strict(),
    z.object({ action: z.literal("stop"), deviceId }).strict(),
    z
        .object({
            action: z.literal("set-brightness"),
            deviceId,
            level: z.number().int().min(1).max(100)
        })
        .strict(),
    z
        .object({
            action: z.literal("set-temperature"),
            deviceId,
            target: z.number().finite().min(-50).max(150)
        })
        .strict(),
    z.object({ action: z.literal("set-mode"), deviceId, mode: word }).strict(),
    z.object({ action: z.literal("set-fan"), deviceId, fan: word }).strict(),
    z.object({ action: z.literal("run-routine"), routineId: z.string().uuid() }).strict()
]);

export type TvHouseCommand = z.infer<typeof tvHouseCommandSchema>;

// Each part a newer Places may word differently is dropped on its own, never
// taking the device with it.
const deviceRowSchema = z.object({
    id: z.string(),
    name: z.string(),
    kind: z.string(),
    place: z.string().nullish(),
    zone: z.string().nullish(),
    state: z.string().nullish(),
    online: z.boolean(),
    operable: z.boolean(),
    actions: z.array(z.string()),
    reading: z.object({ value: z.string(), unit: z.string() }).nullish().catch(null),
    light: z
        .object({ brightness: z.object({ level: z.number().nullable() }).nullable() })
        .nullish()
        .catch(null),
    climate: z
        .object({
            mode: z.string().nullable(),
            modes: z.array(z.string()),
            fan: z.string().nullable(),
            fans: z.array(z.string()),
            target: z.number().nullable(),
            current: z.number().nullish(),
            min: z.number(),
            max: z.number(),
            step: z.number(),
            unit: z.string()
        })
        .nullish()
        .catch(null)
});

const devicesSchema = z.object({
    devices: z.array(deviceRowSchema),
    matched: z.number().optional()
});

const routinesSchema = z.object({
    routines: z.array(
        z.object({ id: z.string(), name: z.string(), place: z.string(), enabled: z.boolean() })
    )
});

export interface TvHouseDevice {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly place: string | null;
    readonly room: string | null;
    readonly state: string | null;
    readonly online: boolean;
    /** Only what this TV may send and the device takes right now. */
    readonly actions: readonly TvHouseAction[];
    /** A dimmable light's last level, in percent; null when it does not dim. */
    readonly brightness: { readonly level: number | null } | null;
    readonly climate: NonNullable<z.infer<typeof deviceRowSchema>["climate"]> | null;
    readonly reading: string | null;
}

export interface TvHouse {
    readonly devices: readonly TvHouseDevice[];
    readonly routines: readonly { id: string; name: string; place: string }[];
    /** Devices past the most one answer carries. */
    readonly more: number;
}

function houseDevice(row: z.infer<typeof deviceRowSchema>): TvHouseDevice {
    return {
        id: row.id,
        name: row.name,
        kind: row.kind,
        place: row.place || null,
        room: row.zone || null,
        state: row.state ?? null,
        online: row.online,
        actions: row.operable
            ? TV_HOUSE_ACTIONS.filter((action) => row.actions.includes(action))
            : [],
        brightness: row.light?.brightness ?? null,
        climate: row.climate ?? null,
        reading: row.reading ? `${row.reading.value}${row.reading.unit}` : null
    };
}

/** The TV's owner as a tool caller, under the TV's own key so budgets and the
 *  audit line name it. Null for an account that may no longer act. */
async function houseCaller(tv: TvCaller): Promise<McpCaller | null> {
    const user = await actingUser(tv.userId);
    if (!user) return null;
    return { ...(await sessionCaller(user, HOUSE_SCOPES)), keyId: tv.keyId };
}

/**
 * The house as this TV's owner may see it, or null when there is none to show:
 * no Places, no access to it, or nothing shared with them. `stored` answers from
 * the state already held, without reading the device accounts again. Throws when
 * Places could not be read, which is not the same as an empty house.
 */
export async function tvHouse(tv: TvCaller, stored = false): Promise<TvHouse | null> {
    const caller = await houseCaller(tv);
    if (!caller) return null;
    const [devices, routines] = await Promise.all([
        callSessionTool(caller, "places_devices", { stored }, "tv"),
        // Refused for anybody who does not manage the house: they get none.
        callSessionTool(caller, "places_routines", {}, "tv")
    ]);
    // A refusal with a sentence is Places saying "not yours"; `missing` is no
    // Places at all. A failure with neither must not read as an empty house.
    if (!devices.ok && devices.reason !== "missing" && !devices.message) {
        throw new Error("places_devices could not be read");
    }
    const read = devices.ok ? devicesSchema.parse(devices.structured) : null;
    const list = read?.devices ?? [];
    const runs = routines.ok ? routinesSchema.safeParse(routines.structured) : null;
    const house = {
        devices: list.map(houseDevice),
        routines: (runs?.success ? runs.data.routines : [])
            .filter((routine) => routine.enabled)
            .map(({ id, name, place }) => ({ id, name, place })),
        more: Math.max(0, (read?.matched ?? list.length) - list.length)
    };
    return house.devices.length === 0 && house.routines.length === 0 ? null : house;
}

export type TvHouseOutcome =
    | { readonly ok: true; readonly device: TvHouseDevice | null }
    | {
          readonly ok: false;
          readonly reason: "missing" | "throttled" | "refused";
          readonly message: string | null;
      };

/** Send one command. The tool answers with what the device was told to be,
 *  without waiting for it to confirm: the remote answers at once. */
export async function tvHouseControl(
    tv: TvCaller,
    command: TvHouseCommand
): Promise<TvHouseOutcome> {
    const caller = await houseCaller(tv);
    if (!caller) return { ok: false, reason: "missing", message: null };
    if (command.action === "run-routine") {
        const input = { routineId: command.routineId };
        const ran = await callSessionTool(caller, "places_routine_run", input, "tv");
        return ran.ok ? { ok: true, device: null } : ran;
    }
    const answer = await callSessionTool(
        caller,
        "places_device_control",
        { ...command, wait: false },
        "tv"
    );
    if (!answer.ok) return answer;
    const row = z.object({ device: deviceRowSchema }).safeParse(answer.structured);
    return { ok: true, device: row.success ? houseDevice(row.data.device) : null };
}
