/**
 * Sends every provider call of the process that loads this to the scripted
 * providers (providers-stub.mjs), keeping the host it was meant for in the
 * path: `https://api.groq.com/openai/v1/...` becomes
 * `<stub>/_to/api.groq.com/openai/v1/...`.
 *
 * E2E_PROVIDER_STUB_MAP sends named hosts to stubs of their own, as
 * `host=origin` pairs separated by commas (the night test: GitHub and the
 * model hosts).
 *
 * Both fetches are moved: the platform's, and the one the product makes its
 * checked calls with (`lib/safe-fetch.ts`, the `undici` package). The check of
 * the address itself still runs, on the address the product asked for.
 *
 * Test only, and reachable only by whoever starts the process: it is loaded
 * with `node --import`, from the test folder, which no build ships. Nothing in
 * the product reads an address override, so no setting, header or variable of a
 * running Polaris can send a stored key elsewhere.
 */

import { createRequire } from "node:module";

const STUB = process.env.E2E_PROVIDER_STUB ?? "";
/** Comma-separated hosts to move; empty moves every one. */
const ONLY = (process.env.E2E_PROVIDER_STUB_HOSTS ?? "").split(",").filter(Boolean);
const MAP = new Map(
    (process.env.E2E_PROVIDER_STUB_MAP ?? "")
        .split(",")
        .filter(Boolean)
        .map((pair) => pair.split("="))
);
const LOCAL = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|172\.1[67]\.)/;

if (STUB || MAP.size > 0) {
    const fallback = STUB ? new URL(STUB) : null;
    const moving = (real, movedInit) => (input, init) => {
        const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const url = new URL(address, fallback ?? "http://127.0.0.1");
        const mapped = MAP.get(url.hostname);
        const stub = mapped ? new URL(mapped) : fallback;
        const kept = !stub || (!mapped && ONLY.length > 0 && !ONLY.includes(url.hostname));
        if (kept || url.host === stub.host || LOCAL.test(url.hostname) || !url.protocol.startsWith("http")) {
            return real(input, init);
        }
        const moved = `${stub.origin}/_to/${url.host}${url.pathname}${url.search}`;
        return real(typeof input === "string" || input instanceof URL ? moved : new Request(moved, input), movedInit(init));
    };
    globalThis.fetch = moving(globalThis.fetch, (init) => init);
    // Its dispatcher only connects to public addresses, and the stub is not one.
    const undici = createRequire(import.meta.url)("undici");
    undici.fetch = moving(undici.fetch, (init) => ({ ...init, dispatcher: undefined }));
}
