/**
 * AI apps as tools: list them and what they may be given, create and change
 * them. Never from inside an agent session, and never with a key held to an
 * app.
 */

import { z } from "zod";
import { appChangeSchema } from "@/lib/polar/gateway/app-api-schema";
import { McpRefusal, type McpCaller, type McpTool } from "../protocol";

/** Loaded when a tool runs: it reads accounts and keys, which listing the tools
 *  never needs. */
const appApi = () => import("@/lib/polar/gateway/app-api");

async function may(caller: McpCaller, writing: boolean): Promise<void> {
    if (writing && caller.sessionId)
        throw new McpRefusal("An agent session may not change apps. A person changes them in Account.");
    await refused((await appApi()).mayManageApps(caller.userId, caller.keyId ?? null));
}

async function refused<T>(work: Promise<T>): Promise<T> {
    try {
        return await work;
    } catch (error) {
        const { AppApiRefusal } = await appApi();
        if (error instanceof AppApiRefusal) throw new McpRefusal(error.message);
        throw error;
    }
}

const listInput = z.object({});

const listTool: McpTool<z.infer<typeof listInput>> = {
    name: "polar_apps_list",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "List AI apps",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "This account's AI apps with their rules and limits, and the connections (provider, keyId, models) a new rule may name.",
    input: listInput,
    category: "development",
    scope: "polar.apps",
    readOnly: true,
    async run(_input, caller) {
        await may(caller, false);
        const api = await appApi();
        const [apps, connections] = await Promise.all([
            api.listApps(caller.userId),
            api.listAppConnections(caller.userId)
        ]);
        return {
            text: apps.length === 0 ? "No apps." : apps.map((app) => `${app.id}  ${app.name}`).join("\n"),
            structured: { apps, connections }
        };
    }
};

const saveInput = appChangeSchema.extend({ appId: z.string().uuid().optional() });

const saveTool: McpTool<z.infer<typeof saveInput>> = {
    name: "polar_app_save",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Create or change an AI app",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Without appId creates an app (name required); with it changes that app, keeping every field left out. rules sets access, connections, order, model names and limits; null removes them.",
    input: saveInput,
    category: "development",
    scope: "polar.apps",
    readOnly: false,
    destructive: false,
    async run(input, caller) {
        await may(caller, true);
        const { appId, ...change } = input;
        const app = await refused((await appApi()).saveApp(caller.userId, appId ?? null, change));
        return { text: `${app.id}  ${app.name}`, structured: { app } };
    }
};

export const APP_TOOLS = [listTool, saveTool] as unknown as McpTool<never>[];
