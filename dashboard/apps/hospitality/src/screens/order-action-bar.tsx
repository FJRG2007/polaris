"use client";

/**
 * The bar along the foot of an open check: an icon over a word for every
 * action, at thumb height on a handheld. The secondary actions scroll sideways
 * when they do not fit (never clipped, never squeezed); the main one - Send or
 * Charge - stays pinned at the end, where the thumb rests. The scrolling part is
 * a `ScrollRow`, so its ends fade while there is more past them: a label cut by
 * the edge with nothing saying the row moves is what read as broken.
 */

import { cn, ScrollRow } from "@polaris/ui";
import { TOUCH_TALL } from "./touch";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export interface BarAction {
    readonly id: string;
    readonly icon: LucideIcon;
    readonly label: string;
    readonly onClick: () => void;
    readonly disabled?: boolean;
    /** Why it cannot be used now, said on hover and to a screen reader. */
    readonly reason?: string;
    readonly danger?: boolean;
    /** Lit: the mode or choice it stands for is on. */
    readonly pressed?: boolean;
    /** A pinned action drawn filled; only one is, at a time (Send while there is something new, else Charge). */
    readonly filled?: boolean;
}

/** Every action button's shape; the bar's own More menu trigger uses it too, so they line up. */
export const BAR_BUTTON = "flex w-[4.75rem] shrink-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-center text-xs font-medium leading-tight outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring";

/**
 * An action that cannot be used now: grayed, no hover, and never in its danger
 * color - a red Remove that does nothing read as half on.
 */
const OFF = "cursor-not-allowed text-muted-foreground opacity-60 hover:bg-transparent";

/** One action: the icon over its word, the word wrapping to two lines before it is cut. */
export function BarButton({ action, primary = false }: { action: BarAction; primary?: boolean }) {
    const Icon = action.icon;
    const hint = action.disabled && action.reason ? action.reason : undefined;
    return (
        <button
            type="button"
            data-bar-action={action.id}
            // The screen's one main action, for the layout check that it is always in sight.
            data-primary-action={primary && action.filled ? "" : undefined}
            // Focusable while off, so the reason it is off can be read and heard.
            aria-disabled={action.disabled || undefined}
            aria-pressed={action.pressed}
            title={hint ?? action.label}
            aria-label={hint ? `${action.label}. ${hint}` : undefined}
            onClick={() => !action.disabled && action.onClick()}
            className={cn(
                BAR_BUTTON,
                TOUCH_TALL,
                primary
                    ? cn(
                          "w-auto min-w-[5.5rem] px-4 sm:min-w-28",
                          action.disabled
                              ? "border border-border bg-muted"
                              : action.filled
                                ? "bg-primary text-primary-foreground hover:bg-primary/90"
                                : "border border-border text-foreground hover:bg-muted"
                      )
                    : action.danger && !action.disabled
                      ? "text-danger-ink hover:bg-danger-soft"
                      : "text-foreground hover:bg-muted",
                action.pressed && !primary && "bg-muted",
                action.disabled && OFF
            )}
        >
            <Icon className="size-5 shrink-0" aria-hidden />
            <span className="line-clamp-2 max-w-full whitespace-normal break-words">{action.label}</span>
        </button>
    );
}

export function OrderActionBar(props: { label: string; actions: readonly BarAction[]; primary: readonly BarAction[]; children?: ReactNode; className?: string }) {
    return (
        // The foot clears the home indicator: the app's own inset when the shell sets one, else the device's.
        <nav aria-label={props.label} data-order-actions className={cn("flex min-w-0 shrink-0 items-stretch gap-2 border-t bg-background px-2 pb-[max(0.5rem,env(safe-area-inset-bottom),var(--safe-bottom,0px))] pt-2", props.className)}>
            <ScrollRow as="ul" data-order-actions-scroll className="no-scrollbar flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto overscroll-x-contain">
                {props.actions.map((action) => (
                    <li key={action.id} className="flex">
                        <BarButton action={action} />
                    </li>
                ))}
                {props.children}
            </ScrollRow>
            {props.primary.length > 0 ? (
                <div className="flex shrink-0 items-stretch gap-2 border-s ps-2">
                    {props.primary.map((action) => (
                        <BarButton key={action.id} action={action} primary />
                    ))}
                </div>
            ) : null}
        </nav>
    );
}
