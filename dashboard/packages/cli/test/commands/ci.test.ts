/** A CI job with no key: it shows its own identity, and deploys with what it is given. */

import { expect, it } from "vitest";
import { run } from "../../src/cli.js";
import type { Fetch } from "../../src/api.js";
import { testContext } from "../helpers/context.js";
import { clean, ID, SERVICE } from "../helpers/deploy-server.js";

const PROJECT = "0190a1b2-0000-7000-8000-000000000001";
const base = { POLARIS_URL: "https://polaris.example.com", POLARIS_PROJECT: PROJECT };

interface Seen {
    url: string;
    bearer: string | null;
    body: unknown;
}

function polaris(): { fetch: Fetch; seen: Seen[] } {
    const seen: Seen[] = [];
    const fetch: Fetch = async (input, init) => {
        const url = String(input);
        const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : null;
        seen.push({ url, bearer: new Headers(init?.headers).get("authorization"), body });
        if (url.startsWith("https://actions.example/"))
            return Response.json({ value: "signed.by.github" });
        if (url.endsWith("/ci-token"))
            return Response.json({ token: "plk_ci.secret" }, { status: 201 });
        return Response.json({ service: SERVICE });
    };
    return { fetch, seen };
}

it("asks GitHub for an identity addressed to this project, and uses the key it gets", async () => {
    const { fetch, seen } = polaris();
    const env = {
        ...base,
        ACTIONS_ID_TOKEN_REQUEST_URL: "https://actions.example/token?api-version=2",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner"
    };
    const recorded = await testContext({ fetch, env });
    await run(["service", "show", ID, "--json"], recorded.context, clean);
    const asked = new URL(seen[0]!.url);
    expect(asked.searchParams.get("audience")).toBe(`polaris-deploy:${PROJECT}`);
    expect(asked.searchParams.get("api-version")).toBe("2");
    expect(seen[0]!.bearer).toBe("Bearer runner");
    expect(seen[1]).toMatchObject({ bearer: null, body: { token: "signed.by.github" } });
    expect(seen[2]!.bearer).toBe("Bearer plk_ci.secret");
    expect(recorded.stdout() + recorded.stderr()).not.toContain("plk_ci");
});

it("takes the identity GitLab left in a variable", async () => {
    const { fetch, seen } = polaris();
    const env = { ...base, POLARIS_ID_TOKEN: "signed.by.gitlab" };
    const recorded = await testContext({ fetch, env });
    await run(["service", "show", ID, "--json"], recorded.context, clean);
    expect(seen[0]).toMatchObject({ body: { token: "signed.by.gitlab" } });
});

it("says what the job is missing when it has no identity", async () => {
    const recorded = await testContext({ fetch: polaris().fetch, env: base });
    await expect(run(["service", "show", ID], recorded.context, clean)).rejects.toThrow(
        /id-token: write/
    );
});
