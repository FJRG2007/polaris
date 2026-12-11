/**
 * The steps the price and context filters offer. A person picks a band, not a
 * number to type; the server still takes any number.
 */

/** Highest input price per million tokens, in dollars. */
export const PRICE_STEPS = [0, 0.5, 1, 5, 15] as const;

/** Smallest context window, in tokens. */
export const CONTEXT_STEPS = [8_000, 32_000, 128_000, 1_000_000] as const;

/** "32K", "1M": the short form of a token count. */
export function shortTokens(count: number): string {
    if (count >= 1_000_000) return `${count / 1_000_000}M`;
    return `${Math.round(count / 1000)}K`;
}

export function shortPrice(dollars: number): string {
    return dollars === 0 ? "$0" : `$${dollars}`;
}
