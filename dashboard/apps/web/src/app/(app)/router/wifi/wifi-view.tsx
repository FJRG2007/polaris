"use client";

/**
 * The Wi-Fi networks of a MikroTik router, one row per network of its plan that
 * has Wi-Fi. A row opens the same dialog the networks panel does, and saving
 * there applies through the same path (`useApplyNetworks`).
 *
 * The frame paints at once; only the table region waits, as a skeleton, for the
 * router's plan.
 */

import type { EquipmentList } from "../first-list";
import * as reads from "../reads";
import Link from "next/link";
import * as ui from "@polaris/ui";
import { WifiTable } from "./wifi-table";
import { WifiShareDialog, type ShareMode } from "./share-dialog";
import { RadioTower } from "lucide-react";
import { WifiHoursDialog } from "./hours-dialog";
import { WifiImportDialog } from "./import-dialog";
import { downloadBytes } from "@/lib/download";
import * as rowActions from "./row-actions";
import { useConfirm } from "@/components/confirm-dialog";
import { ReadFailure } from "../read-failure";
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { NetworkDialog } from "../equipment/network-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useApplyNetworks } from "../equipment/use-apply-networks";
import { dedicatedPortEntries } from "@/lib/router/equipment/port-roles";
import { useRouterPorts } from "../equipment/use-router-ports";
import {
    blankNetwork,
    MAX_NETWORKS,
    WIFI_PER_ACCESS_POINT,
    busiestAccessPoint,
    planProblem,
    needsWifiPassword,
    withNetwork,
    wifiWithoutTrunk,
    type NetworkPlan,
    type RouterNetwork
} from "@/lib/router/equipment/networks";
import { wifiFileName, wifiFileText } from "@/lib/router/equipment/wifi-file";
import { NO_WIFI_FILTER, wifiRows, type WifiNetwork } from "@/lib/router/equipment/wifi-rows";
import {
    deleteEffects,
    duplicateNetwork,
    optimistically,
    withoutNetwork,
    withWifiEnabled,
    withWifiHours,
    type DeleteEffect,
    type RowItemId
} from "@/lib/router/equipment/wifi-row";

/** The staff screen of the portal loads when it is opened: it is never part of this table. */
const PortalDialog = lazy(() =>
    import("../equipment/portal-dialog").then((module) => ({ default: module.PortalDialog }))
);

