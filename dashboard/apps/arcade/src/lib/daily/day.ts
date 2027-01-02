/**
 * The day of the word of the day. It turns over at midnight UTC for everybody,
 * whatever their own clock says, so one word and one board are shared.
 */

export { dayOf } from "../party/puzzle/seeded";

export const dayBefore = (day: string): string =>
    new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Days in a row won, which lapses once a whole day goes by without one. */
export const streakShown = (
    standing: { readonly streak: number; readonly winDay: string | null } | null,
    today: string
): number =>
    standing && (standing.winDay === today || standing.winDay === dayBefore(today))
        ? standing.streak
        : 0;
