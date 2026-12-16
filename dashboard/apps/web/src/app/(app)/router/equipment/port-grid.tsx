"use client";

/**
 * A router's ports as a front panel: one tile per port, numbered, lit when a
 * cable is in, marked with what the port does. With `onToggle` the same tiles
 * are a picker, so choosing ports is pointing at them rather than ticking a
 * list.
 */

import * as ui from "@polaris/ui";
import type { ReactNode } from "react";
import type { RosPort } from "@/lib/router/equipment/routeros";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { gapColumns, layoutFor, placePorts } from "@/lib/router/equipment/port-layouts";

export type PortRole = "wan" | "lan" | "trunk";

const ROLE_VARIANT = { wan: "primary", trunk: "warning", lan: "neutral" } as const;

/** `ether3` is port 3 on the faceplate; a cage keeps the name its label carries. */
export function portLabel(name: string): string {
    return /^ether(\d+)$/.exec(name)?.[1] ?? name.replace(/^sfp-?/i, "").replace(/^plus/i, "+");
}

export function PortGrid({
    ports,
    roles = {},
    selected,
    onToggle,
    label,
    board
}: {
    ports: readonly RosPort[];
    /** What each port does, by name; a port missing from it shows no role. */
    roles?: Readonly<Record<string, PortRole | undefined>>;
    /** Ports currently picked, in the picker. */
    selected?: readonly string[];
    /** Makes the tiles a picker: called with the port's name. */
    onToggle?: (name: string) => void;
    label: string;
    /** The router's board name, when known; a front-panel layout is only used for its own model. */
    board?: string;
}) {
    const t = useTranslations("router");
    const layout = layoutFor(
        board,
        ports.map((port) => port.name)
    );
    const placed = layout ? placePorts(layout) : null;
    const cells = new Map(placed?.ports.map((one) => [one.name, one]));
    const ordered = placed ? placed.ports.map((one) => ports.find((p) => p.name === one.name)!) : ports;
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
            {ordered.map((port) => {
                const picked = selected?.includes(port.name) ?? false;
                const role = picked && onToggle ? "trunk" : roles[port.name];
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
                    onToggle ? "" : roleName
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
                            {role ? (
                                <ui.Badge variant={ROLE_VARIANT[role]}>{roleName}</ui.Badge>
                            ) : null}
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
                        key={port.name}
                        className="min-w-0"
                        title={tip}
                        style={
                            cells.has(port.name)
                                ? {
                                      gridRow: cells.get(port.name)!.row,
                                      gridColumn: cells.get(port.name)!.column
                                  }
                                : undefined
                        }
                    >
                        {onToggle ? (
                            <button
                                type="button"
                                aria-pressed={picked}
                                aria-disabled={port.disabled}
                                aria-label={tip}
                                className={ui.cn(
                                    tile,
                                    "w-full hover:border-primary focus-visible:outline-2 focus-visible:outline-ring",
                                    picked && "border-primary ring-1 ring-primary",
                                    port.disabled && "cursor-not-allowed"
                                )}
                                onClick={() => !port.disabled && onToggle(port.name)}
                            >
                                {body}
                            </button>
                        ) : (
                            <div className={tile}>{body}</div>
                        )}
                    </li>
                );
            })}
        </>
    );
}
