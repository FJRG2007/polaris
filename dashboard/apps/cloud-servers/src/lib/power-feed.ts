/**
 * The `cloud-power/1` feed this app's manifest provides (`feeds.provides`):
 * another app turns one of the reader's cloud instances on and off with the
 * accounts connected here, without ever seeing their credentials. The host
 * lets only an app that declared the contract read it, for a person holding
 * `cloud-servers.power`, and every call is narrowed to the accounts that
 * person may use.
 *
 * Ops: `accounts`, `regions`, `instances`, `describe`, `start` and `stop`.
 * A refusal is a sentence the consumer can show as it is.
 *
 * Server-only.
 */

import { z } from "zod";
import type { AppHostTypes } from "@polaris/app-host";
import {
    CloudRefusal,
    describeInstance,
    powerAccounts,
    powerInstances,
    powerRegions,
    setInstancePower
} from "./service";
import { cloudT } from "./i18n";

type AppFeedHandler = AppHostTypes["AppFeedHandler"];

/** An EC2 instance id: `i-` and 8 or 17 hex digits. */
export const INSTANCE_ID = /^i-[0-9a-f]{8,17}$/;
const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;

const account = z.string().uuid();
const region = z.string().regex(REGION);
const instance = { accountId: account, region, instanceId: z.string().regex(INSTANCE_ID) };

export const powerInput = z.discriminatedUnion("op", [
    z.object({ op: z.literal("accounts") }),
    z.object({ op: z.literal("regions"), accountId: account }),
    z.object({
        op: z.literal("instances"),
        accountId: account,
        region,
        query: z.string().trim().max(100).default("")
    }),
    z.object({ op: z.literal("describe"), ...instance }),
    z.object({ op: z.literal("start"), ...instance }),
    z.object({ op: z.literal("stop"), ...instance })
]);

async function answer(input: z.infer<typeof powerInput>, userId: string): Promise<unknown> {
    switch (input.op) {
        case "accounts":
            return {
                accounts: (await powerAccounts(userId)).map((one) => ({
                    id: one.id,
                    provider: one.provider,
                    name: one.name,
                    organization: one.organization?.name ?? null
                }))
            };
        case "regions":
            return { regions: await powerRegions(userId, input.accountId) };
        case "instances":
            return {
                instances: (
                    await powerInstances(userId, input.accountId, input.region, input.query)
                ).map((one) => ({
                    id: one.providerId,
                    name: one.name,
                    state: one.status,
                    address: one.ipv4
                }))
            };
        case "describe":
            return describeInstance(userId, input.accountId, input.region, input.instanceId);
        case "start":
        case "stop":
            return setInstancePower(
                userId,
                input.accountId,
                input.region,
                input.instanceId,
                input.op === "start" ? "power_on" : "power_off"
            );
    }
}

const cloudPower: AppFeedHandler = async (input, { userId }) => {
    const parsed = powerInput.safeParse(input);
    if (!parsed.success) return { refused: (await cloudT())("errors.powerInput") };
    try {
        return { output: await answer(parsed.data, userId) };
    } catch (caught) {
        if (caught instanceof CloudRefusal) return { refused: caught.message };
        throw caught;
    }
};

export const cloudPowerFeeds: Readonly<Record<string, AppFeedHandler>> = {
    "cloud-power/1": cloudPower
};
