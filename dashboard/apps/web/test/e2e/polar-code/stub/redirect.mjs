/**
 * Sends every provider call of the process that loads this to the scripted
 * providers (providers-stub.mjs), keeping the host it was meant for in the
 * path: `https://api.groq.com/openai/v1/...` becomes
 * `<stub>/_to/api.groq.com/openai/v1/...`.
 *
 * Test only, and reachable only by whoever starts the process: it is loaded
 * with `node --import`, from the test folder, which no build ships. Nothing in
 * the product reads an address override, so no setting, header or variable of a
 * running Polaris can send a stored key elsewhere.
 */

const STUB = process.env.E2E_PROVIDER_STUB ?? "";
/** Comma-separated hosts to move; empty moves every one. */
const ONLY = (process.env.E2E_PROVIDER_STUB_HOSTS ?? "").split(",").filter(Boolean);
const LOCAL = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|172\.1[67]\.)/;

if (STUB) {
    const real = globalThis.fetch;
    const stub = new URL(STUB);
    globalThis.fetch = (input, init) => {
        const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const url = new URL(address, stub);
        const kept = ONLY.length > 0 && !ONLY.includes(url.hostname);
        if (kept || url.host === stub.host || LOCAL.test(url.hostname) || !url.protocol.startsWith("http")) {
            return real(input, init);
        }
        const moved = `${stub.origin}/_to/${url.host}${url.pathname}${url.search}`;
        return real(typeof input === "string" || input instanceof URL ? moved : new Request(moved, input), init);
    };
}
