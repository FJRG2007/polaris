"use client";

/**
 * A MikroTik router's internet lines: tried in order (failover) or used
 * together (load balancing), each checked through a probe address of its own.
 * Applied like the networks, behind the router's own two-minute undo.
 */

import Link from "next/link";
import * as reads from "../reads";
import { useMemo, useState } from "react";
import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Field } from "../router-field";
import { PortSelect } from "../port-select";
import { recommendedFirst } from "@/lib/router/ports";
import { isRosPortName, rosPortEntries, type PortRoles } from "@/lib/router/equipment/port-roles";
import { AdvancedSection } from "./advanced-section";
import { ReadFailure } from "../read-failure";
import { usePlanDraft } from "./plan-draft";
import { useDisplayFormat } from "@/components/display-format";
import type { Outage } from "@/lib/router/alerts/rules";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { newNetworkId } from "@/lib/router/equipment/networks";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { ForwardsList, PppoeAdvanced, PppoeFields } from "./wan-pppoe";
import { RosForwardDialog } from "./forward-dialog";
import type { RosForward } from "@/lib/router/equipment/forwards";
import type { RosStatus, RosWan } from "@/lib/router/equipment/routeros";
import { DishWords } from "../dish-words";
import type { DishOutageLabel } from "@/lib/router/starlink/rules";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ROLLBACK_SECONDS } from "@/lib/router/equipment/reconcile";
import {
    distanceOf,
    readWanDraft,
    behindCarrierNat,
    sharedSubnets,
    wanPlanSchema,
    touchesDhcpClient,
    DEFAULT_PROBES,
    EMPTY_WAN_PLAN,
    MAX_WANS,
    type RouterWanLine,
    type WanPlan
} from "@/lib/router/equipment/wan";

