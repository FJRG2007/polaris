"use client";

/**
 * A MikroTik router's networks, each on its VLAN with its Wi-Fi, edited as a
 * draft and applied together. Applying starts the router's own two-minute undo
 * first, so a change that cuts Polaris off puts itself back.
 */

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { NetworkDialog } from "./network-dialog";
import { PortalDialog } from "./portal-dialog";
import { useConfirm } from "@/components/confirm-dialog";
import { Cable, DoorOpen, Pencil, Plus, Search, Trash2, Wifi } from "lucide-react";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { suggestCidr, firstHost } from "@/lib/vpn/networks";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ROLLBACK_SECONDS } from "@/lib/router/equipment/reconcile";
import { PortGrid } from "./port-grid";
import { ReadFailure } from "../read-failure";
import { usePlanDraft } from "./plan-draft";
import type { RosPort } from "@/lib/router/equipment/routeros";
import { isRosPortName, portRoles, rosPortEntries } from "@/lib/router/equipment/port-roles";
import type { LegOutcome } from "@/lib/router/equipment/leg-service";
import {
    homeAutomationNetwork,
    LEASE_MINUTES,
    planProblem,
    needsVlanFiltering,
    readNetworkDraft,
    newNetworkId,
    wifiWithoutTrunk,
    MAX_NETWORKS,
    MAX_PLAN_PORTS,
    type NetworkPlan,
    type RouterNetwork
} from "@/lib/router/equipment/networks";

const NO_LINES: readonly string[] = [];

