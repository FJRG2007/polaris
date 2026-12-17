"use client";

/**
 * A router's ports as a front panel: one tile per port, numbered, lit when a
 * cable is in, marked with what the port does. With `onToggle` the same tiles
 * are a picker, so choosing ports is pointing at them rather than ticking a
 * list.
 *
 * Up to `SMALL_PORTS` ports it is the faceplate, drawn whole. Past that it is
 * a switch stack's worth: a search and filters, the ports under their switch,
 * groups opened up to a page of ports between them and each a page at a time, so
 * thousands of ports are never on screen at once.
 */

import * as ui from "@polaris/ui";
import { ChevronDown } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { RosPort } from "@/lib/router/equipment/routeros";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { gapColumns, layoutFor, placePorts } from "@/lib/router/equipment/port-layouts";
import { groupPorts, openGroups, SMALL_PORTS, type PortEntry } from "@/lib/router/ports";
import { rosPortEntries, type PortRole, type PortRoles } from "@/lib/router/equipment/port-roles";
import { PortFilterBar, ShowMore, useFilteredPorts, useVisible } from "../port-filter";

const NO_ROLES: PortRoles["roles"] = {};
const NO_VLANS: PortRoles["vlans"] = {};
const NONE: readonly string[] = [];
const AS_TRUNK: PickedUse = { role: "trunk", vlans: [] };

/** What picking a port makes it, shown on the tile before the plan is applied. */
export interface PickedUse {
    readonly role: PortRole;
    readonly vlans: readonly number[];
}

const ROLE_VARIANT = { wan: "primary", trunk: "warning", lan: "neutral" } as const;

/** `ether3` is port 3 on the faceplate; a cage keeps the name its label carries. */
export function portLabel(name: string): string {
    return /^ether(\d+)$/.exec(name)?.[1] ?? name.replace(/^sfp-?/i, "").replace(/^plus/i, "+");
}

export interface PortGridProps {
    ports: readonly RosPort[];
    /** What each port does, by name; a port missing from it shows no role. */
    roles?: PortRoles["roles"];
    /** The VLANs each port carries, by name. */
    vlans?: PortRoles["vlans"];
    /** Ports currently picked, in the picker. */
    selected?: readonly string[];
    /** Makes the tiles a picker: called with the port's name. */
    onToggle?: (name: string) => void;
    /** What a picked port becomes; null when picking it changes nothing it does. */
    pickedUse?: PickedUse | null;
    /** Why a port that is not picked cannot be, in the reader's words. */
    refusalOf?: (name: string) => string | null;
    label: string;
    /** The router's board name, when known; a front-panel layout is only used for its own model. */
    board?: string;
}

export function PortGrid(props: PortGridProps) {
    return props.ports.length > SMALL_PORTS ? <PortBrowser {...props} /> : <Faceplate {...props} />;
}

function Faceplate({
    ports,
    roles = NO_ROLES,
    selected = NONE,
    onToggle,
    pickedUse = AS_TRUNK,
    refusalOf,
    label,
    board
}: PortGridProps) {
    const layout = layoutFor(
        board,
        ports.map((port) => port.name)
    );
    const placed = layout ? placePorts(layout) : null;
    const cells = new Map(placed?.ports.map((one) => [one.name, one]));
    const ordered = placed
        ? placed.ports.map((one) => ports.find((p) => p.name === one.name)!)
        : ports;
    const list = (children: ReactNode) =>
        placed && layout ? (
            <div className="min-w-0 overflow-x-auto overscroll-x-contain pb-1">
                <ul
                    aria-label={label}
                    className="grid w-max min-w-full gap-2"
                    style={{
                        gridTemplateColumns: Array.from({ length: placed.columns }, (_, i) =>
                            gapColumns(layout).includes(i + 1) ? "1rem" : "minmax(5.25rem, 1fr)"
                        ).join(" ")
                    }}
                >
                    {children}
                </ul>
            </div>
        ) : (
            <ul
                aria-label={label}
                className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))] gap-2"
            >
                {children}
            </ul>
        );
    return list(
        <>
            {ordered.map((port) => (
                <PortTile
                    key={port.name}
                    port={port}
                    role={roles[port.name]}
                    picked={selected.includes(port.name)}
                    onToggle={onToggle}
                    pickedUse={pickedUse}
                    refusalOf={refusalOf}
                    cell={cells.get(port.name)}
                />
            ))}
        </>
    );
}

