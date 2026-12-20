/**
 * A length of time as the days, hours and minutes a person types, and back.
 * Pure, so the staff fields and their tests agree on what a length is.
 */

export interface Parts {
    readonly d: number;
    readonly h: number;
    readonly m: number;
}

export function splitMinutes(total: number): Parts {
    const whole = Math.max(0, Math.floor(total));
    return { d: Math.floor(whole / 1440), h: Math.floor((whole % 1440) / 60), m: whole % 60 };
}

export function joinMinutes(parts: Parts): number {
    return parts.d * 1440 + parts.h * 60 + parts.m;
}

/** What was typed in one box, as a whole number: anything else is 0. */
export function digits(value: string): number {
    const text = value.replace(/\D/g, "").slice(0, 9);
    return text === "" ? 0 : Number(text);
}
