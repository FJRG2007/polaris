/**
 * The pictures a group of steps read, for their small previews. Pure.
 */

import type { ActionStep } from "./action-display";

/** What a browser draws from the raw route. SVG is not one: it carries script. */
const PICTURE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;

export const READ_IMAGES_MOST = 6;

export function readImagePaths(steps: readonly ActionStep[]): string[] {
    const found = new Set<string>();
    for (const step of steps) {
        if (step.verb !== "read" || step.state !== "done") continue;
        if (step.path && PICTURE.test(step.path)) found.add(step.path);
    }
    return [...found].slice(0, READ_IMAGES_MOST);
}
