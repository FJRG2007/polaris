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
import { WifiShareDialog, type ShareMode } from "../wifi/share-dialog";
import { PortalDialog } from "./portal-dialog";
import { Cable, DoorOpen, Pencil, Plus, Search, Trash2, Wifi } from "lucide-react";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PortGrid } from "./port-grid";
import { JoinAlertSwitch } from "./join-alert-switch";
import { ReadFailure } from "../read-failure";
import { usePlanDraft } from "./plan-draft";
import { useApplyNetworks } from "./use-apply-networks";
import { serverPortApart } from "@/lib/router/equipment/carrier";
import type { RosPort, RosRecord } from "@/lib/router/equipment/routeros";
import { isRosPortName, portRoles, rosPortEntries } from "@/lib/router/equipment/port-roles";
import {
    homeAutomationNetwork,
    blankNetwork,
    planProblem,
    readNetworkDraft,
    wifiWithoutTrunk,
    needsWifiPassword,
    MAX_NETWORKS,
    MAX_PLAN_PORTS,
    type NetworkPlan,
    type RouterNetwork
} from "@/lib/router/equipment/networks";

const NO_LINES: readonly string[] = [];

/** Whether a network of the plan has the port as its own. */
const hasOwnPort = (plan: NetworkPlan, port: string) =>
    plan.networks.some((one) => one.accessPorts.includes(port));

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
    const joins = useVpnRead(
        `router:equipment:joins:${routerId}`,
        () => actions.readJoinAlertsAction({ id: routerId }),
        t("errors.generic")
    );
    const [passwords, setPasswords] = useState<Record<string, string>>({});
    const [editing, setEditing] = useState<RouterNetwork | null>(null);
    const [portalOf, setPortalOf] = useState<RouterNetwork | null>(null);
    const [sharing, setSharing] = useState<{ network: RouterNetwork; mode: ShareMode } | null>(
        null
    );
    const [finding, setFinding] = useState(false);
    const [found, setFound] = useState<"none" | "limited" | "update" | null>(null);

    /** Where the last search saw the server, with the ports the router joins. */
    const [seen, setSeen] = useState<{ port: string; members: readonly RosRecord[] } | null>(null);

    const saved = read.data?.plan ?? null;
    const [draft, setDraft, typed, dropped] = usePlanDraft(
        `${homeAutomationOnly ? "home-networks" : "networks"}:${routerId}`,
        saved,
        readNetworkDraft,
        read.confirmed
    );
    const plan = draft ?? saved;
    const {
        apply: send,
        applying,
        notice,
        legNote,
        confirmElement
    } = useApplyNetworks({
        routerId,
        read,
        saved,
        onApplied: (applied) => {
            onApplied?.(applied);
            endDraft();
        }
    });
    async function apply(
        target: NetworkPlan | null = draft,
        typedNow: Record<string, string> = passwords,
        typedIds: readonly string[] = typed,
        ask = true
    ) {
        await send(target, typedNow, typedIds, ask);
    }
    const kept = new Set([
        ...(read.data?.passwordsKept ?? []).filter((id) => !typed.includes(id)),
        ...typed.filter((id) => passwords[id] !== undefined)
    ]);
    const shown = (plan?.networks ?? []).filter((one) => !homeAutomationOnly || one.homeAutomation);
    const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
    const needsTrunk = plan !== null && wifiWithoutTrunk(plan);
    /** Networks whose Wi-Fi password was typed before the screen was left. */
    const retype =
        dirty && draft ? draft.networks.filter((one) => needsWifiPassword(one.wifi) && !kept.has(one.id)) : [];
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

    /** The searches in flight, so one need never asks the router twice at once. */
    const searching = useRef({ trunk: false, server: false });
    /** The ports somebody unchecked by hand: never filled in again unless asked. */
    const unchecked = useRef({ trunk: false, server: false });
    const [trunkSearch, setTrunkSearch] = useState<"looking" | "none" | null>(null);
    const [trunkFound, setTrunkFound] = useState<readonly string[]>([]);
    /** The server's port nobody chose: dropped again if the plan's ports stop fitting it. */
    const filled = useRef<string | null>(null);
    /** Goes up when somebody chooses the server's port: a search started before is older. */
    const choices = useRef(0);
    const apart =
        plan !== null &&
        seen !== null &&
        serverPortApart({ ...plan, serverPort: seen.port }, seen.members);

    /** A draft thrown away or applied takes what was found for it along. */
    function endDraft() {
        setDraft(null);
        setPasswords({});
        unchecked.current = { trunk: false, server: false };
        setTrunkSearch((now) => (now === "looking" ? now : null));
        setTrunkFound([]);
        setFound(null);
        setSeen(null);
        filled.current = null;
        choices.current += 1;
    }

    /** Asks for the port the access points are behind; a port found is only proposed. */
    async function findTrunkPorts(unasked = false) {
        if (searching.current.trunk) return;
        searching.current.trunk = true;
        setTrunkSearch("looking");
        let missed = false;
        try {
            const answer = await actions.guessTrunkPortsAction(routerId);
            const now = latest.current;
            if (!now || !wifiWithoutTrunk(now)) return;
            // Found by itself, it only joins a change already being made.
            if (unasked && (!changing.current || unchecked.current.trunk)) return;
            const free =
                answer.error === undefined
                    ? answer.ports.filter((port) => !hasOwnPort(now, port))
                    : [];
            missed = free.length === 0;
            if (missed) return;
            amend((one) => ({ ...one, trunkPorts: free }));
            setTrunkFound(free);
        } catch {
            missed = true;
        } finally {
            searching.current.trunk = false;
            setTrunkSearch(missed ? "none" : null);
        }
    }

    /** Asks the router which port the server is behind; a port found is only proposed. */
    async function findServerPort(unasked = false) {
        if (searching.current.server) return;
        searching.current.server = true;
        setFinding(true);
        setFound(null);
        const before = choices.current;
        try {
            const answer = await actions.guessServerPortAction(routerId);
            const now = latest.current;
            // Nothing needs the port any more: there would be no picker to clear it with.
            if (!now?.networks.some((one) => one.polarisReach)) return;
            // Found by itself, it only joins a change already being made.
            if (unasked && (!changing.current || unchecked.current.server)) return;
            if (answer.error !== undefined) return setFound("none");
            const { port, state, members } = answer.guess;
            if (state !== "ok") return setFound(state);
            if (!port) return setFound("none");
            setSeen({ port, members });
            if (serverPortApart({ ...now, serverPort: port }, members)) return;
            // Nobody chose it, so it never clashes with a port a network has as its own.
            if (unasked && hasOwnPort(now, port)) return;
            // A port chosen while the search ran is the newer answer.
            if (choices.current !== before) return;
            filled.current = unasked ? port : null;
            amend((one) => ({ ...one, serverPort: port }));
        } catch {
            setFound("none");
        } finally {
            searching.current.server = false;
            setFinding(false);
        }
    }

    // Each search starts when its port starts being needed, and reads the plan when it answers.
    const missingTrunk = dirty && needsTrunk;
    useEffect(() => {
        if (missingTrunk && !unchecked.current.trunk) void findTrunkPorts(true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [missingTrunk]);
    const missingServer = dirty && reaching && !plan?.serverPort;
    useEffect(() => {
        if (missingServer && !unchecked.current.server) void findServerPort(true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [missingServer]);
    const misplaced = apart && dirty && plan?.serverPort === seen?.port;
    useEffect(() => {
        if (!misplaced || filled.current !== latest.current?.serverPort) return;
        filled.current = null;
        amend((one) => ({ ...one, serverPort: null }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [misplaced]);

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

    /** Saving a network in its dialog is applying it: the dialog was the confirmation. */
    function put(network: RouterNetwork, password: string | null) {
        if (!plan) return;
        const exists = plan.networks.some((one) => one.id === network.id);
        const next = {
            ...plan,
            networks: exists
                ? plan.networks.map((one) => (one.id === network.id ? network : one))
                : [...plan.networks, network]
        };
        setDraft(next, password ? network.id : undefined);
        const typedNow = password ? { ...passwords, [network.id]: password } : passwords;
        if (password) setPasswords(typedNow);
        setEditing(null);
        if (planProblem(next) === null)
            void apply(next, typedNow, password ? [...typed, network.id] : typed, false);
    }

    const trunkStatus = needsTrunk ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
            <p role="status" className="min-w-0 text-xs text-warning">
                {trunkSearch === "looking" ? (
                    t("equipment.trunkFinding")
                ) : homeAutomationOnly ? (
                    <>
                        {t("equipment.homeNeedsTrunk")}{" "}
                        <Link className="underline" href="/router/equipment">
                            {t("equipment.choosePort")}
                        </Link>
                    </>
                ) : (
                    t("equipment.needsTrunk")
                )}
            </p>
            <ui.Button
                size="sm"
                variant="outline"
                aria-disabled={trunkSearch === "looking"}
                onClick={() => void findTrunkPorts()}
            >
                <Search className="size-4" aria-hidden />
                {trunkSearch === "looking"
                    ? t("equipment.serverPortFinding")
                    : t("equipment.serverPortFind")}
            </ui.Button>
            {trunkSearch === "none" ? (
                <span className="text-xs text-muted-foreground">
                    {t("equipment.trunkNotFound")}
                </span>
            ) : null}
        </div>
    ) : plan &&
      trunkFound.length > 0 &&
      trunkFound.every((port) => plan.trunkPorts.includes(port)) ? (
        <p role="status" className="text-xs text-success">
            {t("equipment.trunkFound", { ports: trunkFound.join(", ") })}
        </p>
    ) : null;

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
                            aria-disabled={plan.networks.length >= MAX_NETWORKS}
                            onClick={() =>
                                plan.networks.length < MAX_NETWORKS &&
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
                                plan &&
                                plan.networks.length < MAX_NETWORKS &&
                                setEditing(blankNetwork(plan))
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
            {homeAutomationOnly && plan === null && !read.error ? (
                // The picker's own space while the plan is read: a label over a field.
                <div className="flex min-w-0 flex-col gap-1">
                    <ui.Skeleton className="h-4 w-40" />
                    <ui.Skeleton className="h-9 w-full" />
                </div>
            ) : null}
            {homeAutomationOnly && plan && plan.networks.length > 0 ? (
                <HomeNetworkPicker
                    networks={plan.networks}
                    onPick={(id) =>
                        setDraft({
                            ...plan,
                            networks: plan.networks.map((one) => ({
                                ...one,
                                homeAutomation: one.id === id
                            }))
                        })
                    }
                />
            ) : null}
            {homeAutomationOnly ? trunkStatus : null}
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
                            {saved?.networks.some((one) => one.id === network.id) ? (
                                <JoinAlertSwitch
                                    routerId={routerId}
                                    network={network}
                                    joins={joins}
                                />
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
                    {trunkStatus}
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
                        onToggle={(port) => {
                            const checked = plan.trunkPorts.includes(port);
                            if (checked) unchecked.current.trunk = true;
                            setDraft({
                                ...plan,
                                trunkPorts: checked
                                    ? plan.trunkPorts.filter((one) => one !== port)
                                    : [...plan.trunkPorts, port]
                            });
                        }}
                    />
                </fieldset>
            ) : null}
            {reaching && plan && homeAutomationOnly && !plan.serverPort ? (
                <p className="text-xs text-warning">
                    {t("equipment.homeServerPortMissing")}{" "}
                    <Link className="underline" href="/router/equipment">
                        {t("equipment.chooseServerPort")}
                    </Link>
                </p>
            ) : null}
            {reaching && plan && !homeAutomationOnly ? (
                <fieldset className="flex min-w-0 flex-col gap-2">
                    <legend className="text-sm font-medium">{t("equipment.serverPort")}</legend>
                    <p className="text-xs text-muted-foreground">{t("equipment.serverPortHint")}</p>
                    {apart && seen ? (
                        <p role="status" className="text-xs text-warning">
                            {t("equipment.serverPortApart", { port: seen.port })}
                        </p>
                    ) : !plan.serverPort ? (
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
                        onToggle={(port) => {
                            const checked = plan.serverPort === port;
                            choices.current += 1;
                            if (checked) unchecked.current.server = true;
                            filled.current = null;
                            setDraft({ ...plan, serverPort: checked ? null : port });
                        }}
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
            {!notice && read.data?.wifiStuck?.length ? (
                <p role="alert" className="text-sm text-danger">
                    {t("equipment.wifiStuck", { names: read.data.wifiStuck.join(", ") })}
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
                    <ui.Button size="sm" variant="ghost" onClick={endDraft}>
                        {t("discard")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        aria-disabled={
                            applying || needsTrunk || retype.length > 0 || problem !== null
                        }
                        title={
                            needsTrunk
                                ? t(
                                      homeAutomationOnly
                                          ? "equipment.homeNeedsTrunk"
                                          : "equipment.needsTrunk"
                                  )
                                : undefined
                        }
                        onClick={() =>
                            !needsTrunk && retype.length === 0 && problem === null && void apply()
                        }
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
                    onShare={
                        editing.wifi &&
                        saved?.networks.some((one) => one.id === editing.id && one.wifi) &&
                        (read.data?.passwordsKept ?? []).includes(editing.id)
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

/**
 * Which of the router's networks is the one smart home devices join.
 *
 * Only a label for Places: it changes no rule on the router. A trusted network
 * picked here is said for what it is, since its devices reach everything.
 */
function HomeNetworkPicker({
    networks,
    onPick
}: {
    networks: readonly RouterNetwork[];
    onPick: (id: string) => void;
}) {
    const t = useTranslations("router");
    const current = networks.find((one) => one.homeAutomation) ?? null;
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="home-network" className="text-sm font-medium">
                {t("equipment.homeNetworkPick")}
            </label>
            <ui.Select
                id="home-network"
                aria-label={t("equipment.homeNetworkPick")}
                value={current?.id ?? ""}
                placeholder={t("equipment.homeNetworkNone")}
                onValueChange={onPick}
                options={networks.map((one) => ({
                    value: one.id,
                    label: `${one.name} - ${t("equipment.vlanBadge", { vlan: one.vlan })} - ${t(`equipment.roles.${one.role}`)}`
                }))}
            />
            {current && current.role === "trusted" ? (
                <p role="status" className="text-xs text-warning">
                    {t("equipment.homeNetworkTrusted", { name: current.name })}
                </p>
            ) : null}
        </div>
    );
}