export function WanPanel({
    routerId,
    status,
    uses,
    onApplied
}: {
    routerId: string;
    status: RosStatus;
    /** What every port does now, networks and trunks included. */
    uses: PortRoles;
    onApplied?: (wan: WanPlan) => void;
}) {
    const t = useTranslations("router");
    const read = useVpnRead(
        `router:equipment:wan:${routerId}`,
        () => reads.readWanPlanAction({ id: routerId }),
        t("errors.generic")
    );
    const [confirm, confirmElement] = useConfirm();
    const [applying, setApplying] = useState(false);
    /** PPPoE passwords typed now, by line id. Never kept in the draft. */
    const [typed, setTyped] = useState<Record<string, string>>({});
    const [forwardOpen, setForwardOpen] = useState<RosForward | "new" | null>(null);
    const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
    const saved = read.data?.wan ?? null;
    const [draft, setDraft, , dropped] = usePlanDraft(
        `wan:${routerId}`,
        saved,
        readWanDraft,
        read.confirmed
    );
    const shown = draft ?? saved;
    // A copy read before ports could be opened has none.
    const plan = shown && {
        ...shown,
        forwards: shown.forwards ?? [],
        hairpin: shown.hairpin ?? false
    };
    const kept = read.data?.pppoeKept ?? [];
    /** A PPPoE line with no password typed and none kept cannot be applied. */
    const passwordMissing = (plan?.lines ?? []).some(
        (one) => one.addressing === "pppoe" && !typed[one.id] && !kept.includes(one.id)
    );
    const parsed = plan ? wanPlanSchema.safeParse(plan) : null;
    const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
    /** A line as the router gets it: its place in the list is part of it. */
    const textOf = (line: RouterWanLine, index: number) =>
        JSON.stringify({ ...line, distance: distanceOf(line, index) });
    const savedText = new Map(saved?.lines.map((one, index) => [one.id, textOf(one, index)]));
    const waiting = (line: RouterWanLine, index: number) =>
        dirty && savedText.get(line.id) !== textOf(line, index);
    const managed = new Set((plan?.lines ?? []).map((one) => one.interface));
    /** Lines the router already has, that Polaris does not manage yet. */
    const detected = status.wans.filter((one) => one.interface && !managed.has(one.interface));
    const lineNames = (plan?.lines ?? []).map((one) => one.interface).join("\u0000");
    const portEntries = useMemo(() => {
        const roles = { ...uses.roles };
        for (const name of lineNames.split("\u0000")) if (name) roles[name] = "wan";
        return rosPortEntries(
            status.ports.filter((port) => !port.disabled && isRosPortName(port.name)),
            { roles, vlans: uses.vlans },
            (role) => t(`equipment.portRoles.${role}`)
        );
    }, [status.ports, lineNames, uses, t]);

    function change(lines: RouterWanLine[], mode = plan?.mode ?? "failover") {
        const ids = new Set(lines.map((one) => one.id));
        // A port open on a line that is gone listens on every line instead.
        const forwards = (plan?.forwards ?? []).map((one) =>
            one.wan !== null && !ids.has(one.wan) ? { ...one, wan: null } : one
        );
        setDraft({ mode, lines, forwards, hairpin: plan?.hairpin ?? false });
    }

    function changeForwards(forwards: RosForward[], hairpin = plan?.hairpin ?? false) {
        if (plan) setDraft({ ...plan, forwards, hairpin });
    }

    /** `from` is a detected line to take over; without it, the first one not managed yet. */
    function addLine(from?: RosWan) {
        if (!plan || plan.lines.length >= MAX_WANS) return;
        const used = new Set(plan.lines.map((one) => one.probe));
        const taken = new Set(plan.lines.map((one) => one.interface));
        const wan = from ?? status.wans.find((one) => one.interface && !taken.has(one.interface));
        change([
            ...plan.lines,
            {
                id: newNetworkId(),
                name:
                    wan && behindCarrierNat(wan.address)
                        ? t("equipment.starlinkName")
                        : t("equipment.lineName", { number: plan.lines.length + 1 }),
                interface:
                    wan?.interface ??
                    status.wanPorts.find(
                        (name) => !taken.has(name) && portEntries.some((port) => port.name === name)
                    ) ??
                    recommendedFirst(portEntries).find((port) => port.use === null)?.name ??
                    "",
                addressing: wan?.status === "static" ? "static" : "dhcp",
                gateway: wan?.status === "static" ? wan.gateway : null,
                probe: DEFAULT_PROBES.find((probe) => !used.has(probe)) ?? "",
                weight: 1,
                distance: null,
                clampMss: false,
                peerDns: null,
                pppoe: null,
                ipv6: false
            }
        ]);
    }

    function edit(index: number, patch: Partial<RouterWanLine>) {
        if (!plan) return;
        change(plan.lines.map((one, at) => (at === index ? { ...one, ...patch } : one)));
    }

    function move(index: number, by: number) {
        if (!plan) return;
        const lines = [...plan.lines];
        const [line] = lines.splice(index, 1);
        lines.splice(index + by, 0, line!);
        change(lines);
    }

    async function apply() {
        if (!draft || applying || !parsed?.success || passwordMissing) return;
        const yes = await confirm({
            title: t("applyTitle"),
            description: [
                t("equipment.applyBody", { seconds: ROLLBACK_SECONDS }),
                touchesDhcpClient(saved ?? EMPTY_WAN_PLAN, parsed.data)
                    ? t("equipment.wanDhcpWarning")
                    : null
            ]
                .filter(Boolean)
                .join(" "),
            confirmLabel: t("apply")
        });
        if (!yes) return;
        setApplying(true);
        setNotice(null);
        try {
            const send = (allowFiltering: boolean) =>
                actions.applyWanPlanAction({
                    routerId,
                    wan: parsed.data,
                    pppoePasswords: Object.fromEntries(
                        parsed.data.lines
                            .filter((one) => one.addressing === "pppoe" && typed[one.id])
                            .map((one) => [one.id, typed[one.id]!])
                    ),
                    allowFiltering
                });
            let answer = await send(false);
            if (answer.error !== undefined && answer.code === "filteringOff") {
                const again = await confirm({
                    title: t("applyTitle"),
                    description: t("equipment.filteringAgain"),
                    confirmLabel: t("apply")
                });
                if (!again) return;
                answer = await send(true);
            }
            if (answer.error !== undefined) setNotice({ tone: "danger", text: answer.error });
            else {
                read.set({
                    wan: parsed.data,
                    pppoeKept: parsed.data.lines
                        .filter(
                            (one) =>
                                one.addressing === "pppoe" &&
                                (typed[one.id] || kept.includes(one.id))
                        )
                        .map((one) => one.id),
                    outages: read.data?.outages ?? [],
                    starlink: read.data?.starlink ?? []
                });
                setTyped({});
                onApplied?.(parsed.data);
                setDraft(null);
                setNotice({ tone: "success", text: t("equipment.wanApplied") });
            }
        } catch {
            setNotice({ tone: "danger", text: t("errors.generic") });
        } finally {
            setApplying(false);
        }
    }

    const issue = (index: number, field: string) => {
        if (!parsed || parsed.success) return null;
        const found = parsed.error.issues.find(
            (one) => one.path[1] === index && one.path[2] === field
        );
        return found
            ? t(
                  `equipment.wanProblems.${WAN_PROBLEMS.find((one) => one === found.message) ?? "badAddress"}`
              )
            : null;
    };

    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium">{t("equipment.wanTitle")}</h3>
                {plan ? (
                    <ui.Select
                        className="w-56 max-w-full"
                        aria-label={t("equipment.wanMode")}
                        value={plan.mode}
                        onValueChange={(value) =>
                            change(plan.lines, value === "balance" ? "balance" : "failover")
                        }
                        options={[
                            { value: "failover", label: t("equipment.wanModes.failover") },
                            { value: "balance", label: t("equipment.wanModes.balance") }
                        ]}
                    />
                ) : null}
                <ui.Button
                    className="ms-auto"
                    size="sm"
                    variant="outline"
                    aria-disabled={!plan || plan.lines.length >= MAX_WANS}
                    onClick={() => addLine()}
                >
                    <Plus className="size-4" aria-hidden />
                    {t("addLine")}
                </ui.Button>
            </div>
            <p className="text-xs text-muted-foreground">
                {plan?.mode === "balance"
                    ? t("equipment.wanBalanceHint")
                    : t("equipment.wanFailoverHint")}
            </p>
            <ReadFailure error={read.error} onRetry={read.reload} />
            {sharedSubnets(status.wans).map((ports) => (
                <p key={ports.join()} className="text-xs text-muted-foreground">
                    {t("equipment.wanSharedSubnet", { ports: ports.join(", ") })}
                </p>
            ))}
            {plan === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-16 w-full" />
                )
            ) : plan.lines.length === 0 && detected.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("equipment.wanEmpty")}</p>
            ) : (
                <>
                    {plan.lines.length > 0 ? (
                        <ol className="flex min-w-0 flex-col gap-2">
                            {plan.lines.map((line, index) => {
                                const live = status.wans.find(
                                    (one) => one.interface === line.interface
                                );
                                return (
                                    <li
                                        key={line.id}
                                        className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-2"
                                    >
                                        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                                            <Field
                                                id={`wan-name-${line.id}`}
                                                label={t("name")}
                                                error={issue(index, "name")}
                                            >
                                                <ui.Input
                                                    id={`wan-name-${line.id}`}
                                                    value={line.name}
                                                    maxLength={32}
                                                    onChange={(event) =>
                                                        edit(index, { name: event.target.value })
                                                    }
                                                />
                                            </Field>
                                            <Field
                                                id={`wan-port-${line.id}`}
                                                label={t("port")}
                                                error={issue(index, "interface")}
                                            >
                                                <PortSelect
                                                    id={`wan-port-${line.id}`}
                                                    aria-label={t("port")}
                                                    value={line.interface}
                                                    onValueChange={(value) =>
                                                        edit(index, { interface: value })
                                                    }
                                                    ports={portEntries}
                                                />
                                            </Field>
                                            <Field id={`wan-mode-${line.id}`} label={t("lineMode")}>
                                                <ui.Select
                                                    id={`wan-mode-${line.id}`}
                                                    aria-label={t("lineMode")}
                                                    value={line.addressing}
                                                    onValueChange={(value) =>
                                                        edit(
                                                            index,
                                                            value === "static"
                                                                ? {
                                                                      addressing: "static",
                                                                      pppoe: null
                                                                  }
                                                                : value === "pppoe"
                                                                  ? {
                                                                        addressing: "pppoe",
                                                                        gateway: null,
                                                                        pppoe: line.pppoe ?? {
                                                                            username: "",
                                                                            service: null,
                                                                            mtu: null,
                                                                            mru: null
                                                                        }
                                                                    }
                                                                  : {
                                                                        addressing: "dhcp",
                                                                        gateway: null,
                                                                        pppoe: null
                                                                    }
                                                        )
                                                    }
                                                    options={[
                                                        {
                                                            value: "dhcp",
                                                            label: t("equipment.dhcpLabel")
                                                        },
                                                        {
                                                            value: "static",
                                                            label: t("equipment.staticGateway")
                                                        },
                                                        {
                                                            value: "pppoe",
                                                            label: t("lineModes.pppoe")
                                                        }
                                                    ]}
                                                />
                                            </Field>
                                            {line.addressing === "static" ? (
                                                <Field
                                                    id={`wan-gw-${line.id}`}
                                                    label={`${t("lineGateway")} *`}
                                                    error={issue(index, "gateway")}
                                                >
                                                    <ui.Input
                                                        id={`wan-gw-${line.id}`}
                                                        className="font-mono"
                                                        value={line.gateway ?? ""}
                                                        onChange={(event) =>
                                                            edit(index, {
                                                                gateway: event.target.value || null
                                                            })
                                                        }
                                                    />
                                                </Field>
                                            ) : line.addressing === "pppoe" ? (
                                                <PppoeFields
                                                    line={line}
                                                    kept={kept.includes(line.id)}
                                                    password={typed[line.id] ?? ""}
                                                    error={issue(index, "pppoe")}
                                                    onPassword={(value) =>
                                                        setTyped({ ...typed, [line.id]: value })
                                                    }
                                                    onChange={(pppoe) => edit(index, { pppoe })}
                                                />
                                            ) : (
                                                <Field
                                                    id={`wan-gw-${line.id}`}
                                                    label={t("lineGateway")}
                                                >
                                                    <span className="truncate py-1.5 font-mono text-sm text-muted-foreground">
                                                        {live?.gateway ?? "-"}
                                                    </span>
                                                </Field>
                                            )}
                                            <Field
                                                id={`wan-probe-${line.id}`}
                                                label={t("equipment.probe")}
                                                error={issue(index, "probe")}
                                                hint={t("equipment.probeHint")}
                                            >
                                                <ui.Input
                                                    id={`wan-probe-${line.id}`}
                                                    className="font-mono"
                                                    value={line.probe}
                                                    onChange={(event) =>
                                                        edit(index, { probe: event.target.value })
                                                    }
                                                />
                                            </Field>
                                            {plan.mode === "balance" ? (
                                                <Field
                                                    id={`wan-weight-${line.id}`}
                                                    label={t("equipment.weight")}
                                                    hint={t("equipment.weightHint")}
                                                >
                                                    <ui.Select
                                                        id={`wan-weight-${line.id}`}
                                                        aria-label={t("equipment.weight")}
                                                        value={String(line.weight)}
                                                        onValueChange={(value) =>
                                                            edit(index, {
                                                                weight: Number(value) || 1
                                                            })
                                                        }
                                                        options={WEIGHTS}
                                                    />
                                                </Field>
                                            ) : null}
                                        </div>
                                        <AdvancedSection>
                                            <Field
                                                id={`wan-distance-${line.id}`}
                                                label={t("equipment.distance")}
                                                error={issue(index, "distance")}
                                                hint={t("equipment.distanceHint")}
                                            >
                                                <ui.Input
                                                    id={`wan-distance-${line.id}`}
                                                    className="font-mono"
                                                    inputMode="numeric"
                                                    placeholder={String(index + 1)}
                                                    value={
                                                        line.distance === null
                                                            ? ""
                                                            : String(line.distance)
                                                    }
                                                    onChange={(event) =>
                                                        edit(index, {
                                                            distance:
                                                                Number(
                                                                    event.target.value.replace(
                                                                        /\D/g,
                                                                        ""
                                                                    )
                                                                ) || null
                                                        })
                                                    }
                                                />
                                            </Field>
                                            {line.addressing === "dhcp" ? (
                                                <Field
                                                    id={`wan-dns-${line.id}`}
                                                    label={t("equipment.peerDns")}
                                                    hint={t("equipment.peerDnsHint")}
                                                >
                                                    <ui.Select
                                                        id={`wan-dns-${line.id}`}
                                                        aria-label={t("equipment.peerDns")}
                                                        value={
                                                            line.peerDns === null
                                                                ? "keep"
                                                                : line.peerDns
                                                                  ? "yes"
                                                                  : "no"
                                                        }
                                                        onValueChange={(value) =>
                                                            edit(index, {
                                                                peerDns:
                                                                    value === "keep"
                                                                        ? null
                                                                        : value === "yes"
                                                            })
                                                        }
                                                        options={[
                                                            {
                                                                value: "keep",
                                                                label: t("equipment.peerDnsKeep")
                                                            },
                                                            {
                                                                value: "yes",
                                                                label: t("equipment.peerDnsYes")
                                                            },
                                                            {
                                                                value: "no",
                                                                label: t("equipment.peerDnsNo")
                                                            }
                                                        ]}
                                                    />
                                                </Field>
                                            ) : null}
                                            {line.addressing === "pppoe" && line.pppoe ? (
                                                <PppoeAdvanced
                                                    line={line}
                                                    error={issue(index, "pppoe")}
                                                    onChange={(pppoe) => edit(index, { pppoe })}
                                                />
                                            ) : null}
                                            <label className="flex min-w-0 items-center gap-2 text-sm sm:col-span-2">
                                                <ui.Checkbox
                                                    checked={line.ipv6}
                                                    onChange={(event) =>
                                                        edit(index, { ipv6: event.target.checked })
                                                    }
                                                />
                                                <span className="min-w-0">
                                                    {t("equipment.lineIpv6")}
                                                    <span className="block text-xs text-muted-foreground">
                                                        {t("equipment.lineIpv6Hint")}
                                                    </span>
                                                </span>
                                            </label>
                                            <label className="flex min-w-0 items-center gap-2 text-sm sm:col-span-2">
                                                <ui.Checkbox
                                                    checked={line.clampMss}
                                                    onChange={(event) =>
                                                        edit(index, {
                                                            clampMss: event.target.checked
                                                        })
                                                    }
                                                />
                                                <span className="min-w-0">
                                                    {t("equipment.clampMss")}
                                                    <span className="block text-xs text-muted-foreground">
                                                        {t("equipment.clampMssHint")}
                                                    </span>
                                                </span>
                                            </label>
                                        </AdvancedSection>
                                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                                            {waiting(line, index) ? (
                                                <ui.Badge variant="warning">
                                                    {t("equipment.notApplied")}
                                                </ui.Badge>
                                            ) : null}
                                            {live ? <LineBadge wan={live} t={t} /> : null}
                                            {read.data?.starlink?.includes(line.interface) &&
                                            !/starlink/i.test(line.name) ? (
                                                <ui.Badge variant="neutral">
                                                    {t("equipment.starlinkName")}
                                                </ui.Badge>
                                            ) : null}
                                            {behindCarrierNat(live?.address ?? null) ? (
                                                <span className="min-w-0 text-xs text-muted-foreground">
                                                    {t("equipment.cgnatNote")}
                                                </span>
                                            ) : null}
                                            <div className="ms-auto flex shrink-0 gap-1">
                                                <ui.Button
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    aria-label={t("moveUp")}
                                                    title={t("moveUp")}
                                                    aria-disabled={index === 0}
                                                    onClick={() => index > 0 && move(index, -1)}
                                                >
                                                    <ArrowUp className="size-4" aria-hidden />
                                                </ui.Button>
                                                <ui.Button
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    aria-label={t("moveDown")}
                                                    title={t("moveDown")}
                                                    aria-disabled={index === plan.lines.length - 1}
                                                    onClick={() =>
                                                        index < plan.lines.length - 1 &&
                                                        move(index, 1)
                                                    }
                                                >
                                                    <ArrowDown className="size-4" aria-hidden />
                                                </ui.Button>
                                                <ui.Button
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    aria-label={t("remove")}
                                                    title={t("remove")}
                                                    onClick={() =>
                                                        change(
                                                            plan.lines.filter(
                                                                (one) => one.id !== line.id
                                                            )
                                                        )
                                                    }
                                                >
                                                    <Trash2 className="size-4" aria-hidden />
                                                </ui.Button>
                                            </div>
                                        </div>
                                    </li>
                                );
                            })}
                        </ol>
                    ) : null}
                    {detected.length > 0 ? (
                        <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border bg-background">
                            {detected.map((wan) => (
                                <li
                                    key={`${wan.interface}-${wan.gateway}`}
                                    className="flex min-w-0 flex-wrap items-center gap-2 p-2 text-sm"
                                >
                                    <span className="font-mono font-medium">{wan.interface}</span>
                                    <span
                                        className="min-w-0 truncate font-mono text-xs text-muted-foreground"
                                        title={[wan.address, wan.gateway]
                                            .filter(Boolean)
                                            .join(" -> ")}
                                    >
                                        {[wan.address, wan.gateway].filter(Boolean).join(" -> ")}
                                    </span>
                                    <LineBadge wan={wan} t={t} />
                                    <ui.Button
                                        className="ms-auto"
                                        size="sm"
                                        variant="outline"
                                        aria-disabled={plan.lines.length >= MAX_WANS}
                                        onClick={() => addLine(wan)}
                                    >
                                        <Plus className="size-4" aria-hidden />
                                        {t("equipment.manageLine")}
                                    </ui.Button>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </>
            )}
            {plan && plan.lines.length > 0 ? (
                <ForwardsList plan={plan} onEdit={setForwardOpen} onChange={changeForwards} />
            ) : null}
            {forwardOpen !== null && plan ? (
                <RosForwardDialog
                    initial={forwardOpen === "new" ? null : forwardOpen}
                    lines={plan.lines.map((one) => ({ id: one.id, name: one.name }))}
                    others={plan.forwards.filter(
                        (one) => forwardOpen === "new" || one.id !== forwardOpen.id
                    )}
                    onClose={() => setForwardOpen(null)}
                    onSave={(forward) => {
                        const exists = plan.forwards.some((one) => one.id === forward.id);
                        changeForwards(
                            exists
                                ? plan.forwards.map((one) =>
                                      one.id === forward.id ? forward : one
                                  )
                                : [...plan.forwards, forward]
                        );
                        setForwardOpen(null);
                    }}
                />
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
            <Outages outages={read.data?.outages ?? []} lines={saved?.lines ?? []} />
            {dirty ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">{t("unsaved")}</span>
                    <ui.Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                        {t("discard")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        aria-disabled={applying || !parsed?.success || passwordMissing}
                        onClick={() => void apply()}
                    >
                        {applying ? t("applying") : t("apply")}
                    </ui.Button>
                </div>
            ) : null}
            {confirmElement}
        </section>
    );
}

/** A line's state in the router's own terms: in use, waiting its turn, or not answering. */
function LineBadge({ wan, t }: { wan: RosWan; t: ReturnType<typeof useTranslations> }) {
    const word = wan.status.toLowerCase();
    if (wan.noInternet)
        return <ui.Badge variant="danger">{t("equipment.lineNoInternet")}</ui.Badge>;
    return (
        <ui.Badge
            variant={wan.active ? "success" : word.startsWith("searching") ? "warning" : "neutral"}
        >
            {wan.active
                ? t("equipment.lineActive")
                : word.startsWith("searching")
                  ? t("equipment.lineSearching")
                  : word === "stopped"
                    ? t("stopped")
                    : t("equipment.lineStandby")}
        </ui.Badge>
    );
}

/** The last times a line was down, newest first. */
function Outages({
    outages,
    lines
}: {
    outages: readonly (Outage & { dish?: DishOutageLabel })[];
    lines: readonly RouterWanLine[];
}) {
    const t = useTranslations("router");
    const format = useDisplayFormat();
    if (outages.length === 0) return null;
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                <h4 className="text-xs font-medium">{t("equipment.outagesTitle")}</h4>
                <Link href="/router/connectivity" className="text-xs underline">
                    {t("equipment.outageHistory")}
                </Link>
            </div>
            <ul className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
                {outages.map((one) => {
                    const name =
                        lines.find((line) => line.interface === one.line)?.name ?? one.line;
                    return (
                        <li key={`${one.line}:${one.from}`} className="break-words">
                            {one.to === null
                                ? t("equipment.outageOngoing", { name, from: format.dateTime(one.from) })
                                : t("equipment.outageEnded", {
                                      name,
                                      from: format.dateTime(one.from),
                                      to: format.dateTime(one.to)
                                  })}
                            <DishWords label={one.dish} />
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

const WAN_PROBLEMS = [
    "required",
    "tooLong",
    "badText",
    "badPort",
    "badAddress",
    "badWeight",
    "badDistance",
    "distanceTaken",
    "probeTaken",
    "portTaken",
    "badMtu",
    "unknownLine",
    "duplicate"
] as const;

/** A line's share of new connections, against the others'. */
const WEIGHTS = Array.from({ length: 10 }, (_, index) => ({
    value: String(index + 1),
    label: String(index + 1)
}));