function PortTile({
    port,
    role: given,
    picked,
    onToggle,
    pickedUse,
    refusalOf,
    cell
}: {
    port: RosPort;
    role: PortRole | undefined;
    picked: boolean;
    onToggle?: (name: string) => void;
    pickedUse: PickedUse | null;
    refusalOf?: (name: string) => string | null;
    /** Where the faceplate puts it; a browsed list leaves the grid to place it. */
    cell?: { row: number; column: number };
}) {
    const t = useTranslations("router");
    const role = picked && onToggle && pickedUse ? pickedUse.role : given;
    const refusal = onToggle && !picked ? (refusalOf?.(port.name) ?? null) : null;
    const fixed = port.disabled || refusal !== null;
    const state = port.disabled
        ? t("equipment.portDisabled")
        : port.running
          ? port.addresses.join(", ") || t("connected")
          : t("noCable");
    const roleName = role ? t(`equipment.portRoles.${role}`) : "";
    const tip = [
        port.name,
        port.cage,
        port.comment,
        state,
        onToggle && picked ? "" : roleName,
        refusal
    ]
        .filter(Boolean)
        .join(" - ");
    const body = (
        <>
            <span className="flex min-w-0 items-center gap-1.5">
                <span
                    aria-hidden
                    className={ui.cn(
                        "size-2 shrink-0 rounded-full",
                        port.disabled
                            ? "bg-muted"
                            : port.running
                              ? "bg-success"
                              : "bg-muted-foreground/40"
                    )}
                />
                <span className="min-w-0 truncate font-mono text-xs font-medium">
                    {portLabel(port.name)}
                </span>
                {port.cage ? (
                    <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                        {port.cage}
                    </span>
                ) : null}
            </span>
            <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                {state}
            </span>
            <span className="flex h-[1.125rem] min-w-0">
                {role ? <ui.Badge variant={ROLE_VARIANT[role]}>{roleName}</ui.Badge> : null}
            </span>
        </>
    );
    const tile = ui.cn(
        "flex min-w-0 flex-col gap-1 rounded-md border bg-background p-2 text-start",
        port.running && !port.disabled ? "border-success-edge" : "border-border",
        port.disabled && "opacity-60"
    );
    return (
        <li
            className="min-w-0"
            title={tip}
            style={cell ? { gridRow: cell.row, gridColumn: cell.column } : undefined}
        >
            {onToggle ? (
                <button
                    type="button"
                    aria-pressed={picked}
                    aria-disabled={fixed}
                    aria-label={tip}
                    className={ui.cn(
                        tile,
                        "w-full hover:border-primary focus-visible:outline-2 focus-visible:outline-ring",
                        picked && "border-primary ring-1 ring-primary",
                        fixed && "cursor-not-allowed"
                    )}
                    onClick={() => !fixed && onToggle(port.name)}
                >
                    {body}
                </button>
            ) : (
                <div className={tile}>{body}</div>
            )}
        </li>
    );
}

