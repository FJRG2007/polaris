/**
 * Polar as an API, called the way a program calls it: over HTTP, with a key, on
 * a production build. Every address is held to the old one, and an app's rules
 * (`gateway/app-rules.ts`) are checked by what the model was really sent.
 *
 * The key and the apps are made through the product's own functions, as the
 * Account screen does; the scripted model answers.
 */

import { prisma } from "@polaris/db";
import * as s from "./support/session";
import { createApiKey } from "@polaris/auth";
import { createApiKeySchema } from "@polaris/core";
import * as profiles from "@/lib/polar/gateway/profiles";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** What the edge adds on the API's own hostname. */
const API_HOST = { "x-polaris-api-host": "1" };
const MODEL = "enigma/e2e-model";

let plain = "";
let chosen = "";
let urlToken = "";

async function keyFor(userId: string, name: string, app?: unknown): Promise<string> {
    const key = await createApiKey(
        userId,
        createApiKeySchema.parse({ name, scopes: ["polar.use"] })
    );
    if (app) {
        const input = profiles.profileInputSchema.parse({ name, app });
        const profile = await profiles.createProfile(userId, input);
        if (typeof profile === "string") throw new Error(profile);
        expect(await profiles.setKeyProfile(userId, key.id, profile.id)).toBe(true);
    }
    return key.secret;
}

beforeAll(async () => {
    const { userId } = s.readSeed();
    plain = await keyFor(userId, "gateway e2e");
    chosen = await keyFor(userId, "reports app", {
        access: "chosen",
        connections: [{ provider: "enigma" }],
        aliases: [{ name: "report", targets: [{ provider: "enigma", model: "e2e-model" }] }]
    });
    const token = await profiles.createUrlToken(userId, { name: "tool", profileId: null });
    if (typeof token === "string") throw new Error(token);
    urlToken = token.secret;
});

afterAll(() => prisma.$disconnect());

