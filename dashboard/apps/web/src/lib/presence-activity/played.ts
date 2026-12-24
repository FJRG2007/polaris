/**
 * Time played, worded for a reader's language: "12.5 hr" past an hour, whole
 * minutes under it. The hours are rounded to one decimal under ten and whole
 * from then on, so a long-played game reads "1,204 hr", not "1,204.3 hr".
 */
export function formatPlayed(seconds: number, locale: string): string {
    const hours = seconds / 3600;
    if (hours < 1) {
        return new Intl.NumberFormat(locale, {
            style: "unit",
            unit: "minute",
            unitDisplay: "short",
            maximumFractionDigits: 0
        }).format(Math.max(1, Math.round(seconds / 60)));
    }
    return new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "hour",
        unitDisplay: "short",
        maximumFractionDigits: hours < 10 ? 1 : 0
    }).format(hours);
}

/** Seconds played per game name (lowercased), summing the rows one game was stored as. */
export function totalSecondsByGame(
    rows: readonly { name: string; seconds: number }[]
): Map<string, number> {
    const total = new Map<string, number>();
    for (const row of rows) {
        const game = row.name.trim().toLowerCase();
        total.set(game, (total.get(game) ?? 0) + Math.max(0, row.seconds));
    }
    return total;
}

/** Playtime worth showing: whole seconds, or null when it is under a minute -
 *  a game opened and closed again has not been "played" for 0 hours. */
export function playedSecondsOf(seconds: number): number | null {
    return Number.isFinite(seconds) && seconds >= 60 ? Math.floor(seconds) : null;
}
