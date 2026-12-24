/**
 * The full-screen remote's read and presses, asked through
 * `api/home/devices/<id>/remote` (see there for why a route and not a server
 * action). Both reject when there was no usable answer.
 */

import { z } from "zod";
import type { OperateDevice } from "./use-device-act";
import type { DeviceView } from "../../lib/device-kinds";

/** Longer than typing the longest text a TV takes, one key at a time. */
const TIMEOUT_MS = 60_000;

const deviceSchema = z.custom<DeviceView>(
    (value) => typeof value === "object" && value !== null && "id" in value
);
const readSchema = z.object({ device: deviceSchema });
const answerSchema = z.object({
    device: deviceSchema.optional(),
    error: z.string().optional(),
    nearby: z.enum(["unasked", "far", "vague", "unplaced"]).optional()
});

async function ask(id: string, init: RequestInit = {}): Promise<unknown> {
    const response = await fetch(`/api/home/devices/${encodeURIComponent(id)}/remote`, {
        ...init,
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`The remote's route answered ${response.status}`);
    return response.json();
}

export async function readRemote(id: string): Promise<DeviceView> {
    return readSchema.parse(await ask(id)).device;
}

let last: Promise<unknown> = Promise.resolve();

/** One at a time, in the order pressed: two requests at once could reach the TV
 *  the other way round. */
export const operateRemote: OperateDevice = (id, action, command, where) => {
    const sent = last.then(async () =>
        answerSchema.parse(
            await ask(id, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ action, command, where })
            })
        )
    );
    last = sent.catch(() => undefined);
    return sent;
};
