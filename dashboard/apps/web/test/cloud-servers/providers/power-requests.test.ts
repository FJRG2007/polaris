/**
 * The `cloud-power/1` feed's AWS side, against a fake `fetch`: the instance
 * list, Start and Stop are signed with the same SigV4 client every other EC2
 * call uses, a refused call names the IAM permission to grant, and the feed
 * input refuses a malformed instance id before anything is called. No real
 * provider is called.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris-app/cloud-servers/src/lib/i18n", () => ({
    cloudT: async () => (key: string, vars?: Record<string, string>) =>
        vars ? `${key} ${JSON.stringify(vars)}` : key
}));
vi.mock("@polaris/app-host", () => ({ host: new Proxy({}, { get: () => () => undefined }) }));
vi.mock("@polaris/db", () => ({ prisma: {} }));

const { ProviderError } = await import("@polaris-app/cloud-servers/src/lib/http");
const { adapterFor } = await import("@polaris-app/cloud-servers/src/lib/providers");
const { POWERABLE_FILTER } = await import("@polaris-app/cloud-servers/src/lib/providers/aws");
const { CloudRefusal, powerFailure } = await import("@polaris-app/cloud-servers/src/lib/service");
const { INSTANCE_ID, powerInput } = await import("@polaris-app/cloud-servers/src/lib/power-feed");

interface Seen {
    url: string;
    headers: Record<string, string>;
    body: string;
}

let seen: Seen[] = [];
let answer: { status: number; body: string } = { status: 200, body: "<Ok/>" };

beforeEach(() => {
    seen = [];
    answer = { status: 200, body: "<Ok/>" };
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        seen.push({
            url,
            headers: (init.headers ?? {}) as Record<string, string>,
            body: init.body as string
        });
        return new Response(answer.body, { status: answer.status });
    });
});

afterEach(() => vi.unstubAllGlobals());

const creds = { accessKeyId: "AKIDEXAMPLEFIXTURE", secretAccessKey: "fixture/secret" };
const ref = { providerId: "i-0123456789abcdef0", region: "eu-west-1" };
const aws = () => adapterFor("aws", JSON.stringify(creds));
const SIGNED = /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLEFIXTURE\/\d{8}\/eu-west-1\/ec2\/aws4_request, /;

describe("AWS power requests", () => {
    it("lists only instances that can be turned on or off, signed", async () => {
        answer.body = `<DescribeInstancesResponse><reservationSet><item><instancesSet><item>
            <instanceId>i-0123456789abcdef0</instanceId><instanceState><code>80</code><name>stopped</name></instanceState>
            <instanceType>t3.large</instanceType><placement><availabilityZone>eu-west-1a</availabilityZone></placement>
            <tagSet><item><key>Name</key><value>desk-1</value></item></tagSet></item></instancesSet></item></reservationSet>
            </DescribeInstancesResponse>`;
        const machines = await (await aws()).listMachines!("eu-west-1");
        const body = new URLSearchParams(seen[0]!.body);
        expect(body.get("Action")).toBe("DescribeInstances");
        for (const [key, value] of Object.entries(POWERABLE_FILTER)) expect(body.get(key)).toBe(value);
        expect(seen[0]!.headers.authorization).toMatch(SIGNED);
        expect(machines).toEqual([
            expect.objectContaining({ providerId: "i-0123456789abcdef0", name: "desk-1", status: "off" })
        ]);
    });

    it("starts with StartInstances and stops with StopInstances", async () => {
        const adapter = await aws();
        await adapter.action(ref, "power_on");
        await adapter.action(ref, "power_off");
        const verbs = seen.map((one) => new URLSearchParams(one.body));
        expect(verbs.map((body) => body.get("Action"))).toEqual(["StartInstances", "StopInstances"]);
        expect(verbs.every((body) => body.get("InstanceId.1") === ref.providerId)).toBe(true);
        expect(seen.every((one) => SIGNED.test(one.headers.authorization!))).toBe(true);
    });

    it("refuses an unknown region before calling anything", async () => {
        await expect((await aws()).listMachines!("../evil")).rejects.toBeInstanceOf(ProviderError);
        expect(seen).toHaveLength(0);
    });
});

describe("power failures in plain words", () => {
    it("names the missing permission for a refused call", async () => {
        const refused = new ProviderError("You are not authorized to perform this operation.", 403);
        await expect(powerFailure(refused, "ec2:StartInstances")).rejects.toThrow(
            'errors.missingPermission {"permission":"ec2:StartInstances"}'
        );
        const byText = new ProviderError("UnauthorizedOperation", 400);
        await expect(powerFailure(byText, "ec2:StopInstances")).rejects.toThrow(
            'errors.missingPermission {"permission":"ec2:StopInstances"}'
        );
    });

    it("passes the provider's own sentence on, and hides anything else", async () => {
        const provider = new ProviderError("The instance is not in a state from which it can be started.", 400);
        await expect(powerFailure(provider, "ec2:StartInstances")).rejects.toBeInstanceOf(CloudRefusal);
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(powerFailure(new Error("socket hang up"), "ec2:DescribeInstances")).rejects.toThrow(
            "errors.generic"
        );
        quiet.mockRestore();
    });
});

describe("feed input", () => {
    const base = {
        op: "start",
        accountId: "00000000-0000-4000-8000-000000000001",
        region: "eu-west-1"
    };

    it("accepts an EC2 instance id and refuses anything else", () => {
        expect(INSTANCE_ID.test("i-0123abcd")).toBe(true);
        expect(INSTANCE_ID.test("i-0123456789abcdef0")).toBe(true);
        for (const bad of ["i-123", "i-0123456789ABCDEF0", "0123456789abcdef0", "i-0123abcd; rm"])
            expect(powerInput.safeParse({ ...base, instanceId: bad }).success).toBe(false);
        expect(powerInput.safeParse({ ...base, instanceId: "i-0123456789abcdef0" }).success).toBe(true);
    });

    it("refuses an unknown operation and a malformed region", () => {
        expect(powerInput.safeParse({ ...base, op: "terminate", instanceId: "i-0123abcd" }).success).toBe(
            false
        );
        expect(
            powerInput.safeParse({ ...base, region: "../evil", instanceId: "i-0123abcd" }).success
        ).toBe(false);
    });
});
