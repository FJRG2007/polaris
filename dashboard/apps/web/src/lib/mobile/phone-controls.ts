/**
 * What a phone's widgets, shortcuts and tiles can work: devices, scenes and
 * routines from Places.
 *
 * Everything goes through the Places tools an assistant would call, as the
 * signed-in person with only the Places scopes they hold, so a device that was
 * not lent to them is neither listed nor operated. Nothing here reads or writes
 * a device itself.
 *
 * Opening and unlocking are protected: the run route answers them only with a
 * proof signed by the phone after it recognized its owner.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import type { McpCaller } from "@/lib/mcp/protocol";
import { callSessionTool, sessionCaller } from "@/lib/mcp/session-call";

const SCOPES = ["places.read", "places.control", "places.routines"] as const;

/** The most controls one answer carries: a widget picker, not an inventory. */
export const MOST_CONTROLS = 200;

export const CONTROL_KINDS = ["device", "scene", "routine"] as const;
export const CONTROL_ACTIONS = ["turn-on", "turn-off", "lock", "unlock", "open", "run"] as const;

export type ControlKind = (typeof CONTROL_KINDS)[number];
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

/** Which actions each kind of control takes. */
const KIND_ACTIONS: Readonly<Record<ControlKind, readonly ControlAction[]>> = {
    device: ["turn-on", "turn-off", "lock", "unlock", "open"],
    scene: ["turn-on", "turn-off"],
    routine: ["run"]
};

/** Actions that let somebody in. They need the phone to have just seen its owner. */
export function isProtected(action: ControlAction): boolean {
    return action === "unlock" || action === "open";
}

export const controlRequestSchema = z
    .object({
        id: z.string().uuid(),
        kind: z.enum(CONTROL_KINDS),
        action: z.enum(CONTROL_ACTIONS)
    })
    .refine((asked) => KIND_ACTIONS[asked.kind].includes(asked.action), { path: ["action"] });

export type ControlRequest = z.infer<typeof controlRequestSchema>;

/** What a proof for one protected action is bound to: that action on that device. */
export function proofTarget(asked: Pick<ControlRequest, "id" | "action">): string {
    return `${asked.action}:${asked.id}`;
}

export interface PhoneControl {
    readonly id: string;
    readonly kind: ControlKind;
    /** The device's own kind (light, lock...), or the control's kind for the rest. */
    readonly type: string;
    readonly name: string;
    readonly state: string | null;
    readonly online: boolean;
    /** Starred in Places: what a new widget shows. */
    readonly favorite: boolean;
    readonly actions: readonly ControlAction[];
}

export type ControlOutcome =
    | { readonly ok: true; readonly confirmed: boolean }
    | { readonly ok: false; readonly reason: "missing" | "throttled" | "refused"; readonly message: string | null };

const deviceRows = z.object({
    devices: z.array(
        z.object({
            id: z.string(),
            name: z.string(),
            kind: z.string(),
            state: z.string().nullish(),
            online: z.boolean(),
            actions: z.array(z.string())
        })
    )
});
const sceneRows = z.object({
    scenes: z.array(z.object({ id: z.string(), name: z.string(), active: z.boolean().optional() }))
});
const routineRows = z.object({
    routines: z.array(z.object({ id: z.string(), name: z.string(), enabled: z.boolean() }))
});

/** The session holding the Places scopes its person holds. A role preview holds none: it is not that person. */
export async function controlCaller(user: {
    readonly id: string;
    readonly isAdmin: boolean;
    readonly viewingAs?: { readonly mode: string };
}): Promise<McpCaller> {
    const caller = await sessionCaller(user, SCOPES);
    return user.viewingAs?.mode === "role" ? { ...caller, scopes: [] } : caller;
}

export function mayRead(caller: McpCaller): boolean {
    return caller.scopes.includes("places.read");
}

export function mayOperate(caller: McpCaller): boolean {
    return caller.scopes.includes("places.control");
}

/** One list read through its tool; null when it is not this person's to see. */
async function read<T>(caller: McpCaller, name: string, schema: z.ZodType<T>): Promise<T | null> {
    const answer = await callSessionTool(caller, name, {}, "phone");
    if (!answer.ok) return null;
    const parsed = schema.safeParse(answer.structured);
    return parsed.success ? parsed.data : null;
}

/** The ids of the devices this account starred in Places. */
async function starredDevices(userId: string): Promise<ReadonlySet<string>> {
    const rows = await prisma.placeFavorite.findMany({
        where: { userId, target: { startsWith: "device:" } },
        take: MOST_CONTROLS,
        select: { target: true }
    });
    return new Set(rows.map((row) => row.target.slice("device:".length)));
}

/**
 * Everything this person can work from their phone, starred first. Somebody who
 * may only look is offered no action. Null when Places is not theirs.
 */
export async function controlsFor(caller: McpCaller): Promise<PhoneControl[] | null> {
    const [devices, scenes, routines, starred] = await Promise.all([
        read(caller, "places_devices", deviceRows),
        read(caller, "places_scenes", sceneRows),
        read(caller, "places_routines", routineRows),
        starredDevices(caller.userId)
    ]);
    if (!devices) return null;
    const canOperate = mayOperate(caller);
    const offered = (actions: readonly ControlAction[]) => (canOperate ? actions : []);
    const rows: PhoneControl[] = [];
    for (const device of devices.devices) {
        const actions = KIND_ACTIONS.device.filter((action) => device.actions.includes(action));
        if (actions.length === 0) continue;
        rows.push({
            id: device.id,
            kind: "device",
            type: device.kind,
            name: device.name,
            state: device.state ?? null,
            online: device.online,
            favorite: starred.has(device.id),
            actions: offered(actions)
        });
    }
    // Stable, so devices keep the order Places lists them in within each half.
    rows.sort((a, b) => Number(b.favorite) - Number(a.favorite));
    const plain = { online: true, favorite: false } as const;
    for (const scene of scenes?.scenes ?? []) {
        rows.push({
            ...plain,
            id: scene.id,
            kind: "scene",
            type: "scene",
            name: scene.name,
            state: scene.active ? "on" : "off",
            actions: offered(KIND_ACTIONS.scene)
        });
    }
    for (const routine of routines?.routines ?? []) {
        if (!routine.enabled) continue;
        rows.push({
            ...plain,
            id: routine.id,
            kind: "routine",
            type: "routine",
            name: routine.name,
            state: null,
            actions: offered(KIND_ACTIONS.routine)
        });
    }
    return rows.slice(0, MOST_CONTROLS);
}

/** Do one thing. */
export async function runControl(caller: McpCaller, asked: ControlRequest): Promise<ControlOutcome> {
    const call =
        asked.kind === "device"
            ? { tool: "places_device_control", input: { deviceId: asked.id, action: asked.action } }
            : asked.kind === "scene"
              ? { tool: "places_scene_set", input: { scene: asked.id, on: asked.action === "turn-on" } }
              : { tool: "places_routine_run", input: { routineId: asked.id } };
    const answer = await callSessionTool(caller, call.tool, call.input, "phone");
    if (!answer.ok) return answer;
    const confirmed = z.object({ confirmed: z.boolean() }).safeParse(answer.structured);
    // Only a device reports back; a scene or routine has been started.
    return { ok: true, confirmed: asked.kind !== "device" || (confirmed.success && confirmed.data.confirmed) };
}
