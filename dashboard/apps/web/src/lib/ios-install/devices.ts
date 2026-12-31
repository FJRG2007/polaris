/** A member's own iPhone or iPad, as it announces itself during enrollment. */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { DEVICES_PER_MEMBER } from "./shared";
import { cmsContent, parsePlist } from "./apple-files";

export const deviceAnswer = z.object({
    // 40 hex characters before the iPhone XS, 8-16 since.
    UDID: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^([0-9A-F]{40}|[0-9A-F]{8}-[0-9A-F]{16})$/),
    PRODUCT: z.string().trim().regex(/^[A-Za-z]{2,20}\d{1,3},\d{1,3}$/),
    VERSION: z.string().trim().regex(/^[0-9A-Za-z.]{1,20}$/)
});

export type DeviceAnswer = z.infer<typeof deviceAnswer>;

export function readDeviceAnswer(body: Uint8Array): DeviceAnswer {
    return deviceAnswer.parse(parsePlist(cmsContent(body).toString("utf8")));
}

/** Keep the device for this member. False when they already have as many as allowed. */
export async function enrollDevice(userId: string, answer: DeviceAnswer): Promise<boolean> {
    const held = await prisma.appleDevice.findUnique({ where: { udid: answer.UDID } });
    // Somebody holding the device may move it to themselves.
    if (held?.userId !== userId) {
        if ((await prisma.appleDevice.count({ where: { userId } })) >= DEVICES_PER_MEMBER) return false;
    }
    const facts = { userId, product: answer.PRODUCT, osVersion: answer.VERSION };
    await prisma.appleDevice.upsert({
        where: { udid: answer.UDID },
        create: { udid: answer.UDID, ...facts },
        update: facts
    });
    return true;
}
