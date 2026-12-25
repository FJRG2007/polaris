/**
 * One device's live reading. Every screen asks under the same key, so a page that
 * draws it twice reads the device once, and shows the last answer while it does.
 */

import { openLockScreen } from "@/lib/router/locked-answer";
import type { EquipmentReading } from "@/lib/router/equipment/service";

export type ReadingAnswer =
    | { error: string }
    | { error?: undefined; reading: EquipmentReading; message: string | null };

export const readingKey = (id: string) => `router:equipment:reading:${id}`;

export async function fetchReading(id: string): Promise<ReadingAnswer> {
    const response = await fetch(`/api/router/equipment/${encodeURIComponent(id)}`, {
        cache: "no-store"
    });
    const answer = (await response.json()) as ReadingAnswer;
    openLockScreen(response.status, answer);
    return answer;
}
