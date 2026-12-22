"use client";

/**
 * A router's network, added or edited on a page of its own (/router/networks/[id],
 * "new" for a network not made yet).
 *
 * The fields are the ones the dialog had (`NetworkForm`); what changes is where they
 * live. Saving is still applying: the change goes into the same kept draft the
 * networks panel uses, then through the same apply path with its router-side undo,
 * so a draft started here is found there and the other way round. A change that
 * cannot be applied yet (a clash with another network, a Wi-Fi password to type
 * again) is left in that draft and the reader is taken back to the panel, which says
 * so.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { ArrowLeft } from "lucide-react";
import { useRouter } from "next/navigation";
import { ReadFailure } from "../read-failure";
import * as actions from "../equipment/actions";
import { useEffect, useMemo, useState } from "react";
import { useLeaveWarning } from "@/components/use-leave-warning";
import { NetworkAccess } from "./access/network-access";
import { TimedAccess } from "./access/timed-access";
import { usePlanDraft } from "../equipment/plan-draft";
import { NetworkForm } from "../equipment/network-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useRouterPorts } from "../equipment/use-router-ports";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useApplyNetworks } from "../equipment/use-apply-networks";
import { WifiShareDialog, type ShareMode } from "../wifi/share-dialog";
import { dedicatedPortEntries } from "@/lib/router/equipment/port-roles";
import {
    blankNetwork,
    homeAutomationNetwork,
    MAX_NETWORKS,
    planProblem,
    readNetworkDraft,
    withNetwork,
    type RouterNetwork
} from "@/lib/router/equipment/networks";

export function NetworkPage({
    routerId,
    networkId,
    kindHome,
    homeView,
    backTo
}: {
    routerId: string;
    /** The network's id, or "new". */
    networkId: string;
    /** A new network is the home automation one. */
    kindHome: boolean;
    /** Opened from Places, which keeps its own draft of the plan. */
    homeView: boolean;
    /** Where the page returns to when it ends. */
    backTo: string;
}) {
    const t = useTranslations("router");
    const router = useRouter();
    const toast = ui.useToast();
    const creating = networkId === "new";
    const read = useVpnRead(
        `router:equipment:networks:${routerId}`,
        () => actions.readNetworkPlanAction({ id: routerId }),
        t("errors.generic")
    );
    const saved = read.data?.plan ?? null;
    const [draft, setDraft, typed] = usePlanDraft(
        `${homeView ? "home-networks" : "networks"}:${routerId}`,
        saved,
        readNetworkDraft,
        read.confirmed
    );
    const plan = draft ?? saved;
    const [passwords, setPasswords] = useState<Record<string, string>>({});
    const [sharing, setSharing] = useState<{ network: RouterNetwork; mode: ShareMode } | null>(
        null
    );
    const [dirty, setDirty] = useState(false);
    const [saving, setSaving] = useState(false);
    const [done, setDone] = useState(false);
    // The form starts from the draft kept for this router, so it opens one step after
    // the plan is known: once the draft has been looked for.
    const [ready, setReady] = useState(false);
    const [fresh, setFresh] = useState<RouterNetwork | null>(null);
    const planKnown = plan !== null;
    useEffect(() => {
        if (planKnown) setReady(true);
    }, [planKnown]);
    useEffect(() => {
        if (!creating || !ready || fresh || !plan || plan.networks.length >= MAX_NETWORKS) return;
        setFresh(
            kindHome
                ? homeAutomationNetwork(plan, t("equipment.homeAutomationName"))
                : blankNetwork(plan)
        );
    }, [creating, ready, fresh, plan, kindHome, t]);

    const { apply, applying, notice, legNote, confirmElement } = useApplyNetworks({
        routerId,
        read,
        saved,
        onApplied: () => {
            setDraft(null);
            setPasswords({});
        }
    });
    const [confirmLeave, leaveElement] = useLeaveWarning(
        dirty && !saving,
        (href, replace) => (replace ? router.replace(href) : router.push(href)),
        {
            title: t("equipment.networkPage.leaveTitle"),
            body: t("equipment.networkPage.leaveBody"),
            confirm: t("equipment.networkPage.leaveConfirm")
        }
    );

    const kept = new Set([
        ...(read.data?.passwordsKept ?? []).filter((id) => !typed.includes(id)),
        ...typed.filter((id) => passwords[id] !== undefined)
    ]);
    const initial = creating ? fresh : (plan?.networks.find((one) => one.id === networkId) ?? null);
    const hardware = useRouterPorts(routerId);
    const dedicated = useMemo(
        () =>
            dedicatedPortEntries(hardware.ports, plan, initial?.id, hardware.lines, (role) =>
                t(`equipment.portRoles.${role}`)
            ),
        [hardware, plan, initial?.id, t]
    );

    // A network applied cleanly returns to where it was opened from.
    useEffect(() => {
        if (!done || applying || !notice || notice.tone !== "success") return;
        toast.show({ title: notice.text });
        router.push(backTo);
    }, [done, applying, notice, toast, router, backTo]);

    async function save(network: RouterNetwork, password: string | null) {
        if (!plan || saving) return;
        const next = withNetwork(plan, network);
        setSaving(true);
        setDraft(next, password ? network.id : undefined);
        const typedNow = password ? { ...passwords, [network.id]: password } : passwords;
        if (password) setPasswords(typedNow);
        // What cannot be applied yet waits in the draft, and the panel says why.
        if (planProblem(next) !== null) return router.push(backTo);
        const taken = await apply(next, typedNow, password ? [...typed, network.id] : typed, false);
        if (taken) setDone(true);
        else setSaving(false);
    }

    const full = creating && plan !== null && plan.networks.length >= MAX_NETWORKS;
    const title = creating
        ? t("equipment.networkPage.newTitle")
        : t("equipment.networkPage.editTitle");
    let body: React.ReactNode;
    if (read.error && plan === null) {
        body = <ReadFailure error={read.error} onRetry={read.reload} />;
    } else if (plan === null || !ready) {
        body = (
            <div className="flex min-w-0 flex-col gap-3">
                <ui.Skeleton className="h-24 w-full" />
                <ui.Skeleton className="h-64 w-full" />
            </div>
        );
    } else if (full || (!creating && initial === null)) {
        body = (
            <p role="status" className="text-sm text-muted-foreground">
                {full ? t("equipment.networkPage.full") : t("equipment.networkPage.missing")}{" "}
                <Link className="underline" href={backTo}>
                    {t("equipment.networkPage.backToNetworks")}
                </Link>
            </p>
        );
    } else if (initial) {
        const shared =
            initial.wifi !== null &&
            (saved?.networks ?? []).some((one) => one.id === initial.id && one.wifi) &&
            (read.data?.passwordsKept ?? []).includes(initial.id);
        body = (
            <>
                <NetworkForm
                    key={initial.id}
                    variant="page"
                    initial={initial}
                    ports={dedicated}
                    passwordKept={kept.has(initial.id)}
                    onClose={() => confirmLeave(backTo)}
                    onSave={(network, password) => void save(network, password)}
                    onDirtyChange={setDirty}
                    onShare={shared ? (mode) => setSharing({ network: initial, mode }) : undefined}
                    routerId={routerId}
                    appliedPortal={
                        (saved?.networks ?? []).find((one) => one.id === initial.id)?.portal ?? null
                    }
                />
                {!creating && (saved?.networks ?? []).some((one) => one.id === initial.id) ? (
                    <>
                        <NetworkAccess routerId={routerId} networkId={initial.id} />
                        <TimedAccess routerId={routerId} networkId={initial.id} />
                    </>
                ) : null}
                {applying ? (
                    <p role="status" className="text-sm text-muted-foreground">
                        {t("applying")}
                    </p>
                ) : null}
                {notice && notice.tone === "danger" ? (
                    <p role="alert" className="text-sm text-danger">
                        {notice.text}
                    </p>
                ) : null}
                {legNote ? (
                    <p role="status" className="text-sm text-warning">
                        {t(`equipment.legStates.${legNote.state}`, { names: legNote.names })}
                    </p>
                ) : null}
            </>
        );
    }

    return (
        <div className="flex min-w-0 flex-col gap-4 py-4">
            <div className="flex items-center gap-2">
                <button
                    data-swipe-back
                    type="button"
                    onClick={() => confirmLeave(backTo)}
                    aria-label={t("equipment.networkPage.back")}
                    title={t("equipment.networkPage.back")}
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
                </button>
                <h2 className="min-w-0 truncate text-lg font-semibold">
                    {title}
                    {initial && !creating && initial.name ? (
                        <span className="font-normal text-muted-foreground"> - {initial.name}</span>
                    ) : null}
                </h2>
            </div>
            {body}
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
            {leaveElement}
        </div>
    );
}
