/**
 * The cosmetics a player of the shooter can wear: outfit and glider ids. Every one of them is owned by everybody.
 * Only the ids travel (to the account, and to the others in a session); how each one looks is the engine's
 * (`engine/shooter/cosmetics/`). Kept free of dependencies: the New York engine bundles it too.
 */

/** The first of each is what somebody wears until they choose. */
export const OUTFIT_IDS = [
    "street",
    "courier",
    "aviator",
    "ranger",
    "racer",
    "stealth",
    "frost"
] as const;
export const GLIDER_IDS = ["umbrella", "parachute", "wing", "balloon", "kite", "rotor"] as const;

export type OutfitId = (typeof OUTFIT_IDS)[number];
export type GliderId = (typeof GLIDER_IDS)[number];
export interface Look {
    outfit: OutfitId;
    glider: GliderId;
}

export const DEFAULT_LOOK: Readonly<Look> = Object.freeze({
    outfit: OUTFIT_IDS[0],
    glider: GLIDER_IDS[0]
});

/** Whatever arrived, as a look that exists: an unknown or missing id is the default one. */
export function readLook(raw: unknown): Look {
    const given = (raw ?? {}) as { outfit?: unknown; glider?: unknown };
    return {
        outfit: OUTFIT_IDS.find((id) => id === given.outfit) ?? DEFAULT_LOOK.outfit,
        glider: GLIDER_IDS.find((id) => id === given.glider) ?? DEFAULT_LOOK.glider
    };
}
