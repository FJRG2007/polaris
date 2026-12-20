"use client";

/**
 * The Wi-Fi networks of a MikroTik router, one row per network of its plan that
 * has Wi-Fi. A row opens the same dialog the networks panel does, and saving
 * there applies through the same path (`useApplyNetworks`).
 *
 * The frame paints at once; only the table region waits, as a skeleton, for the
 * router's plan.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { WifiTable } from "./wifi-table";
import { WifiShareDialog, type ShareMode } from "./share-dialog";
import { RadioTower } from "lucide-react";
import { ReadFailure } from "../read-failure";
import * as equipment from "../equipment/actions";
import { useEffect, useMemo, useRef, useState } from "react";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { NetworkDialog } from "../equipment/network-dialog";
import type { RosPort } from "@/lib/router/equipment/routeros";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useApplyNetworks } from "../equipment/use-apply-networks";
import type { EquipmentReading } from "@/lib/router/equipment/service";
import { isRosPortName, portRoles, rosPortEntries } from "@/lib/router/equipment/port-roles";
import {
    blankNetwork,
    MAX_NETWORKS,
    WIFI_PER_ACCESS_POINT,
    busiestAccessPoint,
    planProblem,
    needsWifiPassword,
    wifiWithoutTrunk,
    type NetworkPlan,
    type RouterNetwork
} from "@/lib/router/equipment/networks";

const NO_PORTS: readonly RosPort[] = [];
const NO_LINES: readonly string[] = [];

export function WifiSection() {
    const t = useTranslations("router");
    const list = useVpnRead("router:equipment", equipment.listEquipmentAction, t("errors.generic"));
    const routers = useMemo(
        () => (list.data?.items ?? []).filter((one) => one.kind === "routeros"),
        [list.data]
    );
    const [chosen, setChosen] = useState("");
    const routerId = routers.find((one) => one.id === chosen)?.id ?? routers[0]?.id ?? null;

    if (list.error !== null && list.data === null)
        return <ReadFailure error={list.error} onRetry={list.reload} />;
    if (list.data === null) return <ui.Skeleton className="h-40 w-full" />;
    if (routerId === null)
        return (
            <ui.EmptyState
                icon={<RadioTower className="size-5" aria-hidden />}
                title={t("wifiPage.noRouter")}
                description={t("wifiPage.noRouterBody")}
                action={
                    <ui.Button size="sm" asChild>
                        <Link href="/router/equipment">{t("devices.goEquipment")}</Link>
                    </ui.Button>
                }
            />
        );
    return (
        <WifiNetworks
            key={routerId}
            routerId={routerId}
            routers={routers.map((one) => ({ value: one.id, label: one.name }))}
            onRouter={setChosen}
        />
    );
}

/** The router's front panel and internet lines, for the dialog's port choices. */
function useRouterPorts(routerId: string) {
    const t = useTranslations("router");
    const wan = useVpnRead(
        `router:equipment:wan:${routerId}`,
        () => equipment.readWanPlanAction({ id: routerId }),
        t("errors.generic")
    );
    const [reading, setReading] = useState<EquipmentReading | null>(null);
    useEffect(() => {
        let current = true;
        void (async () => {
            try {
                const response = await fetch(
                    `/api/router/equipment/${encodeURIComponent(routerId)}`,
                    { cache: "no-store" }
                );
                const answer = (await response.json()) as { reading?: EquipmentReading };
                if (current && answer.reading) setReading(answer.reading);
            } catch {
                // Without the front panel the dialog offers no dedicated ports; the rest works.
            }
        })();
        return () => {
            current = false;
        };
    }, [routerId]);
    const ros = reading?.ok && reading.reading.kind === "routeros" ? reading.reading.status : null;
    const wanLines = wan.data?.wan.lines;
    return useMemo(
        () =>
            ros
                ? {
                      ports: ros.ports,
                      lines: [
                          ...[...ros.wans, ...(wanLines ?? [])].map((one) => one.interface),
                          ...ros.wanPorts
                      ]
                  }
                : { ports: NO_PORTS, lines: NO_LINES },
        [ros, wanLines]
    );
}

