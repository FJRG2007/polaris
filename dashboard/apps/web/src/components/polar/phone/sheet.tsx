"use client";

/** A panel rising from the bottom of a phone, over the home indicator. */

import * as ui from "@polaris/ui";
import type { ReactNode } from "react";

/** Vibration where the browser has it; the app shells that lack it stay silent. */
export function haptic(ms = 10): void {
    if (typeof navigator !== "undefined") navigator.vibrate?.(ms);
}

export function PhoneSheet({
    open,
    onClose,
    title,
    children
}: {
    open: boolean;
    onClose: () => void;
    title: string;
    children: ReactNode;
}) {
    return (
        <ui.Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
            <ui.DialogContent
                showClose={false}
                aria-describedby={undefined}
                className="bottom-0 left-0 top-auto flex max-h-[85dvh] w-full max-w-none translate-x-0 translate-y-0 flex-col gap-2 rounded-b-none rounded-t-3xl p-4 pb-[calc(1rem+var(--safe-bottom,0px))] data-[state=open]:zoom-in-100 data-[state=open]:slide-in-from-bottom-4"
            >
                <span aria-hidden className="mx-auto h-1 w-9 shrink-0 rounded-full bg-border-strong" />
                <ui.DialogTitle className="truncate text-[1.0625rem] font-semibold" title={title}>
                    {title}
                </ui.DialogTitle>
                <div className="min-h-0 overflow-y-auto overscroll-contain">{children}</div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

/** One line of a sheet, 52px high. */
export function SheetItem({
    icon,
    label,
    detail,
    danger,
    onClick
}: {
    icon: ReactNode;
    label: string;
    detail?: string;
    danger?: boolean;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            onClick={() => {
                haptic(5);
                onClick();
            }}
            className={ui.cn(
                "flex min-h-[52px] w-full items-center gap-3 rounded-xl px-3 text-start text-[0.9375rem] active:bg-foreground/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [&_svg]:size-5 [&_svg]:shrink-0",
                danger ? "text-danger" : "text-foreground [&_svg]:text-muted-foreground"
            )}
        >
            {icon}
            <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
            {detail ? <span className="shrink-0 text-[0.8125rem] text-muted-foreground">{detail}</span> : null}
        </button>
    );
}
