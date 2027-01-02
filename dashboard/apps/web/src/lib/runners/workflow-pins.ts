/**
 * The workflows a person pinned, as "owner/repo#id", in the settings table under
 * their own key. None until they pin one.
 */

import { z } from "zod";
import { getSetting, setSetting } from "@/lib/setting-store";

const MAX_PINS = 200;
const stored = z.array(z.string()).max(MAX_PINS);
const key = (userId: string) => `runners.pins.${userId}`;

export async function readPins(userId: string): Promise<string[]> {
    try {
        return stored.parse(JSON.parse((await getSetting(key(userId))) ?? "[]"));
    } catch {
        return [];
    }
}

export async function setPin(userId: string, pin: string, pinned: boolean): Promise<void> {
    const rest = (await readPins(userId)).filter((entry) => entry !== pin);
    const next = pinned ? [pin, ...rest].slice(0, MAX_PINS) : rest;
    await setSetting(key(userId), next.length ? JSON.stringify(next) : null);
}
