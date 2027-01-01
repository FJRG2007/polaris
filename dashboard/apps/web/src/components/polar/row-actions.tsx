"use client";

/**
 * A list row's actions: icon buttons beside the row on a wide screen, and one
 * "..." beside its title on a phone, where a row of icons under every item is
 * louder than the list itself.
 */

import * as ui from "@polaris/ui";
import { MoreHorizontal, type LucideIcon } from "lucide-react";

export interface RowAction {
    readonly id: string;
    readonly label: string;
    readonly Icon: LucideIcon;
    readonly disabled?: boolean;
    readonly onSelect: () => void;
}

export function RowActions({
    actions,
    moreLabel
}: {
    actions: readonly RowAction[];
    /** What the "..." is called for a screen reader. */
    moreLabel: string;
}) {
    return (
        // Above a row whose title link covers it.
        <div className="relative z-10 flex shrink-0 items-center gap-1">
            <div className="hidden items-center gap-1 sm:flex">
                {actions.map(({ id, label, Icon, disabled, onSelect }) => (
                    <ui.Button
                        key={id}
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="[@media(pointer:coarse)]:size-11"
                        disabled={disabled}
                        onClick={onSelect}
                        aria-label={label}
                        title={label}
                    >
                        <Icon className="size-4" aria-hidden />
                    </ui.Button>
                ))}
            </div>
            <ui.DropdownMenu>
                <ui.DropdownMenuTrigger asChild>
                    <ui.Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="size-11 sm:hidden"
                        aria-label={moreLabel}
                        title={moreLabel}
                    >
                        <MoreHorizontal className="size-4" aria-hidden />
                    </ui.Button>
                </ui.DropdownMenuTrigger>
                <ui.DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-2rem)]">
                    {actions.map(({ id, label, Icon, disabled, onSelect }) => (
                        <ui.DropdownMenuItem key={id} disabled={disabled} onSelect={onSelect}>
                            <Icon />
                            <span className="min-w-0">{label}</span>
                        </ui.DropdownMenuItem>
                    ))}
                </ui.DropdownMenuContent>
            </ui.DropdownMenu>
        </div>
    );
}
