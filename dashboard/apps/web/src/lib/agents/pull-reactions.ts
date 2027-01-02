/** The eight reactions GitHub takes, under its own names. Pure, client-safe. */

export const REACTIONS = {
    THUMBS_UP: "\u{1F44D}",
    THUMBS_DOWN: "\u{1F44E}",
    LAUGH: "\u{1F604}",
    HOORAY: "\u{1F389}",
    CONFUSED: "\u{1F615}",
    HEART: "\u{2764}\u{FE0F}",
    ROCKET: "\u{1F680}",
    EYES: "\u{1F440}"
} as const;

export type Reaction = keyof typeof REACTIONS;

export const REACTION_NAMES = Object.keys(REACTIONS) as [Reaction, ...Reaction[]];
