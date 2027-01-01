"use client";

/**
 * Several devices picked and changed at once. The selection is held by address, so
 * it stays put as the list draws only the rows in view, is read again or grows a
 * page. Picked rows show the change at once; a row the server left out goes back.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import type { Local } from "./use-client-run";
import { runBetween } from "@/lib/run-between";
import type { ClientFilters } from "./use-client-pages";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Client } from "@/lib/router/equipment/clients/merge";
import type { BulkResult } from "@/lib/router/equipment/clients/bulk";
import type { BulkAction } from "@/lib/router/equipment/clients/bulk-shapes";

/** How often a long change is asked about. */
const JOB_POLL_MS = 2000;
/** How many devices a dialog names before counting the rest. */
const NAMED = 8;

/** What the picked rows show while, and after, a change is made to them. */
export interface Overlay {
    readonly macs: ReadonlySet<string>;
    readonly patch: Local;
    /** Forgotten: the rows leave the list. */
    readonly gone?: boolean;
}

export function useBulkClients({
    routerId,
    filters,
    items,
    state,
    reload,
    confirm
}: {
    routerId: string;
    filters: ClientFilters;
    /** The devices loaded, in list order. */
    items: readonly Client[];
    /** Changes whenever the router's list is read again. */
    state: unknown;
    reload: () => void;
    confirm: (options: {
        title: string;
        description?: string;
        confirmLabel?: string;
        danger?: boolean;
        alert?: boolean;
    }) => Promise<boolean>;
}) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    /** Address to name. */
    const [selected, setSelected] = useState<ReadonlyMap<string, string>>(new Map());
    const [overlay, setOverlay] = useState<Overlay | null>(null);
    const [busy, setBusy] = useState(false);
    const anchor = useRef("");
    const busyRef = useRef(false);
    const alive = useRef(true);
    /** Counts the selections dropped, so a late "select all" never brings one back. */
    const epoch = useRef(0);

    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);

    const clear = useCallback(() => {
        epoch.current += 1;
        anchor.current = "";
        setSelected(new Map());
    }, []);

    // Other filters are another list: nothing hidden is ever acted on.
    useEffect(clear, [filters, clear]);

    // The list was read again: its answer is the truth.
    useEffect(() => {
        if (!busyRef.current) setOverlay(null);
    }, [state]);

    const selecting = selected.size > 0;
    useEffect(() => {
        if (!selecting) return;
        const onKey = (event: KeyboardEvent) => {
            // An open dialog or menu takes its own Escape first.
            if (event.key === "Escape" && !event.defaultPrevented) clear();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [selecting, clear]);

    /** Picks or unpicks a row; `run` (Shift) takes everything from the last one picked. */
    function pick(mac: string, wanted: boolean, run: boolean) {
        const byMac = new Map(items.map((one) => [one.mac, one.name]));
        const from = anchor.current;
        if (!run || !from) anchor.current = mac;
        const taken = run && from ? runBetween([...byMac.keys()], from, mac) : [mac];
        setSelected((held) => {
            const next = new Map(held);
            for (const one of taken)
                if (wanted || (run && from)) next.set(one, byMac.get(one) ?? "");
                else next.delete(one);
            return next;
        });
    }

    /** Everything the filters match, on every page: the loaded rows at once, the rest behind. */
    async function selectAll() {
        const asked = epoch.current;
        setSelected(new Map(items.map((one) => [one.mac, one.name])));
        const answer = await actions
            .selectableClientsAction(routerId, {
                q: filters.q,
                network: filters.network,
                online: filters.online,
                via: filters.via,
                internet: String(filters.internet)
            })
            .catch(() => ({ error: t("errors.generic") }));
        if (asked !== epoch.current || !alive.current) return;
        if (answer.error !== undefined) toast.show({ title: answer.error });
        else setSelected(new Map(answer.items.map((one) => [one.mac, one.name])));
    }

    /** The picked devices by name, the first few, for a dialog. */
    function named(): string {
        const names = [...selected].slice(0, NAMED).map(([mac, name]) => name || mac);
        const rest = selected.size - names.length;
        return rest > 0
            ? t("devices.bulk.andMore", { names: names.join(", "), count: rest })
            : names.join(", ");
    }

    async function waitFor(job: string): Promise<{ error?: string; result?: BulkResult }> {
        while (alive.current) {
            await new Promise((done) => setTimeout(done, JOB_POLL_MS));
            const answer = await actions.bulkJobAction(job);
            if (answer.error !== undefined) return answer;
            if (answer.result) return { result: answer.result };
        }
        return {};
    }

    async function send(macs: string[], action: BulkAction) {
        const answer = await actions.bulkClientsAction({ routerId, macs, action });
        if (answer.error !== undefined) return { error: answer.error };
        return answer.job !== undefined ? waitFor(answer.job) : { result: answer.result };
    }

    /** One request for every picked device, shown at once and put back where refused. */
    async function run(action: BulkAction, shown: Omit<Overlay, "macs">) {
        if (busyRef.current || selected.size === 0) return;
        const macs = [...selected.keys()];
        busyRef.current = true;
        setBusy(true);
        setOverlay({ ...shown, macs: new Set(macs) });
        let answer = await send(macs, action).catch(() => ({ error: t("errors.generic") }));
        const filtering =
            action.type === "fixed" &&
            "result" in answer &&
            answer.result?.failed.some((one) => one.code === "filteringOff");
        if (filtering && action.type === "fixed") {
            const again = await confirm({
                title: t("applyTitle"),
                description: t("equipment.filteringAgain"),
                confirmLabel: t("apply")
            });
            if (again)
                answer = await send(macs, { ...action, allowFiltering: true }).catch(() => ({
                    error: t("errors.generic")
                }));
        }
        busyRef.current = false;
        if (!alive.current) return;
        setBusy(false);
        const result = "result" in answer ? answer.result : undefined;
        if (!result) {
            setOverlay(null);
            reload();
            if (answer.error !== undefined) await confirm({ title: answer.error, alert: true });
            return;
        }
        setOverlay({ ...shown, macs: new Set(result.done) });
        // What was refused stays picked, to try something else on it.
        setSelected(new Map(result.failed.map((one) => [one.mac, one.name])));
        reload();
        toast.show({ title: t("devices.bulk.done", { count: result.done.length }) });
        if (result.failed.length > 0) {
            const lines = result.failed.slice(0, NAMED).map((one) => {
                const reason =
                    one.code === "clientSelf"
                        ? t("devices.bulk.selfReason")
                        : t(`equipment.errors.${one.code}`);
                return `${one.name || one.mac}: ${reason}`;
            });
            const rest = result.failed.length - lines.length;
            if (rest > 0) lines.push(t("devices.bulk.more", { count: rest }));
            await confirm({
                title: t("devices.bulk.failed", { count: result.failed.length }),
                description: lines.join("\n"),
                alert: true
            });
        }
        if (result.wifiMissed)
            await confirm({
                title: t("devices.wifiMissed.title"),
                description: t(
                    action.type === "block" && !action.blocked
                        ? "devices.wifiMissed.unbanned"
                        : "devices.wifiMissed.banned"
                ),
                alert: true
            });
    }

    async function exportCsv() {
        const answer = await actions
            .exportClientsAction({ routerId, macs: [...selected.keys()] })
            .catch(() => ({ error: t("errors.generic") }));
        if (answer.error !== undefined) {
            await confirm({ title: answer.error, alert: true });
            return;
        }
        const url = URL.createObjectURL(new Blob([answer.csv], { type: "text/csv" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "devices.csv";
        link.click();
        URL.revokeObjectURL(url);
    }

    return { selected, selecting, overlay, busy, pick, clear, selectAll, named, run, exportCsv };
}
