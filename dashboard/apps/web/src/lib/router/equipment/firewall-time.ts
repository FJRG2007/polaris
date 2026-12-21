/**
 * RouterOS's firewall `time` value, read in either of the forms it prints. Pure.
 *
 * Written as `22:00:00-23:59:59,mon,tue`, the router may print the same rule back
 * as clock times or as durations from midnight (`22h-23h59m59s,mon,tue`,
 * `0s-8h,sat`), and leaves the days out when all seven are named. One reading for
 * both, so a rule that is already in place is never mistaken for a different one
 * (which would rewrite it on every apply) and a schedule is read back as it was set.
 */

export const WEEK_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type WeekDay = (typeof WEEK_DAYS)[number];

export interface FirewallTime {
    /** Seconds from midnight. */
    readonly from: number;
    readonly to: number;
    /** In week order; every day when the value names none. */
    readonly days: readonly WeekDay[];
}

const UNIT_SECONDS: Readonly<Record<string, number>> = {
    w: 604_800,
    d: 86_400,
    h: 3_600,
    m: 60,
    s: 1
};

/** A RouterOS duration (`1d2h3m4s`) in seconds, or null when it is not one. */
export function durationSeconds(value: string | undefined): number | null {
    if (!value || !/^(\d+[wdhms])+$/.test(value)) return null;
    let total = 0;
    for (const [, amount, unit] of value.matchAll(/(\d+)([wdhms])/g))
        total += Number(amount) * UNIT_SECONDS[unit!]!;
    return total;
}

/** `22:00`, `22:00:00`, `23h59m59s` or `0s`, in seconds; null for anything else. */
function secondsOf(text: string): number | null {
    const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
    if (clock) return Number(clock[1]) * 3_600 + Number(clock[2]) * 60 + Number(clock[3] ?? 0);
    return durationSeconds(text);
}

export function parseFirewallTime(value: string | undefined): FirewallTime | null {
    const found = /^([^-,]+)-([^,]+)(?:,(.*))?$/.exec(
        (value ?? "").replace(/\s/g, "").toLowerCase()
    );
    if (!found) return null;
    const from = secondsOf(found[1]!);
    const to = secondsOf(found[2]!);
    if (from === null || to === null) return null;
    const named = (found[3] ?? "").split(",");
    const days = WEEK_DAYS.filter((day) => named.includes(day));
    return { from, to, days: days.length > 0 ? days : WEEK_DAYS };
}

/** Seconds from midnight as `HH:MM:SS`. */
export function clockText(seconds: number): string {
    const two = (value: number) => String(value).padStart(2, "0");
    return `${two(Math.floor(seconds / 3_600))}:${two(Math.floor((seconds % 3_600) / 60))}:${two(seconds % 60)}`;
}

/** A value in one form, whichever the router printed; anything unreadable is compared as typed. */
export function normalizeTime(value: string | undefined): string {
    const parsed = parseFirewallTime(value);
    if (!parsed) return (value ?? "").replace(/\s/g, "").toLowerCase();
    const range = `${clockText(parsed.from)}-${clockText(parsed.to)}`;
    return parsed.days.length === 7 ? range : `${range},${parsed.days.join(",")}`;
}

/** RouterOS's `time` value: `22:00:00-23:59:59,mon,tue`; all seven days are written as none. */
export function timeOf(from: string, to: string, days: readonly WeekDay[]): string {
    const full = (clockTime: string) => (clockTime.length === 5 ? `${clockTime}:00` : clockTime);
    const range = `${full(from)}-${full(to)}`;
    return days.length === 7
        ? range
        : `${range},${WEEK_DAYS.filter((day) => days.includes(day)).join(",")}`;
}

/** Weekly hours as the screens and the stored plans write them: days, then `HH:MM` clock times. */
export interface WeeklyHours {
    readonly days: readonly WeekDay[];
    readonly from: string;
    readonly to: string;
}

/** The weekly hours' complement: the times of the week that fall outside them. */
export function closedWindows(hours: WeeklyHours): { part: string; time: string }[] {
    const windows = [
        { part: "h0", time: timeOf("00:00", hours.from, hours.days) },
        { part: "h1", time: timeOf(hours.to, "23:59:59", hours.days) }
    ];
    const others = WEEK_DAYS.filter((day) => !hours.days.includes(day));
    if (others.length > 0) windows.push({ part: "h2", time: timeOf("00:00", "23:59:59", others) });
    return windows;
}
