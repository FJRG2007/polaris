/**
 * The MCP tools Virtual machines' manifest declares (`polaris.catalog.mcpTools`).
 * The host has already checked the caller holds the tool's permission and the
 * input matches the declared fields (there is no browser session here, so the
 * service's session checks do not apply); this file validates the words again
 * and does it the way the screens do, history included.
 *
 * Server-only.
 */

import type { z } from "zod";
import { vmT } from "./i18n";
import * as store from "./store";
import * as life from "./life-store";
import * as machines from "./machines";
import * as moves from "./moves";
import { engineFor, VmRefusal } from "./reach";
import { EngineError } from "./engine/types";
import type { AppHostTypes } from "@polaris/app-host";
import { catalogEntry, commandSchema, copySchema, createSchema, instanceRef, moveSchema, pathSchema, powerSchema, snapshotSchema, writeFileSchema } from "../model/catalog";

type AppMcpToolHandler = AppHostTypes["AppMcpToolHandler"];

const MAX_ITEMS = 200;
/** The most of a text file, or of what a command said, one answer carries. */
const MAX_TEXT = 64 * 1024;

/** The connection's engine, or null when it is gone or cannot be opened. */
async function engineOf(row: store.ConnectionRow) {
    return engineFor(row).catch(() => null);
}

/** Check the words, do it, and answer a refusal as the sentence the screens show. */
function tool<S extends z.ZodTypeAny>(
    schema: S,
    read: (input: Readonly<Record<string, unknown>>) => unknown,
    work: (input: z.output<S>, userId: string) => Promise<Record<string, unknown>>
): AppMcpToolHandler {
    return async (input, context) => {
        const t = await vmT();
        const parsed = schema.safeParse(read(input));
        if (!parsed.success) return { refused: t("errors.checkInput") };
        try {
            return { output: await work(parsed.data, context.userId) };
        } catch (caught) {
            if (caught instanceof VmRefusal) return { refused: caught.message };
            if (caught instanceof EngineError) return { refused: t(`engine.${caught.code}`) };
            throw caught;
        }
    };
}

const same = (input: Readonly<Record<string, unknown>>) => input;

const list: AppMcpToolHandler = async (input) => {
    const t = await vmT();
    const wanted = typeof input.connectionId === "string" && input.connectionId ? input.connectionId : null;
    const rows = (await store.listConnections()).filter((row) => !wanted || row.id === wanted);
    const items: Record<string, unknown>[] = [];
    for (const row of rows) {
        const engine = await engineOf(row);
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

const power = tool(powerSchema, ({ connectionId, name, action }) => ({ connectionId, name, action }), async (input, userId) => {
    await machines.power(userId, input, input.action, false);
    return { name: input.name, action: input.action };
});

/** A field left empty takes the image's own size. */
const create = tool(
    createSchema,
    (input) => {
        const entry = typeof input.image === "string" ? catalogEntry(input.image) : undefined;
        return {
            connectionId: input.connectionId,
            name: input.name,
            image: input.image,
            kind: input.kind ?? "container",
            cpus: input.cpus ?? entry?.cpus,
            memoryMiB: input.memoryMiB ?? entry?.memoryMiB,
            diskGiB: input.diskGiB ?? entry?.diskGiB,
            ...(input.idleMinutes ? { idleMinutes: input.idleMinutes } : {})
        };
    },
    async (input, userId) => {
        await machines.create(userId, input);
        if (input.idleMinutes) await life.saveIdle(input.connectionId, input.name, input.idleMinutes);
        return { name: input.name };
    }
);

const copy = tool(copySchema, ({ connectionId, name, to, snapshot }) => ({ connectionId, name, to, snapshot: snapshot || null }), async (input, userId) => {
    await machines.copy(userId, input, input.to, input.snapshot);
    return { name: input.to };
});

const move = tool(moveSchema, ({ connectionId, name, toConnectionId, mode }) => ({ connectionId, name, toConnectionId, mode: mode || "live" }), async (input, userId) => {
    await moves.start(userId, input, input.toConnectionId, input.mode);
    return { name: input.name, started: true };
});

const remove = tool(instanceRef, same, async (input, userId) => {
    await machines.remove(userId, input);
    return { name: input.name };
});

const snapshot = tool(snapshotSchema, same, async (input, userId) => {
    await machines.snapshot(userId, input, input.snapshot, "create");
    return { name: input.name, snapshot: input.snapshot };
});

const run: AppMcpToolHandler = async (input, context) => {
    const asked = input.seconds === undefined || input.seconds === null ? machines.COMMAND_SECONDS.default : Number(input.seconds);
    const seconds = Math.min(machines.COMMAND_SECONDS.max, Math.max(1, Math.round(asked) || machines.COMMAND_SECONDS.default));
    return tool(commandSchema, same, async (parsed, userId) => {
        const result = await machines.run(userId, parsed, parsed.command, seconds);
        const [stdout, stderr] = [result.stdout.slice(-MAX_TEXT), result.stderr.slice(-MAX_TEXT)];
        return { exitCode: result.exitCode, stdout, stderr, truncated: result.truncated || stdout.length < result.stdout.length || stderr.length < result.stderr.length };
    })(input, context);
};

const readFile = tool(pathSchema, same, async (input) => {
    const found = await machines.readPath(input, input.path);
    if (found.kind === "directory") return { kind: "directory", content: found.entries.slice(0, 2000).join("\n"), truncated: found.entries.length > 2000 };
    const text = Buffer.from(found.content).toString("utf8");
    return { kind: "file", content: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT };
});

const writeFile = tool(
    writeFileSchema,
    ({ connectionId, name, path, content }) => ({ connectionId, name, path, content: Buffer.from(typeof content === "string" ? content : "", "utf8").toString("base64") }),
    async (input, userId) => {
        await machines.writeFile(userId, input, input.path, Buffer.from(input.content, "base64"));
        return { path: input.path };
    }
);

export const vmMcpTools: Readonly<Record<string, AppMcpToolHandler>> = {
    virtual_machines_list: list,
    virtual_machines_power: power,
    virtual_machines_create: create,
    virtual_machines_copy: copy,
    virtual_machines_move: move,
    virtual_machines_delete: remove,
    virtual_machines_snapshot: snapshot,
    virtual_machines_run: run,
    virtual_machines_read_file: readFile,
    virtual_machines_write_file: writeFile
};
