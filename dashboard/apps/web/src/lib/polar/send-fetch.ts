/**
 * How a message leaves the browser: a short one goes on being sent when the tab
 * closes right after Send, so it is answered with nobody there.
 *
 * Only a short one: a browser allows such requests 64 KiB at once between all of
 * them, each for as long as its answer lasts, and refuses what goes over.
 */

const KEPT_BYTES = 6_000;
const MOST_AT_ONCE = 8;
let going = 0;

export const sendFetch: typeof fetch = async (input, init) => {
    const { body } = init ?? {};
    const kept =
        typeof body === "string" &&
        going < MOST_AT_ONCE &&
        // Safari has not been tried reading an answer as it comes this way.
        !navigator.vendor.startsWith("Apple") &&
        new Blob([body]).size <= KEPT_BYTES;
    if (!kept) return fetch(input, init);
    going++;
    // By the clock, since the end of an answer is not seen from here. Past the
    // count a message is sent as any other, so this only bounds a burst.
    setTimeout(() => going--, 5 * 60_000);
    return fetch(input, { ...init, keepalive: true });
};
