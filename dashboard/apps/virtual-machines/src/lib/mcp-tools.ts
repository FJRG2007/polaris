/**
 * The MCP tools Virtual machines' manifest declares (`polaris.catalog.mcpTools`).
 * The host has already checked the caller holds the tool's permission and the
 * input matches the declared fields (there is no browser session here, so the
 * service's session checks do not apply); this file validates the words again
 * and reaches the engine the way the screens do.
 *
 * Server-only.
 */

import { vmT } from "./i18n";
import * as store from "./store";
import { EngineError } from "./engine/types";
import { instanceName } from "../model/catalogue";
import type { AppHostTypes } from "@polaris/app-host";

type AppMcpToolHandler = AppHostTypes["AppMcpToolHandler"];

const MAX_ITEMS = 200;

/** The connection's engine, or null when it is gone or cannot be opened. */
async function engineOf(connectionId: string) {
    const row = await store.findConnection(connectionId);
    if (!row) return null;
    const { engineFor } = await import("./service");
    return engineFor(row).catch(() => null);
}

const list: AppMcpToolHandler = async (input) => {
    const t = await vmT();
    const wanted = typeof input.connectionId === "string" && input.connectionId ? input.connectionId : null;
    const rows = (await store.listConnections()).filter((row) => !wanted || row.id === wanted);
    const items: Record<string, unknown>[] = [];
    for (const row of rows) {
        const engine = await engineOf(row.id);
        if (!engine) continue;
        try {
            for (const instance of await engine.listInstances()) {
                if (items.length >= MAX_ITEMS) break;
                items.push({ connectionId: row.id, connection: row.name, name: instance.name, kind: instance.kind, status: instance.status, cpus: instance.cpus ?? 0, memoryMiB: instance.memoryMiB ?? 0 });
            }
        } catch (caught) {
            if (!(caught instanceof EngineError)) throw caught;
        } finally {
            engine.close();
        }
    }
    if (rows.length === 0) return { refused: t("tools.noConnections") };
    return { output: { count: items.length, items } };
};

const power: AppMcpToolHandler = async (input) => {
    const t = await vmT();
    const name = instanceName.safeParse(input.name);
    const action = input.action === "start" || input.action === "stop" || input.action === "restart" ? input.action : null;
    if (typeof input.connectionId !== "string" || !name.success || !action) return { refused: t("errors.checkInput") };
    const engine = await engineOf(input.connectionId);
    if (!engine) return { refused: t("errors.connectionGone") };
    try {
        await engine.power(name.data, action, false);
        return { output: { name: name.data, action } };
    } catch (caught) {
        if (caught instanceof EngineError) return { refused: t(`engine.${caught.code}`) };
        throw caught;
    } finally {
        engine.close();
    }
};

export const vmMcpTools: Readonly<Record<string, AppMcpToolHandler>> = {
    virtual_machines_list: list,
    virtual_machines_power: power
};
