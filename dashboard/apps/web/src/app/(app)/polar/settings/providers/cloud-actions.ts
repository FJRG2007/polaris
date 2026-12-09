"use server";

/**
 * Cloud accounts on AI providers, for the signed-in person's own keys: add one from its form, or
 * sign in to DigitalOcean and paste back the address it returned to.
 */

import * as connection from "@/lib/agents/connection-actions";
import type { CloudAddResult } from "@/lib/agents/connection-actions";
import { accountScope } from "./scope";
import { editCloudKey, readCloudKey, type CloudEditRead, type CloudEditResult } from "@/lib/agents/model-key-actions";

export async function addCloudAccountAction(input: unknown): Promise<CloudAddResult> {
    return connection.addCloud(await accountScope(), input);
}

export async function startDigitaloceanLoginAction(): Promise<{ id: string; url: string }> {
    return connection.startDigitalocean(await accountScope());
}

export async function finishDigitaloceanLoginAction(input: unknown): Promise<CloudAddResult> {
    return connection.finishDigitalocean(await accountScope(), input);
}

export async function readCloudKeyAction(input: unknown): Promise<CloudEditRead> {
    return readCloudKey(await accountScope(), input);
}

export async function editCloudKeyAction(input: unknown): Promise<CloudEditResult> {
    return editCloudKey(await accountScope(), input);
}