function WifiNetworks({
    routerId,
    routers,
    onRouter
}: {
    routerId: string;
    routers: readonly { value: string; label: string }[];
    onRouter: (id: string) => void;
}) {
    const t = useTranslations("router");
    const read = useVpnRead(
        `router:equipment:networks:${routerId}`,
        () => equipment.readNetworkPlanAction({ id: routerId }),
        t("errors.generic")
    );
    const saved = read.data?.plan ?? null;
    const kept = read.data?.passwordsKept ?? [];
    const [editing, setEditing] = useState<RouterNetwork | null>(null);
    const [sharing, setSharing] = useState<{ network: RouterNetwork; mode: ShareMode } | null>(
        null
    );
    /** A saved edit the router has not taken yet, with the Wi-Fi passwords typed for it. */
    const [pending, setPending] = useState<NetworkPlan | null>(null);
    const [passwords, setPasswords] = useState<Record<string, string>>({});
    const latest = useRef(pending);
    latest.current = pending;
    const plan = pending ?? saved;
    const { apply, applying, notice, legNote, confirmElement } = useApplyNetworks({
        routerId,
        read,
        saved,
        onApplied: () => undefined
    });
    const isKept = (id: string) => kept.includes(id) || passwords[id] !== undefined;
    const problem = pending ? planProblem(pending) : null;
    const retype = pending
        ? pending.networks.filter((one) => needsWifiPassword(one.wifi) && !isKept(one.id)).map((one) => one.name)
        : [];
    const needsTrunk = plan !== null && wifiWithoutTrunk(plan);
    const router = useRouterPorts(routerId);

    // The ports a network can still take, with what each already does.
    const editingId = editing?.id;
    const dedicated = useMemo(() => {
        const trunk = new Set(plan?.trunkPorts ?? []);
        const others = (plan?.networks ?? []).filter((one) => one.id !== editingId);
        return rosPortEntries(
            router.ports.filter(
                (port) => !port.disabled && !trunk.has(port.name) && isRosPortName(port.name)
            ),
            portRoles(
                { trunkPorts: [], serverPort: plan?.serverPort ?? null, networks: others },
                router.lines
            ),
            (role) => t(`equipment.portRoles.${role}`)
        );
    }, [router, plan, editingId, t]);

    /** Applies what is pending; refused or failed, it stays pending to fix or retry. */
    async function send(next: NetworkPlan, typed: Record<string, string>) {
        if (applying || planProblem(next) !== null) return;
        if (
            next.networks.some(
                (one) => needsWifiPassword(one.wifi) && typed[one.id] === undefined && !kept.includes(one.id)
            )
        )
            return;
        if (!(await apply(next, typed, Object.keys(typed), false))) return;
        if (latest.current !== next) return;
        setPending(null);
        setPasswords({});
    }

    /** Saving a network in its dialog is applying it, as the networks panel does. */
    function put(network: RouterNetwork, password: string | null) {
        if (!plan) return;
        const exists = plan.networks.some((one) => one.id === network.id);
        const next: NetworkPlan = {
            ...plan,
            networks: exists
                ? plan.networks.map((one) => (one.id === network.id ? network : one))
                : [...plan.networks, network]
        };
        const typed = password ? { ...passwords, [network.id]: password } : passwords;
        latest.current = next;
        setPending(next);
        setPasswords(typed);
        setEditing(null);
        void send(next, typed);
    }

    function discard() {
        latest.current = null;
        setPending(null);
        setPasswords({});
    }

    const full = plan !== null && plan.networks.length >= MAX_NETWORKS;
    const busiest = plan ? busiestAccessPoint(plan) : 0;
    const add = () => {
        if (plan && !full) setEditing(blankNetwork(plan, true));
    };

    return (
        <section className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-muted-foreground">{t("wifiPage.intro")}</p>
            <ReadFailure error={read.error} onRetry={read.reload} />
            {plan === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-40 w-full" />
                )
            ) : (
                <WifiTable
                    plan={plan}
                    routers={routers}
                    routerId={routerId}
                    onRouter={onRouter}
                    onOpen={setEditing}
                    onAdd={add}
                    onShare={(network, mode) => setSharing({ network, mode })}
                    kept={kept}
                    full={full}
                />
            )}
            {needsTrunk ? (
                <p role="status" className="min-w-0 text-sm text-warning">
                    {t("wifiPage.needsTrunk")}{" "}
                    <Link className="underline" href="/router/equipment">
                        {t("equipment.choosePort")}
                    </Link>
                </p>
            ) : null}
            {busiest > WIFI_PER_ACCESS_POINT ? (
                <p role="status" className="min-w-0 text-sm text-warning">
                    {t("wifiPage.perAccessPoint", { count: busiest, max: WIFI_PER_ACCESS_POINT })}
                </p>
            ) : null}
            {applying ? <p className="text-xs text-muted-foreground">{t("applying")}</p> : null}
            {legNote ? (
                <p role="status" className="text-sm text-warning">
                    {t(`equipment.legStates.${legNote.state}`, { names: legNote.names })}
                </p>
            ) : null}
            {notice ? (
                <p
                    role="status"
                    className={ui.cn(
                        "text-sm",
                        notice.tone === "danger" ? "text-danger" : "text-success"
                    )}
                >
                    {notice.text}
                </p>
            ) : null}
            {problem ? (
                <p role="alert" className="text-sm text-danger">
                    {t(`equipment.planProblems.${problem.code}`, { name: problem.name })}
                </p>
            ) : null}
            {retype.length > 0 ? (
                <p role="alert" className="text-sm text-warning">
                    {t("equipment.wifiRetype", { names: retype.join(", ") })}
                </p>
            ) : null}
            {pending ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="min-w-0 text-xs text-muted-foreground">{t("unsaved")}</span>
                    <ui.Button size="sm" variant="ghost" onClick={discard}>
                        {t("discard")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        aria-disabled={applying || problem !== null || retype.length > 0}
                        onClick={() => void send(pending, passwords)}
                    >
                        {applying ? t("applying") : t("apply")}
                    </ui.Button>
                </div>
            ) : null}
            {editing ? (
                <NetworkDialog
                    initial={editing}
                    ports={dedicated}
                    passwordKept={isKept(editing.id)}
                    onClose={() => setEditing(null)}
                    onSave={put}
                    onShare={
                        kept.includes(editing.id) && editing.wifi
                            ? (mode) => {
                                  setSharing({ network: editing, mode });
                                  setEditing(null);
                              }
                            : undefined
                    }
                />
            ) : null}
            {sharing ? (
                <WifiShareDialog
                    routerId={routerId}
                    networkId={sharing.network.id}
                    name={sharing.network.wifi?.ssid ?? sharing.network.name}
                    mode={sharing.mode}
                    onClose={() => setSharing(null)}
                />
            ) : null}
            {confirmElement}
        </section>
    );
}
