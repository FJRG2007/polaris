"use client";

/**
 * The pieces every Finance screen is built from: the page frame with the
 * shelf it was drawn for, a form dialog whose Save waits for a valid form,
 * a labelled field, a skeleton shaped like a list of rows, and a signed
 * amount coloured by direction.
 */

import { useState, type ReactNode } from "react";
import { ShelfContext, useFinanceT, useMoney } from "./i18n";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, PAGE_BLEED, Skeleton, cn, useToast } from "@polaris/ui";

export function FinanceFrame(props: { title: string; hint: string; shelf: string; actions?: ReactNode; children: ReactNode }) {
    return (
        <ShelfContext.Provider value={props.shelf}>
            <div className={`${PAGE_BLEED} flex flex-col`}>
                <div className="flex min-h-11 min-w-0 shrink-0 items-center gap-2 border-b px-3">
                    <h1 className="min-w-0 truncate text-sm font-semibold" title={props.title}>
                        {props.title}
                    </h1>
                    <p className="hidden min-w-0 flex-1 truncate text-sm text-muted-foreground sm:block" title={props.hint}>
                        {props.hint}
                    </p>
                    <div className="ms-auto flex shrink-0 items-center gap-2">{props.actions}</div>
                </div>
                <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
                    <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-4 p-4 sm:p-6">{props.children}</div>
                </div>
            </div>
        </ShelfContext.Provider>
    );
}

export function FormDialog(props: { title: string; ready: boolean; submit: () => Promise<unknown>; onClose: () => void; children: ReactNode; submitLabel?: string }) {
    const t = useFinanceT();
    const toast = useToast();
    const [pending, setPending] = useState(false);
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{props.title}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex min-h-0 flex-1 flex-col"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!props.ready || pending) return;
                        setPending(true);
                        props
                            .submit()
                            .then(props.onClose)
                            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
                            .finally(() => setPending(false));
                    }}
                >
                    <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-1 pb-1">{props.children}</div>
                    <DialogFooter className="mt-4 shrink-0">
                        <Button type="button" variant="ghost" onClick={props.onClose}>
                            {t("actions.cancel")}
                        </Button>
                        <Button type="submit" aria-disabled={!props.ready || pending} className={props.ready ? undefined : "opacity-60"}>
                            {props.submitLabel ?? t("actions.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

export function Field({ label, required, error, children }: { label: string; required?: boolean; error?: string | null; children: ReactNode }) {
    return (
        <label className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium">
                {label}
                {required ? " *" : ""}
            </span>
            {children}
            {error ? <span className="text-xs text-destructive">{error}</span> : null}
        </label>
    );
}

/** The sketch of a list while its first answer is on its way: rows the height of the real ones. */
export function RowsSkeleton({ rows = 6 }: { rows?: number }) {
    return (
        <div className="flex flex-col divide-y rounded-lg border" aria-busy="true">
            {Array.from({ length: rows }, (_, index) => (
                <div key={index} className="flex items-center gap-3 px-3 py-2.5">
                    <Skeleton className="h-4 w-20 shrink-0" />
                    <Skeleton className="h-4 min-w-0 flex-1" />
                    <Skeleton className="h-4 w-16 shrink-0" />
                </div>
            ))}
        </div>
    );
}

/** An amount with its direction: money out in the destructive tone with a minus, money in in the success one. */
export function Amount({ cents, currency, direction, className }: { cents: number; currency: string; direction: "in" | "out" | "neutral"; className?: string }) {
    const money = useMoney();
    const text = money(direction === "out" ? -Math.abs(cents) : Math.abs(cents), currency);
    return (
        <span
            className={cn(
                "shrink-0 whitespace-nowrap font-mono tabular-nums",
                direction === "out" ? "text-destructive" : direction === "in" ? "text-emerald-600 dark:text-emerald-400" : "",
                className
            )}
        >
            {text}
        </span>
    );
}

/** A read's failure where its list would be, with the way to try again. */
export function ReadFailed({ message, retry }: { message: string; retry: () => void }) {
    const t = useFinanceT();
    return (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-destructive/40 p-4 text-sm">
            <p>{message}</p>
            <Button variant="outline" size="sm" onClick={retry}>
                {t("actions.retry")}
            </Button>
        </div>
    );
}