export function WifiSection({ initial }: { initial?: EquipmentList }) {
    const t = useTranslations("router");
    const list = useVpnRead(
        "router:equipment",
        reads.listEquipmentAction,
        t("errors.generic"),
        initial
    );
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
        () => reads.readNetworkPlanAction({ id: routerId }),
        t("errors.generic")
    );
    const saved = read.data?.plan ?? null;
    const kept = read.data?.passwordsKept ?? [];
    const savedIds = useMemo(() => new Set(saved?.networks.map((one) => one.id)), [saved]);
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
    const [ask, askElement] = useConfirm();
    const toast = ui.useToast();
    /** A row change shown while the router takes it: gone again if it does not. */
    const [preview, setPreview] = useState<NetworkPlan | null>(null);
    const [changingPassword, setChangingPassword] = useState(false);
    const [importing, setImporting] = useState(false);
    const [hoursOf, setHoursOf] = useState<RouterNetwork | null>(null);
    const [portalOf, setPortalOf] = useState<RouterNetwork | null>(null);
    const { apply, applying, notice, legNote, confirmElement } = useApplyNetworks({
        routerId,
        read,
        saved,
        onApplied: () => undefined
    });
    const isKept = (id: string) => kept.includes(id) || passwords[id] !== undefined;
    const problem = pending ? planProblem(pending) : null;
    const retype = pending
        ? pending.networks
              .filter((one) => needsWifiPassword(one.wifi) && !isKept(one.id))
              .map((one) => one.name)
        : [];
    const needsTrunk = plan !== null && wifiWithoutTrunk(plan);
    const router = useRouterPorts(routerId);

    // The ports a network can still take, with what each already does.
    const editingId = editing?.id;
    const dedicated = useMemo(
        () =>
            dedicatedPortEntries(router.ports, plan, editingId, router.lines, (role) =>
                t(`equipment.portRoles.${role}`)
            ),
        [router, plan, editingId, t]
    );

    /** Applies what is pending; refused or failed, it stays pending to fix or retry. */
    async function send(next: NetworkPlan, typed: Record<string, string>) {
        if (applying || planProblem(next) !== null) return;
        if (
            next.networks.some(
                (one) =>
                    needsWifiPassword(one.wifi) &&
                    typed[one.id] === undefined &&
                    !kept.includes(one.id)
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
        const next = withNetwork(plan, network);
        const typed = password ? { ...passwords, [network.id]: password } : passwords;
        latest.current = next;
        setPending(next);
        setPasswords(typed);
        setEditing(null);
        void send(next, typed);
    }

    /** Networks from a file, applied as a saved one is: refused, they wait to be fixed or retried. */
    function bringIn(next: NetworkPlan, incoming: Record<string, string>) {
        const typed = { ...passwords, ...incoming };
        latest.current = next;
        setPending(next);
        setPasswords(typed);
        setImporting(false);
        void send(next, typed);
    }

    /** Saves networks to a file, as the router has them: an unsaved edit is not in it. */
    function saveFile(networks: readonly WifiNetwork[]) {
        if (networks.length === 0) return;
        const router = routers.find((one) => one.value === routerId)?.label ?? "";
        downloadBytes(
            new Blob([wifiFileText(networks)], { type: "application/json" }),
            wifiFileName(networks, router)
        );
        toast.show({ title: t("wifiPage.file.exported") });
    }

    const live = (id?: string) =>
        saved
            ? wifiRows(saved, "", NO_WIFI_FILTER).filter((one) => id === undefined || one.id === id)
            : [];

    function discard() {
        latest.current = null;
        setPending(null);
        setPasswords({});
    }

    function closeEditing() {
        setEditing(null);
        setChangingPassword(false);
    }

    /** One change of the saved plan, shown at once and put back if the router does not take it. */
    async function change(next: NetworkPlan): Promise<boolean> {
        const ok = await optimistically(setPreview, next, () => apply(next, {}, [], false));
        if (!ok) toast.show({ title: t("wifiPage.notChanged") });
        return ok;
    }

    async function toggle(network: WifiNetwork, on: boolean) {
        if (!saved || applying) return;
        const next = withWifiEnabled(saved, network.id, on);
        if (!on) {
            setPreview(next);
            const mine = await rowActions.callerNetworksAction(routerId);
            const through = mine.error === undefined && mine.ids.includes(network.id);
            const yes =
                !through ||
                (await ask({
                    title: t("wifiPage.offOwn.title", { name: network.wifi.ssid }),
                    description: t("wifiPage.offOwn.body"),
                    confirmLabel: t("wifiPage.offOwn.confirm"),
                    danger: true
                }));
            if (!yes) {
                setPreview(null);
                return;
            }
        }
        await change(next);
    }

    async function disconnect(network: WifiNetwork) {
        const yes = await ask({
            title: t("wifiPage.disconnect.title", { name: network.wifi.ssid }),
            description: t("wifiPage.disconnect.body"),
            confirmLabel: t("wifiPage.disconnect.confirm"),
            danger: true
        });
        if (!yes) return;
        const answer = await rowActions.disconnectWifiAction({
            routerId,
            networkId: network.id
        });
        toast.show({
            title:
                answer.error === undefined
                    ? t("wifiPage.disconnect.done", { name: network.wifi.ssid })
                    : answer.error
        });
    }

    async function remove(network: WifiNetwork) {
        if (!saved) return;
        const line = (effect: DeleteEffect) =>
            t(`wifiPage.delete.effects.${effect.kind}`, {
                ssid: network.wifi.ssid,
                vlan: network.vlan,
                cidr: network.cidr,
                count: "count" in effect ? effect.count : 0
            });
        const yes = await ask({
            title: t("wifiPage.delete.title", { name: network.wifi.ssid }),
            description: `${t("wifiPage.delete.intro")} ${deleteEffects(network).map(line).join(" ")}`,
            confirmLabel: t("wifiPage.delete.confirm"),
            danger: true
        });
        if (yes) await change(withoutNetwork(saved, network.id));
    }

    function onAction(network: WifiNetwork, id: RowItemId) {
        switch (id) {
            case "share":
            case "password":
                setSharing({ network, mode: id });
                break;
            case "edit":
                setEditing(network);
                break;
            case "changePassword":
                setChangingPassword(true);
                setEditing(network);
                break;
            case "guests": {
                // The portal as the router has it, not as an unsaved edit has it.
                const live = saved?.networks.find((one) => one.id === network.id && one.portal);
                if (live) setPortalOf(live);
                break;
            }
            case "pause":
            case "resume":
                void toggle(network, id === "resume");
                break;
            case "schedule":
                setHoursOf(network);
                break;
            case "duplicate":
                if (plan) setEditing(duplicateNetwork(plan, network));
                break;
            case "export":
                saveFile(live(network.id));
                break;
            case "disconnect":
                void disconnect(network);
                break;
            case "delete":
                void remove(network);
                break;
            case "open":
            case "devices":
                break;
        }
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
                    plan={preview ?? plan}
                    routers={routers}
                    routerId={routerId}
                    onRouter={onRouter}
                    onOpen={setEditing}
                    onAdd={add}
                    onImport={() => setImporting(true)}
                    onExport={() => saveFile(live())}
                    onToggle={(network, on) => void toggle(network, on)}
                    onAction={onAction}
                    busy={applying || preview !== null}
                    kept={kept}
                    saved={savedIds}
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
                    changingPassword={changingPassword}
                    onClose={closeEditing}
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
            {importing && plan ? (
                <WifiImportDialog
                    plan={plan}
                    busy={applying}
                    onImport={bringIn}
                    onClose={() => setImporting(false)}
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
            {hoursOf?.wifi ? (
                <WifiHoursDialog
                    name={hoursOf.wifi.ssid}
                    initial={hoursOf.wifi.hours}
                    busy={applying}
                    onClose={() => setHoursOf(null)}
                    onSave={(hours) => {
                        if (!saved) return;
                        void change(withWifiHours(saved, hoursOf.id, hours)).then(
                            (ok) => ok && setHoursOf(null)
                        );
                    }}
                />
            ) : null}
            {portalOf?.portal ? (
                <Suspense fallback={null}>
                    <PortalDialog
                        routerId={routerId}
                        networkId={portalOf.id}
                        networkName={portalOf.name}
                        mode={portalOf.portal.mode}
                        onClose={() => setPortalOf(null)}
                    />
                </Suspense>
            ) : null}
            {confirmElement}
            {askElement}
        </section>
    );
}
