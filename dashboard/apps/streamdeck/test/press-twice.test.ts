/**
 * A light key pressed twice, or a press that reaches Polaris twice, ends where
 * the key was last shown going (BUG-0454).
 *
 * The press used to say only "toggle", and Polaris flipped what it had stored.
 * A press the address failover sent again - the usual address slow to answer,
 * the local one tried next - was then carried out twice, and the light went
 * back. Now a toggle says where it goes (`on`), every press carries its own id
 * so the second arrival can be told apart, and a second press of the same key
 * keeps its face until the last answer.
 */

import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import { InFlight, predict, pressedTo } from "../src/optimistic";
import { PolarisClient, readCredentials, type DeckState } from "../src/polaris";
import { challengeMessage } from "../../../packages/core/src/instance-fallback";

const toggle = { kind: "toggle" as const };
const ON: DeckState = { tone: "ok", on: true };
const OFF: DeckState = { tone: "idle", on: false };

describe("where a toggle's press goes", () => {
    it("is the face the key draws at once", () => {
        expect(pressedTo(toggle, predict(toggle, ON))).toBe(false);
        expect(pressedTo(toggle, predict(toggle, OFF))).toBe(true);
    });

    it("follows the face Polaris said a press draws - a half-lit group goes on", () => {
        const half: DeckState = {
            tone: "warn",
            on: false,
            value: "1/2",
            press: { face: { tone: "ok", on: true } }
        };
        expect(pressedTo(toggle, predict(toggle, half))).toBe(true);
    });

    it("is not said for a run, a press already done, or a key that cannot know", () => {
        expect(pressedTo({ kind: "run" }, { face: { tone: "ok", on: true } })).toBeUndefined();
        expect(pressedTo(toggle, { noop: true })).toBeUndefined();
        expect(pressedTo(toggle, null)).toBeUndefined();
        expect(pressedTo(toggle, { face: { tone: "warn" } })).toBeUndefined();
    });
});

describe("two quick presses of one light key", () => {
    it("keep the second press's face while the first is answered, and settle on the last", () => {
        const flight = new InFlight();
        // Press 1: on -> off. Press 2, before the first is answered: off -> on.
        flight.begin("k", ON);
        flight.begin("k", OFF);
        // The first answer (off) is not drawn over the second press's face.
        expect(flight.settle("k", true, OFF)).toBeUndefined();
        expect(flight.busy("k")).toBe(true);
        // A stream reading from before the second command is held, not drawn.
        expect(flight.hold("k", OFF)).toBe(true);
        expect(flight.settle("k", true, ON)).toEqual(ON);
        expect(flight.busy("k")).toBe(false);
    });

    it("go back to what the first press answered when the second is refused", () => {
        const flight = new InFlight();
        flight.begin("k", ON);
        flight.begin("k", OFF);
        expect(flight.settle("k", true, OFF)).toBeUndefined();
        expect(flight.settle("k", false)).toEqual(OFF);
    });

    it("go back to the face from before both when neither worked", () => {
        const flight = new InFlight();
        flight.begin("k", ON);
        flight.begin("k", OFF);
        expect(flight.settle("k", false)).toBeUndefined();
        expect(flight.settle("k", false)).toEqual(ON);
    });

    it("draw a reading that came after the first answer, when the last one has none", () => {
        const flight = new InFlight();
        flight.begin("k", ON);
        flight.begin("k", OFF);
        expect(flight.settle("k", true, OFF)).toBeUndefined();
        flight.hold("k", ON);
        expect(flight.settle("k", false)).toEqual(ON);
    });
});

const PRIMARY = "https://polaris.example.com";
const LOCAL = "https://polaris.local";
const ID = "plr_fixture_instance";
const pair = generateKeyPairSync("ed25519");
const instance = {
    id: ID,
    publicKey: String(pair.publicKey.export({ format: "jwk" }).x),
    addresses: [PRIMARY, LOCAL]
};

describe("a press the failover sends again", () => {
    it("carries the same id and the same target to both addresses", async () => {
        const credentials = readCredentials({ address: PRIMARY, token: "plr_deck", instance });
        const runs: { origin: string; id: string | null; body: unknown }[] = [];
        const fetcher = (async (url: string, init: RequestInit = {}) => {
            const parsed = new URL(url);
            if (parsed.pathname === "/api/instance/challenge") {
                const { nonce } = JSON.parse(String(init.body)) as { nonce: string };
                const signature = sign(
                    null,
                    Buffer.from(challengeMessage(ID, LOCAL, nonce)),
                    pair.privateKey
                );
                return Response.json({ id: ID, nonce, signature: signature.toString("base64url") });
            }
            runs.push({
                origin: parsed.origin,
                id: new Headers(init.headers).get("idempotency-key"),
                body: JSON.parse(String(init.body))
            });
            // The usual address's proxy gave up while Polaris was still
            // switching the light: the failover sends the press on.
            if (parsed.origin === PRIMARY) return new Response("", { status: 504 });
            return Response.json({ ok: true, state: OFF });
        }) as typeof fetch;
        const client = new PolarisClient("0.0.0-test", fetcher);
        const result = await client.run(
            credentials!,
            "places.device-toggle",
            { deviceId: "d" },
            undefined,
            false,
            false
        );
        expect(result).toEqual({ ok: true, state: OFF });
        expect(runs.map((run) => run.origin)).toEqual([PRIMARY, LOCAL]);
        expect(runs[0]!.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(runs[1]!.id).toBe(runs[0]!.id);
        expect(runs[0]!.body).toEqual({
            action: "places.device-toggle",
            options: { deviceId: "d" },
            on: false
        });
        expect(runs[1]!.body).toEqual(runs[0]!.body);
    });

    it("gives every new press an id of its own", async () => {
        const ids: (string | null)[] = [];
        const fetcher = (async (_url: string, init: RequestInit = {}) => {
            ids.push(new Headers(init.headers).get("idempotency-key"));
            return Response.json({ ok: true });
        }) as typeof fetch;
        const client = new PolarisClient("0.0.0-test", fetcher);
        const credentials = { address: PRIMARY, token: "t", keyId: "k", account: "a" };
        await client.run(credentials, "places.device-toggle", {});
        await client.run(credentials, "places.device-toggle", {});
        expect(ids[0]).not.toBe(ids[1]);
    });
});
