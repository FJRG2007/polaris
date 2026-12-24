/**
 * LG ThinQ: what is sent (host by country, LG's headers, the control body),
 * what each device becomes, what is held between reads, and how LG's refusals
 * read.
 *
 * No network. `fetch` is replaced.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DriverError } from "@polaris-app/places/src/lib/drivers/contract";
import { forgetThinq, lgThinqDriver } from "@polaris-app/places/src/lib/drivers/lg-thinq";
import {
    thinqBaseUrl,
    thinqClientId,
    thinqMessageId
} from "@polaris-app/places/src/lib/integrations/thinq-api";
import * as fixtures from "./fixtures";

const KEYS = { token: "fixture-pat-0123456789abcdef", country: "es" };

interface Sent {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: string;
}

let sent: Sent[] = [];
let answers: Record<string, { status: number; payload: unknown }> = {};

function ok(response: unknown) {
    return { status: 200, payload: { messageId: "fixture", timestamp: "fixture", response } };
}

function refused(status: number, code: string) {
    return { status, payload: { messageId: "fixture", error: { code, message: "fixture" } } };
}

beforeEach(() => {
    sent = [];
    forgetThinq();
    answers = {
        "GET devices": ok([fixtures.AIR_CONDITIONER, fixtures.FRIDGE, { nonsense: true }]),
        [`GET devices/${fixtures.AIR_CONDITIONER.deviceId}/profile`]: ok(
            fixtures.AIR_CONDITIONER_PROFILE
        ),
        [`GET devices/${fixtures.AIR_CONDITIONER.deviceId}/state`]: ok(
            fixtures.AIR_CONDITIONER_STATE
        ),
        [`GET devices/${fixtures.FRIDGE.deviceId}/profile`]: ok(fixtures.FRIDGE_PROFILE),
        [`GET devices/${fixtures.FRIDGE.deviceId}/state`]: refused(400, "1222"),
        [`POST devices/${fixtures.AIR_CONDITIONER.deviceId}/control`]: ok({})
    };
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
        const url = String(input);
        const method = init.method ?? "GET";
        sent.push({
            url,
            method,
            headers: init.headers as Record<string, string>,
            body: typeof init.body === "string" ? init.body : ""
        });
        const path = url.replace(/^https:\/\/api-[a-z]+\.lgthinq\.com\//, "");
        const answer = answers[`${method} ${path}`] ?? refused(404, "0000");
        return new Response(JSON.stringify(answer.payload), { status: answer.status });
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("requests", () => {
    it("goes to the account's region with LG's headers", async () => {
        await lgThinqDriver.verify(KEYS);
        const [first] = sent;
        expect(first?.url).toBe("https://api-eic.lgthinq.com/devices");
        expect(first?.headers).toMatchObject({
            Authorization: `Bearer ${KEYS.token}`,
            "x-country": "ES",
            "x-client-id": thinqClientId(KEYS.token),
            "x-service-phase": "OP"
        });
        expect(first?.headers["x-api-key"]).toMatch(/^\w{40}$/);
        expect(first?.headers["x-message-id"]).toMatch(/^[\w-]{22}$/);
        expect(first?.headers["x-conditional-control"]).toBeUndefined();
    });

    it("picks the host by country, and refuses a country LG does not serve", () => {
        expect(thinqBaseUrl("US")).toBe("https://api-aic.lgthinq.com/");
        expect(thinqBaseUrl("KR")).toBe("https://api-kic.lgthinq.com/");
        expect(() => thinqBaseUrl("AQ")).toThrow(DriverError);
    });

    it("keeps one client id per token and a fresh message id per request", () => {
        expect(thinqClientId(KEYS.token)).toBe(thinqClientId(KEYS.token));
        expect(thinqClientId(KEYS.token)).not.toBe(thinqClientId("another-fixture-token"));
        expect(thinqClientId(KEYS.token)).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
        );
        expect(thinqMessageId()).not.toBe(thinqMessageId());
    });

    it("stores the token and the country normalized", async () => {
        expect(await lgThinqDriver.verify({ token: `  ${KEYS.token} `, country: " es " })).toEqual({
            token: KEYS.token,
            country: "ES"
        });
    });
});

describe("list", () => {
    it("brings every device, a machine where it has a power switch, equipment where not", async () => {
        const rows = await lgThinqDriver.list(KEYS);
        expect(rows.map((row) => [row.externalId, row.kind, row.state, row.online])).toEqual([
            [fixtures.AIR_CONDITIONER.deviceId, "machine", "on", true],
            [fixtures.FRIDGE.deviceId, "equipment", "unknown", false]
        ]);
        expect(rows[0]).toMatchObject({
            name: "Fixture air conditioner",
            model: "FIXTURE_AC_MODEL"
        });
        expect(rows[0]?.profile?.properties.length).toBeGreaterThan(0);
    });

    it("holds the list and the profiles between reads, and reads the state again", async () => {
        await lgThinqDriver.list(KEYS);
        const first = sent.length;
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 60_000);
        try {
            await lgThinqDriver.list(KEYS);
        } finally {
            vi.useRealTimers();
        }
        const again = sent.slice(first).map((request) => request.url.split(".com/")[1]);
        expect(again).toEqual([
            `devices/${fixtures.AIR_CONDITIONER.deviceId}/state`,
            `devices/${fixtures.FRIDGE.deviceId}/state`
        ]);
    });

    it("keeps the last state of one busy appliance without failing the account", async () => {
        await lgThinqDriver.list(KEYS);
        answers[`GET devices/${fixtures.AIR_CONDITIONER.deviceId}/state`] = refused(400, "2000");
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 60_000);
        try {
            const rows = await lgThinqDriver.list(KEYS);
            expect(rows.map((row) => [row.externalId, row.state, row.online])).toEqual([
                [fixtures.AIR_CONDITIONER.deviceId, "on", true],
                [fixtures.FRIDGE.deviceId, "unknown", false]
            ]);
            forgetThinq();
            const cold = await lgThinqDriver.list(KEYS);
            expect(cold.map((row) => row.online)).toEqual([false, false]);
        } finally {
            vi.useRealTimers();
        }
    });

    it("fails the account when LG answers for no appliance at all", async () => {
        answers[`GET devices/${fixtures.AIR_CONDITIONER.deviceId}/state`] = refused(503, "2000");
        answers[`GET devices/${fixtures.FRIDGE.deviceId}/state`] = refused(429, "1306");
        await expect(lgThinqDriver.list(KEYS)).rejects.toMatchObject({ kind: "unreachable" });
    });

    it("fails the account on a refused token", async () => {
        answers["GET devices"] = refused(401, "1103");
        await expect(lgThinqDriver.list(KEYS)).rejects.toMatchObject({
            kind: "unauthorized",
            message:
                "LG refused the access token. It may have expired or been deleted. Make a new one and connect again."
        });
    });

    it("says the country has to be the account's when LG answers NOT_SUPPORTED_COUNTRY", async () => {
        const mismatch =
            "LG says the token's account is not in the country picked. Pick the country your LG account was made in, which can differ from where you are now, and connect again.";
        answers["GET devices"] = refused(400, "1307");
        await expect(lgThinqDriver.verify(KEYS)).rejects.toMatchObject({
            kind: "unauthorized",
            message: mismatch
        });
        answers["GET devices"] = refused(400, "NOT_SUPPORTED_COUNTRY");
        await expect(lgThinqDriver.verify(KEYS)).rejects.toMatchObject({ message: mismatch });
    });

    it("says what a limited account and an unreachable LG are", async () => {
        answers["GET devices"] = refused(429, "1306");
        await expect(lgThinqDriver.list(KEYS)).rejects.toMatchObject({ kind: "unreachable" });
        vi.stubGlobal("fetch", async () => {
            throw new TypeError("network");
        });
        await expect(lgThinqDriver.verify(KEYS)).rejects.toMatchObject({
            kind: "unreachable",
            message: "LG ThinQ could not be reached. Try again in a moment."
        });
    });
});

describe("act", () => {
    const device = { externalId: fixtures.AIR_CONDITIONER.deviceId, kind: "machine" };

    it("switches with the profile's own power property", async () => {
        await lgThinqDriver.act(KEYS, device, "turn-off");
        const control = sent.at(-1);
        expect(control?.method).toBe("POST");
        expect(control?.headers["x-conditional-control"]).toBe("true");
        expect(JSON.parse(control?.body ?? "")).toEqual({
            operation: { airConOperationMode: "POWER_OFF" }
        });
    });

    it("sets one property", async () => {
        await lgThinqDriver.act(KEYS, device, "set-option", {
            action: "set-option",
            setting: "profile",
            property: "temperature.targetTemperature",
            value: 22
        });
        expect(JSON.parse(sent.at(-1)?.body ?? "")).toEqual({
            temperature: { targetTemperature: 22 }
        });
    });

    it("sends nothing the profile does not accept", async () => {
        await expect(
            lgThinqDriver.act(KEYS, device, "set-option", {
                action: "set-option",
                setting: "profile",
                property: "temperature.targetTemperature",
                value: 45
            })
        ).rejects.toThrow("An LG appliance cannot be told to do that");
        expect(sent.some((request) => request.method === "POST")).toBe(false);
    });

    it("says why the appliance refused", async () => {
        answers[`POST devices/${fixtures.AIR_CONDITIONER.deviceId}/control`] = refused(400, "2301");
        await expect(lgThinqDriver.act(KEYS, device, "turn-on")).rejects.toMatchObject({
            kind: "refused",
            message:
                "Remote control is switched off on the appliance. Turn it on at the appliance, then try again."
        });
    });
});
