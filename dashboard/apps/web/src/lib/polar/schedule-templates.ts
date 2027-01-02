/** Ready-made scheduled tasks: when each runs; its name and words are in the messages. */
export const SCHEDULE_TEMPLATES = [
    { id: "audit", schedule: "0 9 * * 1" },
    { id: "release", schedule: "0 9 * * 5" },
    { id: "daily", schedule: "0 9 * * 1-5" },
    { id: "queue", schedule: "0 */4 * * 1-5" }
] as const;