/** Past a faceplate's worth: search and filters over every port, listed under their switch. */
function PortBrowser({
    ports,
    roles = NO_ROLES,
    vlans = NO_VLANS,
    selected = NONE,
    onToggle,
    pickedUse = AS_TRUNK,
    refusalOf,
    label
}: PortGridProps) {
    const t = useTranslations("router");
    const pickedSet = useMemo(() => new Set(selected), [selected]);
    const byName = useMemo(() => new Map(ports.map((port) => [port.name, port])), [ports]);
    const picks = onToggle ? pickedUse : null;
    const indexed = useMemo(
        () => rosPortEntries(ports, { roles, vlans }, (role) => t(`equipment.portRoles.${role}`)),
        [ports, roles, vlans, t]
    );
    const entries = useMemo<readonly PortEntry[]>(
        () =>
            picks
                ? indexed.map((entry) =>
                      pickedSet.has(entry.name)
                          ? { ...entry, use: picks.role, vlans: picks.vlans }
                          : entry
                  )
                : indexed,
        [indexed, picks, pickedSet]
    );
    const filtered = useFilteredPorts(entries, indexed);
    const { matched, resetKey } = filtered;
    const groups = useMemo(() => groupPorts(matched), [matched]);
    const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({});
    const open = useMemo(() => openGroups(groups, toggled), [groups, toggled]);
    const { visible, more } = useVisible(resetKey);
    const named = (key: string) => key || t("equipment.portsEthernet");
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <PortFilterBar
                filter={filtered.filter}
                onChange={filtered.setFilter}
                vlans={filtered.vlans}
                uses={["wan", "lan", "trunk"]}
                matches={matched.length}
                total={entries.length}
            />
            {onToggle && selected.length ? (
                <p
                    className="min-w-0 truncate text-xs text-muted-foreground"
                    title={selected.join(", ")}
                >
                    {t("equipment.portsPicked", { count: selected.length })}: {selected.join(", ")}
                </p>
            ) : null}
            {groups.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("equipment.accessPortsEmpty")}</p>
            ) : (
                groups.slice(0, visible).map((group) => (
                    <PortGroupSection
                        key={group.key}
                        title={named(group.key)}
                        label={label}
                        open={open.has(group.key)}
                        onOpenChange={(open) =>
                            setToggled((now) => ({ ...now, [group.key]: open }))
                        }
                        entries={group.ports}
                        resetKey={resetKey}
                        showTitle={groups.length > 1}
                        render={(entry) => {
                            const port = byName.get(entry.name);
                            return port ? (
                                <PortTile
                                    key={port.name}
                                    port={port}
                                    role={roles[port.name]}
                                    picked={pickedSet.has(port.name)}
                                    onToggle={onToggle}
                                    pickedUse={pickedUse}
                                    refusalOf={refusalOf}
                                />
                            ) : null;
                        }}
                    />
                ))
            )}
            <ShowMore remaining={groups.length - visible} onMore={more} />
        </div>
    );
}

function PortGroupSection({
    title,
    label,
    open,
    onOpenChange,
    entries,
    resetKey,
    showTitle,
    render
}: {
    title: string;
    label: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    entries: readonly PortEntry[];
    resetKey: string;
    showTitle: boolean;
    render: (entry: PortEntry) => ReactNode;
}) {
    const t = useTranslations("router");
    const { visible, more } = useVisible(resetKey);
    const up = entries.filter((entry) => entry.up === true).length;
    return (
        <section className="flex min-w-0 flex-col gap-2">
            {showTitle ? (
                <button
                    type="button"
                    aria-expanded={open}
                    className="flex min-h-11 w-full min-w-0 items-center gap-2 text-start text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring"
                    onClick={() => onOpenChange(!open)}
                >
                    <ChevronDown
                        className={ui.cn(
                            "size-4 shrink-0 transition-transform",
                            !open && "-rotate-90 rtl:rotate-90"
                        )}
                        aria-hidden
                    />
                    <span className="min-w-0 truncate font-mono" title={title}>
                        {title}
                    </span>
                    <span className="shrink-0 text-xs font-normal text-muted-foreground">
                        {t("equipment.portsConnected", { connected: up, total: entries.length })}
                    </span>
                </button>
            ) : null}
            {open ? (
                <>
                    <ul
                        aria-label={showTitle ? `${label} - ${title}` : label}
                        className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))] gap-2"
                    >
                        {entries.slice(0, visible).map(render)}
                    </ul>
                    <ShowMore remaining={entries.length - visible} onMore={more} />
                </>
            ) : null}
        </section>
    );
}