export function NetworksPanel({
    routerId,
    ports,
    board,
    lines = NO_LINES,
    onApplied,
    homeAutomationOnly = false
}: {
    routerId: string;
    ports: readonly RosPort[];
    /** The router's board name, so the port pickers follow its front panel. */
    board?: string;
    /** The ports that carry the internet, so the pickers do not call them free. */
    lines?: readonly string[];
    onApplied?: (plan: NetworkPlan) => void;
    /** Places' view: only the home automation network, nothing else of the router's. */
    homeAutomationOnly?: boolean;
}) {
    const t = useTranslations("router");
    const read = useVpnRead(
        `router:equipment:networks:${routerId}`,
        () => actions.readNetworkPlanAction({ id: routerId }),
        t("errors.generic")
    );
    const [confirm, confirmElement] = useConfirm();
    const [passwords, setPasswords] = useState<Record<string, string>>({});
    const [editing, setEditing] = useState<RouterNetwork | null>(null);
    const [portalOf, setPortalOf] = useState<RouterNetwork | null>(null);
    const [applying, setApplying] = useState(false);
    const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
    const [legNote, setLegNote] = useState<{
        state: Exclude<LegOutcome, "none" | "applied">;
        names: string;
    } | null>(null);
    const [finding, setFinding] = useState(false);
    const [found, setFound] = useState<"none" | "limited" | "update" | null>(null);

    const saved = read.data?.plan ?? null;
    const [draft, setDraft, typed, dropped] = usePlanDraft(
        `${homeAutomationOnly ? "home-networks" : "networks"}:${routerId}`,
        saved,
        readNetworkDraft,
        read.confirmed
    );
    const plan = draft ?? saved;
    const kept = new Set([
        ...(read.data?.passwordsKept ?? []).filter((id) => !typed.includes(id)),
        ...typed.filter((id) => passwords[id] !== undefined)
    ]);
    const shown = (plan?.networks ?? []).filter((one) => !homeAutomationOnly || one.homeAutomation);
    const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
    const needsTrunk = plan !== null && wifiWithoutTrunk(plan);
    const noTrunk = plan !== null && plan.trunkPorts.length === 0;
    /** Networks whose Wi-Fi password was typed before the screen was left. */
    const retype =
        dirty && draft ? draft.networks.filter((one) => one.wifi && !kept.has(one.id)) : [];
    const savedText = new Map(saved?.networks.map((one) => [one.id, JSON.stringify(one)]));
    const waiting = (network: RouterNetwork) =>
        dirty && savedText.get(network.id) !== JSON.stringify(network);
    const problem = dirty && draft ? planProblem(draft) : null;
    const reaching = plan !== null && plan.networks.some((one) => one.polarisReach);

    // What is on screen by the time a port search answers, not when it was asked.
    const latest = useRef(plan);
    latest.current = plan;
    const changing = useRef(dirty);
    changing.current = dirty;
    function amend(change: (now: NetworkPlan) => NetworkPlan) {
        if (!latest.current) return;
        latest.current = change(latest.current);
        setDraft(latest.current);
    }

    /** Each port is looked for once, the first time a network needs it. */
    const looked = useRef({ trunk: false, server: false });
    const [trunkSearch, setTrunkSearch] = useState<"looking" | "done" | null>(null);
    const [trunkFound, setTrunkFound] = useState<readonly string[]>([]);

    async function findTrunkPorts() {
        setTrunkSearch("looking");
        try {
            const answer = await actions.guessTrunkPortsAction(routerId);
            const now = latest.current;
            if (answer.error !== undefined || !now || !wifiWithoutTrunk(now)) return;
            const taken = new Set(now.networks.flatMap((one) => one.accessPorts));
            const free = answer.ports.filter((port) => !taken.has(port));
            if (free.length === 0) return;
            amend((one) => ({ ...one, trunkPorts: free }));
            setTrunkFound(free);
        } catch {
            // Not found: the screen already asks for the port to be checked by hand.
        } finally {
            setTrunkSearch("done");
        }
    }

    /** Asks the router which port the server is behind; a port found is only proposed. */
    async function findServerPort(unasked = false) {
        if (finding) return;
        setFinding(true);
        setFound(null);
        try {
            const answer = await actions.guessServerPortAction(routerId);
            // Found by itself, it only joins a change already being made.
            if (unasked && !changing.current) return;
            if (answer.error !== undefined) return setFound("none");
            const { port, state } = answer.guess;
            if (state !== "ok") return setFound(state);
            if (port) amend((one) => ({ ...one, serverPort: one.serverPort ?? port }));
            else setFound("none");
        } catch {
            setFound("none");
        } finally {
            setFinding(false);
        }
    }
    const needsServer = dirty && reaching && !plan?.serverPort;
    useEffect(() => {
        if (homeAutomationOnly) return;
        if (needsTrunk && !looked.current.trunk) {
            looked.current.trunk = true;
            void findTrunkPorts();
        }
        if (needsServer && !looked.current.server) {
            looked.current.server = true;
            void findServerPort(true);
        }
        // The searches read the plan when they answer, so only the need starts them.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [needsTrunk, needsServer, homeAutomationOnly]);

    const trunked = plan?.trunkPorts;
    const networks = plan?.networks;
    const serverPort = plan?.serverPort ?? null;
    const trunksFull = (trunked?.length ?? 0) >= MAX_PLAN_PORTS;
    const badName = (name: string) =>
        isRosPortName(name) ? null : t("equipment.portNameUnusable");
    const serverPicked = useMemo(() => (serverPort ? [serverPort] : []), [serverPort]);
    const asTrunk = useMemo(
        () => ({ role: "trunk" as const, vlans: (networks ?? []).map((one) => one.vlan) }),
        [networks]
    );
    // What each port does in the draft, leaving out what the picker itself is choosing.
    const trunkUses = useMemo(
        () => portRoles({ trunkPorts: [], serverPort, networks: networks ?? [] }, lines),
        [networks, serverPort, lines]
    );
    const serverUses = useMemo(
        () =>
            portRoles(
                { trunkPorts: trunked ?? [], serverPort: null, networks: networks ?? [] },
                lines
            ),
        [networks, trunked, lines]
    );
    const editingId = editing?.id;
    // The ports a network can still take, with what each already does.
    const dedicated = useMemo(() => {
        const trunk = new Set(trunked ?? []);
        const others = (networks ?? []).filter((one) => one.id !== editingId);
        return rosPortEntries(
            ports.filter(
                (port) => !port.disabled && !trunk.has(port.name) && isRosPortName(port.name)
            ),
            portRoles({ trunkPorts: [], serverPort, networks: others }, lines),
            (role) => t(`equipment.portRoles.${role}`)
        );
    }, [ports, trunked, networks, serverPort, lines, editingId, t]);

    function blank(): RouterNetwork {
        const taken = plan?.networks ?? [];
        const cidr = suggestCidr(taken.map((one) => one.cidr));
        let vlan = 10;
        while (taken.some((one) => one.vlan === vlan)) vlan += 10;
        return {
            id: newNetworkId(),
            name: "",
            vlan,
            cidr,
            gateway: firstHost(cidr),
            dhcp: true,
            role: "trusted",
            internet: true,
            accessPorts: [],
            wifi: null,
            homeAutomation: false,
            polarisReach: false,
            polarisAddress: null,
            portal: null,
            pool: null,
            leaseMinutes: LEASE_MINUTES.default,
            dnsServers: [],
            domain: "",
            ntpServer: "",
            reservations: []
        };
    }

    function put(network: RouterNetwork, password: string | null) {
        if (!plan) return;
        const exists = plan.networks.some((one) => one.id === network.id);
        setDraft(
            {
                ...plan,
                networks: exists
                    ? plan.networks.map((one) => (one.id === network.id ? network : one))
                    : [...plan.networks, network]
            },
            password ? network.id : undefined
        );
        if (password) setPasswords((now) => ({ ...now, [network.id]: password }));
        setEditing(null);
    }

    async function apply() {
        if (!draft || applying || needsTrunk || retype.length > 0) return;
        const yes = await confirm({
            title: t("applyTitle"),
            description: [
                // Said only for the first port of its own: the bridge filters from then on.
                needsVlanFiltering(draft) && !(saved && needsVlanFiltering(saved))
                    ? t("equipment.applyFilters")
                    : "",
                t("equipment.applyBody", { seconds: ROLLBACK_SECONDS })
            ]
                .filter(Boolean)
                .join(" "),
            confirmLabel: t("apply")
        });
        if (!yes) return;
        setApplying(true);
        setNotice(null);
        try {
            const answer = await actions.applyNetworkPlanAction({
                routerId,
                plan: draft,
                wifiPasswords: Object.fromEntries(
                    Object.entries(passwords).filter(([id]) => typed.includes(id))
                )
            });
            if (answer.error !== undefined) {
                setNotice({ tone: "danger", text: answer.error });
                return;
            }
            read.set({ plan: answer.result.plan, passwordsKept: [...kept] });
            onApplied?.(answer.result.plan);
            setDraft(null);
            setPasswords({});
            const legs = answer.result.legs;
            setLegNote(
                legs.state === "none" || legs.state === "applied"
                    ? null
                    : { state: legs.state, names: legs.detail }
            );
            setNotice(
                answer.result.wifiPending
                    ? { tone: "danger", text: t("equipment.wifiPending") }
                    : answer.result.wifiFailed.length
                      ? {
                            tone: "danger",
                            text: t("equipment.wifiFailed", {
                                names: answer.result.wifiFailed.join(", ")
                            })
                        }
                      : { tone: "success", text: t("equipment.applied") }
            );
        } catch {
            setNotice({ tone: "danger", text: t("errors.generic") });
        } finally {
            setApplying(false);
        }
    }

    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium">
                    {homeAutomationOnly ? t("equipment.homeAutomationName") : t("networks")}
                </h3>
                <div className="ms-auto flex flex-wrap gap-2">
                    {plan && !plan.networks.some((one) => one.homeAutomation) ? (
                        <ui.Button
                            size="sm"
                            variant="outline"
                            aria-disabled={
                                plan.networks.length >= MAX_NETWORKS ||
                                (homeAutomationOnly && noTrunk)
                            }
                            onClick={() =>
                                plan.networks.length < MAX_NETWORKS &&
                                !(homeAutomationOnly && noTrunk) &&
                                setEditing(
                                    homeAutomationNetwork(plan, t("equipment.homeAutomationName"))
                                )
                            }
                        >
                            <Wifi className="size-4" aria-hidden />
                            {t("equipment.addHomeAutomation")}
                        </ui.Button>
                    ) : null}
                    {homeAutomationOnly ? null : (
                        <ui.Button
                            size="sm"
                            variant="outline"
                            aria-disabled={!plan || plan.networks.length >= MAX_NETWORKS}
                            onClick={() =>
                                plan && plan.networks.length < MAX_NETWORKS && setEditing(blank())
                            }
                        >
                            <Plus className="size-4" aria-hidden />
                            {t("addNetwork")}
                        </ui.Button>
                    )}
                </div>
            </div>
            <p className="text-xs text-muted-foreground">
                {homeAutomationOnly
                    ? t("equipment.homeAutomationHint")
                    : t("equipment.networksHint")}
            </p>
            {homeAutomationOnly && noTrunk ? (
                <p className="text-sm text-warning">
                    {t("equipment.homeNeedsTrunk")}{" "}
                    <Link className="underline" href="/router/equipment">
                        {t("equipment.choosePort")}
                    </Link>
                </p>
            ) : null}
            <ReadFailure error={read.error} onRetry={read.reload} />
            {plan === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-16 w-full" />
                )
            ) : shown.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("noNetworks")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                    {shown.map((network) => (
                        <li
                            key={network.id}
                            className="flex min-w-0 flex-wrap items-center gap-2 p-2 text-sm"
                        >
                            <button
                                type="button"
                                className="min-w-0 truncate rounded-sm text-start font-medium hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                                title={network.name}
                                onClick={() => setEditing(network)}
                            >
                                {network.name}
                            </button>
                            {waiting(network) ? (
                                <ui.Badge variant="warning">{t("equipment.notApplied")}</ui.Badge>
                            ) : null}
                            <ui.Badge>{t("equipment.vlanBadge", { vlan: network.vlan })}</ui.Badge>
                            <span className="font-mono text-xs text-muted-foreground">
                                {network.cidr}
                            </span>
                            <ui.Badge variant={network.role === "trusted" ? "neutral" : "warning"}>
                                {t(`equipment.roles.${network.role}`)}
                            </ui.Badge>
                            {network.wifi ? (
                                <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                                    <Wifi className="size-3.5 shrink-0" aria-hidden />
                                    <span className="truncate" title={network.wifi.ssid}>
                                        {network.wifi.ssid}
                                    </span>
                                </span>
                            ) : null}
                            {!network.internet ? <ui.Badge>{t("noInternet")}</ui.Badge> : null}
                            {network.portal ? (
                                <ui.Badge variant="primary">{t("portal.badge")}</ui.Badge>
                            ) : null}
                            <div className="ms-auto flex shrink-0 flex-wrap gap-1">
                                {network.portal ? (
                                    <ui.Button
                                        variant="ghost"
                                        size="sm"
                                        aria-disabled={
                                            !saved?.networks.some(
                                                (one) => one.id === network.id && one.portal
                                            )
                                        }
                                        onClick={() => {
                                            const live = saved?.networks.find(
                                                (one) => one.id === network.id && one.portal
                                            );
                                            if (live) setPortalOf(live);
                                        }}
                                    >
                                        <DoorOpen aria-hidden />
                                        {t("portal.manage")}
                                    </ui.Button>
                                ) : null}
                                <ui.Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("edit")}
                                    title={t("edit")}
                                    onClick={() => setEditing(network)}
                                >
                                    <Pencil className="size-4" aria-hidden />
                                </ui.Button>
                                <ui.Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("remove")}
                                    title={t("remove")}
                                    onClick={() =>
                                        setDraft({
                                            ...plan,
                                            networks: plan.networks.filter(
                                                (one) => one.id !== network.id
                                            )
                                        })
                                    }
                                >
                                    <Trash2 className="size-4" aria-hidden />
                                </ui.Button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {plan && !homeAutomationOnly ? (
                <fieldset className="flex min-w-0 flex-col gap-2">
                    <legend className="text-sm font-medium">{t("equipment.trunkPorts")}</legend>
                    <p className="text-xs text-muted-foreground">{t("equipment.trunkPortsHint")}</p>
                    {needsTrunk ? (
                        <p role="status" className="text-xs text-warning">
                            {trunkSearch === "looking"
                                ? t("equipment.trunkFinding")
                                : t("equipment.needsTrunk")}
                        </p>
                    ) : trunkFound.length > 0 &&
                      trunkFound.every((port) => plan.trunkPorts.includes(port)) ? (
                        <p role="status" className="text-xs text-success">
                            {t("equipment.trunkFound", { ports: trunkFound.join(", ") })}
                        </p>
                    ) : null}
                    {trunksFull ? (
                        <p className="text-xs text-warning">
                            {t("equipment.portsFull", { count: MAX_PLAN_PORTS })}
                        </p>
                    ) : null}
                    <PortGrid
                        ports={ports}
                        board={board}
                        roles={trunkUses.roles}
                        vlans={trunkUses.vlans}
                        pickedUse={asTrunk}
                        refusalOf={(name) =>
                            trunksFull
                                ? t("equipment.portsFull", { count: MAX_PLAN_PORTS })
                                : badName(name)
                        }
                        label={t("equipment.trunkPorts")}
                        selected={plan.trunkPorts}
                        onToggle={(port) =>
                            setDraft({
                                ...plan,
                                trunkPorts: plan.trunkPorts.includes(port)
                                    ? plan.trunkPorts.filter((one) => one !== port)
                                    : [...plan.trunkPorts, port]
                            })
                        }
                    />
                </fieldset>
            ) : null}
            {reaching && plan ? (
                <fieldset className="flex min-w-0 flex-col gap-2">
                    <legend className="text-sm font-medium">{t("equipment.serverPort")}</legend>
                    <p className="text-xs text-muted-foreground">{t("equipment.serverPortHint")}</p>
                    {!plan.serverPort ? (
                        <p className="text-xs text-warning">{t("equipment.serverPortMissing")}</p>
                    ) : null}
                    <PortGrid
                        ports={ports}
                        board={board}
                        label={t("equipment.serverPort")}
                        roles={serverUses.roles}
                        vlans={serverUses.vlans}
                        pickedUse={null}
                        refusalOf={badName}
                        selected={serverPicked}
                        onToggle={(port) =>
                            setDraft({
                                ...plan,
                                serverPort: plan.serverPort === port ? null : port
                            })
                        }
                    />
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <ui.Button
                            size="sm"
                            variant="outline"
                            aria-disabled={finding}
                            onClick={() => void findServerPort()}
                        >
                            <Search className="size-4" aria-hidden />
                            {finding
                                ? t("equipment.serverPortFinding")
                                : t("equipment.serverPortFind")}
                        </ui.Button>
                        {found ? (
                            <span className="text-xs text-muted-foreground">
                                {t(`equipment.serverPortFound.${found}`)}
                            </span>
                        ) : null}
                    </div>
                </fieldset>
            ) : null}
            {legNote ? (
                <p role="status" className="flex min-w-0 items-start gap-1.5 text-sm text-warning">
                    <Cable className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span className="min-w-0">
                        {t(`equipment.legStates.${legNote.state}`, { names: legNote.names })}{" "}
                        {legNote.state === "update" ? (
                            <Link className="underline" href="/admin/updates">
                                {t("equipment.legUpdate")}
                            </Link>
                        ) : null}
                    </span>
                </p>
            ) : null}
            {dropped ? (
                <p role="status" className="text-sm text-muted-foreground">
                    {t("equipment.draftDropped")}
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
                    {t("equipment.wifiRetype", {
                        names: retype.map((one) => one.name).join(", ")
                    })}
                </p>
            ) : null}
            {dirty ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">{t("unsaved")}</span>
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        onClick={() => (setDraft(null), setPasswords({}))}
                    >
                        {t("discard")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        aria-disabled={
                            applying || needsTrunk || retype.length > 0 || problem !== null
                        }
                        title={needsTrunk ? t("equipment.needsTrunk") : undefined}
                        onClick={() => !needsTrunk && problem === null && void apply()}
                    >
                        {applying ? t("applying") : t("apply")}
                    </ui.Button>
                </div>
            ) : null}
            {editing ? (
                <NetworkDialog
                    initial={editing}
                    ports={dedicated}
                    passwordKept={kept.has(editing.id)}
                    onClose={() => setEditing(null)}
                    onSave={put}
                />
            ) : null}
            {portalOf?.portal ? (
                <PortalDialog
                    routerId={routerId}
                    networkId={portalOf.id}
                    networkName={portalOf.name}
                    mode={portalOf.portal.mode}
                    onClose={() => setPortalOf(null)}
                />
            ) : null}
            {confirmElement}
        </section>
    );
}
