"use client";

/**
 * The rows of the Customize panel: a card that is on offer or on the grid, a
 * kind of card an app can add, and the list the order is arranged in.
 *
 * A row of that list can be dragged, and it can be moved with two buttons, and
 * both are here on purpose. Dragging is the gesture people reach for; it is also
 * unreachable from a keyboard and does not fire at all on a touch screen, so it
 * cannot be the only way to arrange your own screen.
 */

import { sizeLabel } from "./widget-names";
import { useState, type ReactNode } from "react";
import { AppLogo, Button, Select, cn } from "@polaris/ui";
import type { AppWidgetKind } from "@/lib/overview/app-widgets";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AppWidgetPreference, OverviewCardKey, OverviewWidgetSize } from "@polaris/core";
import {
    ArrowDown,
    ArrowUp,
    Blocks,
    GripVertical,
    Settings2,
    Trash2,
    type LucideIcon
} from "lucide-react";

/** One card as the panel lists it. */
export interface CustomizeRow {
    key: OverviewCardKey;
    label: string;
    description: string;
    icon: LucideIcon;
    /** The app the card belongs to, drawn by its logo; the icon stands in for
     *  a card of no app, or an app with no logo. */
    appId: string | null;
    /** The widths it can be drawn at; one or none means it has no choice. */
    sizes: readonly OverviewWidgetSize[];
    size: OverviewWidgetSize;
    hidden: boolean;
    /** Set for a card an app added: it has things to pick and can be removed. */
    instance?: { card: AppWidgetPreference; kind: AppWidgetKind };
}

const ICON_BUTTON =
    "grid size-8 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30";

function RowMark({ appId, icon: Icon }: { appId: string | null; icon: LucideIcon }) {
    return (
        <AppLogo
            appId={appId ?? ""}
            size={18}
            className="shrink-0"
            fallback={<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
        />
    );
}

/** The name and the line under it, and where the controls go: beside them, or
 *  under them when the panel is too narrow for both. */
function RowFrame({
    appId,
    icon,
    label,
    description,
    dimmed,
    children
}: {
    appId: string | null;
    icon: LucideIcon;
    label: string;
    description: string;
    dimmed?: boolean;
    children: ReactNode;
}) {
    return (
        <li className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 py-3 last:border-b-0">
            <div
                className={cn("flex min-w-[12rem] flex-1 items-center gap-3", dimmed && "opacity-60")}
            >
                <RowMark appId={appId} icon={icon} />
                <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium" title={label}>
                        {label}
                    </span>
                    <span className="truncate text-xs text-muted-foreground" title={description}>
                        {description}
                    </span>
                </div>
            </div>
            <div className="ms-auto flex shrink-0 items-center gap-2">{children}</div>
        </li>
    );
}

/** One card: on or off the grid, how wide, and what an app's card watches. */
export function CardRow({
    row,
    onToggle,
    onResize,
    onConfigure,
    onRemove
}: {
    row: CustomizeRow;
    onToggle: (key: OverviewCardKey, visible: boolean) => void;
    onResize: (key: OverviewCardKey, size: OverviewWidgetSize) => void;
    onConfigure: (card: AppWidgetPreference, kind: AppWidgetKind) => void;
    onRemove: (id: string) => void;
}) {
    const t = useTranslations("home");
    const { instance, label } = row;
    const description = instance
        ? `${t("customize.chosen", { count: instance.card.targets.length })} - ${row.description}`
        : row.description;
    return (
        <RowFrame
            appId={row.appId}
            icon={row.icon}
            label={label}
            description={description}
            dimmed={row.hidden}
        >
            {row.sizes.length > 1 && !row.hidden ? (
                <Select
                    value={row.size}
                    onValueChange={(value) => onResize(row.key, value as OverviewWidgetSize)}
                    aria-label={t("customize.width", { name: label })}
                    className="h-8 w-28 shrink-0"
                    options={row.sizes.map((size) => ({ value: size, label: sizeLabel(t, size) }))}
                />
            ) : null}
            {instance ? (
                <button
                    type="button"
                    onClick={() => onConfigure(instance.card, instance.kind)}
                    title={t("appCards.change")}
                    aria-label={t("customize.configure", { name: label })}
                    className={ICON_BUTTON}
                >
                    <Settings2 className="size-4" aria-hidden="true" />
                </button>
            ) : null}
            {row.hidden ? (
                <Button
                    variant="outline"
                    size="sm"
                    aria-label={t("customize.addCard", { name: label })}
                    onClick={() => onToggle(row.key, true)}
                >
                    {t("appCards.add")}
                </Button>
            ) : null}
            {instance ? (
                <button
                    type="button"
                    onClick={() => onRemove(instance.card.id)}
                    title={t("appCards.remove")}
                    aria-label={t("customize.removeCard", { name: label })}
                    className={ICON_BUTTON}
                >
                    <Trash2 className="size-4" aria-hidden="true" />
                </button>
            ) : row.hidden ? null : (
                <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t("customize.removeCard", { name: label })}
                    onClick={() => onToggle(row.key, false)}
                >
                    {t("customize.remove")}
                </Button>
            )}
        </RowFrame>
    );
}

