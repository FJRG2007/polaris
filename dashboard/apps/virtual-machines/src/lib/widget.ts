/**
 * The Overview card: how many machines run on each connected hypervisor. The
 * dashboard has already checked the reader holds `virtual-machines.use`.
 *
 * Server-only.
 */

import { vmT } from "./i18n";
import * as store from "./store";
import { engineFor } from "./service";
import type { AppHostTypes } from "@polaris/app-host";

type AppWidgetView = AppHostTypes["AppWidgetView"];

export async function describe() {
    const t = await vmT();
    return { label: t("widget.label"), hint: t("widget.hint") };
}

export async function targets() {
    const t = await vmT();
    return (await store.listConnections()).map((row) => ({ id: row.id, label: row.name, detail: t("widget.engine") }));
}

export async function read(ids: readonly string[]): Promise<AppWidgetView> {
    const t = await vmT();
    const rows = (await store.listConnections()).filter((row) => ids.includes(row.id)).slice(0, 12);
    const items = await Promise.all(
        rows.map(async (row) => {
            const base = { id: row.id, title: row.name, controls: [], href: `/apps/servers/virtual-machines?connection=${row.id}` };
            try {
                const engine = await engineFor(row);
                try {
                    const instances = await engine.listInstances();
                    const running = instances.filter((one) => one.running).length;
                    return {
                        ...base,
                        state: t("widget.running", { count: running }),
                        tone: running > 0 ? ("ok" as const) : ("off" as const),
                        readings: [
                            { label: t("widget.total"), value: String(instances.length) },
                            { label: t("widget.stopped"), value: String(instances.length - running) }
                        ]
                    };
                } finally {
                    engine.close();
                }
            } catch {
                return { ...base, state: t("widget.unreachable"), tone: "bad" as const, readings: [] };
            }
        })
    );
    return { items };
}