function call(
    path: string,
    key: string | null,
    body?: unknown,
    headers: Record<string, string> = {}
) {
    return fetch(`${s.BASE_URL}${path}`, {
        method: body ? "POST" : "GET",
        headers: {
            ...(key ? { authorization: `Bearer ${key}` } : {}),
            ...(body ? { "content-type": "application/json" } : {}),
            ...headers
        },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
}

const ask = (marker: string, over: object = {}) => ({
    model: MODEL,
    messages: [{ role: "user", content: `E2E-${marker} hello` }],
    ...over
});

/** What the scripted model was sent for a marker, as text. */
const sent = async (marker: string) =>
    (await s.stubRequests())
        .map((request) => JSON.stringify(request.body))
        .filter((body) => body.includes(marker))
        .join("\n");

describe("Polar as an API", () => {
    it("answers at the old address and at both new ones", async () => {
        const addresses = [
            { path: "/api/v1", marker: "OLDADDR", headers: {} },
            { path: "/api/polar/v1", marker: "NEWADDR", headers: {} },
            { path: "/polar/v1", marker: "HOSTADDR", headers: API_HOST }
        ];
        for (const { path, marker, headers } of addresses) {
            const models = await call(`${path}/models`, plain, undefined, headers);
            expect(models.status, `${path}/models`).toBe(200);
            const answer = await call(`${path}/chat/completions`, plain, ask(marker), headers);
            const body = await answer.json();
            expect(answer.status, JSON.stringify(body)).toBe(200);
            expect(body.choices[0].message.content).toContain(`E2E-${marker}`);
            expect((await call(`${path}/models`, null, undefined, headers)).status).toBe(401);
        }
    });

    it("streams through the new address", async () => {
        const answer = await call(
            "/api/polar/v1/chat/completions",
            plain,
            ask("STREAM", { stream: true })
        );
        expect(answer.headers.get("content-type")).toContain("text/event-stream");
        const text = await answer.text();
        expect(text).toContain("E2E-STREAM");
        expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
    });

    it("takes a long body whole", async () => {
        const content = `E2E-BIGBODY ${"word ".repeat(40_000)}end-of-it`;
        const answer = await call(
            "/api/polar/v1/chat/completions",
            plain,
            ask("BIGBODY", { messages: [{ role: "user", content }] })
        );
        expect(answer.status).toBe(200);
        expect(await sent("E2E-BIGBODY")).toContain("end-of-it");
    });

    it("takes one past 10 MB on the API's own hostname", async () => {
        // Blanks before a JSON value are part of the body and of nothing else.
        const answer = await fetch(`${s.BASE_URL}/polar/v1/chat/completions`, {
            method: "POST",
            headers: { ...API_HOST, authorization: `Bearer ${plain}`, "content-type": "application/json" },
            body: " ".repeat(12 * 1024 * 1024) + JSON.stringify(ask("HUGEBODY"))
        });
        expect(answer.status, await answer.clone().text()).toBe(200);
        expect(await sent("E2E-HUGEBODY")).not.toBe("");
    });

    it("speaks the other wires there too", async () => {
        const messages = await call("/api/polar/v1/messages", plain, {
            ...ask("WIREMESSAGES"),
            max_tokens: 100
        });
        expect(JSON.stringify(await messages.json())).toContain("E2E-WIREMESSAGES");
        const responses = await call("/api/polar/v1/responses", plain, {
            model: MODEL,
            input: "E2E-WIRERESPONSES hello"
        });
        expect(JSON.stringify(await responses.json())).toContain("E2E-WIRERESPONSES");
    });

    it("takes a URL token in the address, and refuses a wrong one", async () => {
        const at = (token: string) => `/api/polar/v1/t/${token}/chat/completions`;
        expect((await call(at(urlToken), null, ask("TOKEN"))).status).toBe(200);
        expect((await call(at("plt_wrong.token"), null, ask("TOKEN"))).status).toBe(401);
    });

    it("serves nothing but the API on its own hostname", async () => {
        const root = await call("/", null, undefined, API_HOST);
        expect((await root.json()).apps.polar).toBe("/polar/v1");
        for (const path of ["/polar", "/polar/v1/nothing", "/account"]) {
            const answer = await call(path, null, undefined, API_HOST);
            expect(answer.status, path).toBe(404);
            expect(answer.headers.get("content-type"), path).toContain("application/json");
        }
    });

    it("gives an app its own models: automatic, by its name, and nothing else", async () => {
        const list = await call("/api/polar/v1/models", chosen);
        const ids = ((await list.json()) as { data: { id: string }[] }).data.map(({ id }) => id);
        expect(ids).toContain("report");
        expect(ids.filter((id) => id.startsWith("anthropic/"))).toEqual([]);
        for (const model of ["auto", "", "report", MODEL]) {
            const answer = await call(
                "/api/polar/v1/chat/completions",
                chosen,
                ask("APPCALL", { model })
            );
            expect(answer.status, `"${model}": ${await answer.text()}`).toBe(200);
        }
        const other = await call(
            "/api/polar/v1/chat/completions",
            chosen,
            ask("APPDENIED", { model: "anthropic/claude-sonnet-5-5" })
        );
        expect(other.status).toBeGreaterThanOrEqual(400);
        expect(other.status).toBeLessThan(500);
    });

    it("says who answered on every wire, streaming too", async () => {
        const answers = [
            await call("/api/polar/v1/chat/completions", plain, ask("WHO")),
            await call("/api/polar/v1/chat/completions", plain, ask("WHOSTREAM", { stream: true })),
            await call("/api/polar/v1/completions", plain, { model: MODEL, prompt: "E2E-WHOOLD" }),
            await call("/api/polar/v1/responses", plain, { model: MODEL, input: "E2E-WHOR" })
        ];
        for (const answer of answers) {
            await answer.text();
            expect(answer.headers.get("x-polar-model")).toBe("e2e-model");
            expect(answer.headers.get("x-polar-provider")).toBe("enigma");
            expect(answer.headers.get("x-polar-fallbacks")).toBe("0");
        }
        const open = await call("/polar/v1/models", plain, undefined, API_HOST);
        expect(open.headers.get("access-control-expose-headers")).toContain("x-polar-model");
    });

    it("keeps the request's tags on its usage row", async () => {
        const answer = await call(
            "/api/polar/v1/chat/completions",
            plain,
            ask("TAGGED", { metadata: { feature: "e2e-report" } }),
            { "x-polar-tags": "customer=e2e-acme" }
        );
        expect(answer.status).toBe(200);
        await answer.text();
        // The row is written after the answer.
        await expect
            .poll(() =>
                prisma.polarUsage.count({
                    where: { tags: { hasEvery: ["feature:e2e-report", "customer:e2e-acme"] } }
                })
            )
            .toBeGreaterThan(0);
    });

    it("manages apps over the API, and never with an app's own key", async () => {
        const { userId } = s.readSeed();
        const manager = await createApiKey(
            userId,
            createApiKeySchema.parse({ name: "apps manager", scopes: ["polar.apps"] })
        );
        const made = await call("/api/polar/v1/apps", manager.secret, { name: "made by api" });
        expect(made.status, await made.clone().text()).toBe(201);
        const list = await call("/api/v1/apps", manager.secret);
        expect(JSON.stringify(await list.json())).toContain("made by api");
        expect((await call("/api/v1/apps", plain)).status).toBe(403);
        expect((await call("/api/v1/apps", chosen)).status).toBe(403);
    });

    it("tells the model the JSON that was asked for", async () => {
        const schema = { type: "object", properties: { e2eTotal: { type: "number" } } };
        const answer = await call(
            "/api/polar/v1/chat/completions",
            plain,
            ask("JSONSHAPE", {
                response_format: { type: "json_schema", json_schema: { name: "sum", schema } }
            })
        );
        expect(answer.status).toBe(200);
        expect(await sent("E2E-JSONSHAPE")).toContain("e2eTotal");
    });
});