/** A kind of card an app offers, and adding one of it. */
export function KindRow({
    kind,
    full,
    onAdd
}: {
    kind: AppWidgetKind;
    full: boolean;
    onAdd: (kind: AppWidgetKind) => void;
}) {
    const t = useTranslations("home");
    return (
        <RowFrame appId={kind.app} icon={Blocks} label={kind.label} description={kind.hint}>
            <Button
                variant="outline"
                size="sm"
                disabled={full}
                aria-label={t("customize.addCard", { name: kind.label })}
                onClick={() => onAdd(kind)}
            >
                {t("appCards.add")}
            </Button>
        </RowFrame>
    );
}

/** The cards on the grid, in its order, to be moved. */
export function ArrangeList({
    rows,
    onMoveOnto
}: {
    rows: readonly CustomizeRow[];
    onMoveOnto: (key: OverviewCardKey, target: OverviewCardKey) => void;
}) {
    const t = useTranslations("home");
    const [dragged, setDragged] = useState<OverviewCardKey | null>(null);
    const [over, setOver] = useState<OverviewCardKey | null>(null);
    return (
        <ul>
            {rows.map((row, index) => {
                const previous = rows[index - 1];
                const next = rows[index + 1];
                return (
                    <li
                        key={row.key}
                        data-arrange={row.key}
                        className={cn(
                            "flex items-center gap-3 border-b border-border/60 py-2 last:border-b-0",
                            dragged === row.key && "opacity-40",
                            over === row.key && dragged !== row.key && "rounded-md ring-2 ring-primary"
                        )}
                        onDragOver={(event) => {
                            if (!dragged) return;
                            event.preventDefault();
                            event.dataTransfer.dropEffect = "move";
                            setOver(row.key);
                        }}
                        onDragLeave={() => setOver((held) => (held === row.key ? null : held))}
                        onDrop={(event) => {
                            event.preventDefault();
                            if (dragged) onMoveOnto(dragged, row.key);
                            setDragged(null);
                            setOver(null);
                        }}
                    >
                        <span
                            draggable
                            title={t("card.drag", { name: row.label })}
                            aria-hidden="true"
                            onDragStart={(event) => {
                                event.dataTransfer.setData("text/plain", row.key);
                                event.dataTransfer.effectAllowed = "move";
                                setDragged(row.key);
                            }}
                            onDragEnd={() => {
                                setDragged(null);
                                setOver(null);
                            }}
                            className="-ms-1 grid size-5 shrink-0 cursor-grab place-items-center text-muted-foreground/50 transition-colors hover:text-foreground active:cursor-grabbing"
                        >
                            <GripVertical className="size-4" aria-hidden="true" />
                        </span>
                        <RowMark appId={row.appId} icon={row.icon} />
                        <span
                            className="min-w-0 flex-1 truncate text-sm font-medium"
                            title={row.label}
                        >
                            {row.label}
                        </span>
                        <div className="flex shrink-0 items-center">
                            <button
                                type="button"
                                disabled={!previous}
                                onClick={() => previous && onMoveOnto(row.key, previous.key)}
                                title={t("customize.moveUp", { name: row.label })}
                                aria-label={t("customize.moveUp", { name: row.label })}
                                className={ICON_BUTTON}
                            >
                                <ArrowUp className="size-4" aria-hidden="true" />
                            </button>
                            <button
                                type="button"
                                disabled={!next}
                                onClick={() => next && onMoveOnto(row.key, next.key)}
                                title={t("customize.moveDown", { name: row.label })}
                                aria-label={t("customize.moveDown", { name: row.label })}
                                className={ICON_BUTTON}
                            >
                                <ArrowDown className="size-4" aria-hidden="true" />
                            </button>
                        </div>
                    </li>
                );
            })}
        </ul>
    );
}
