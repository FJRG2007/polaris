"use client";

/**
 * Renders into the app-shell header slot, right of the app switcher.
 *
 * A screen whose whole purpose is scoped to one thing - a Deploy project, a
 * firewall scope - puts that chooser here rather than at the top of its own body,
 * so it reads as part of the chrome and stays put while the content below changes.
 *
 * The slot is a plain div the shell renders, so nothing is portalled until after
 * mount. That is the point: it keeps the server render free of any dependency on a
 * DOM node the client owns.
 *
 * Choosers are passed as `scopes` so the bar draws them the same way for every
 * screen, wide or narrow: inline where the bar has room, and where it does not, one
 * compact button naming what is chosen. With one chooser that button opens it in a
 * sheet; with several it opens a screen with each one stacked under its label, full
 * width. A screen hands over its controls and never writes a narrow layout of its own.
 */

import { createPortal } from "react-dom";
import { ChevronsUpDown } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Dialog, DialogContent, DialogHeader, DialogScreen, DialogTitle } from "@polaris/ui";

/** One chooser in the bar: what it is called, the control itself, and what it is set to now. */
export interface HeaderScope {
    readonly key: string;
    /** What the chooser picks ("Project", "Environment"), shown above it on a narrow screen. */
    readonly label: string;
    readonly control: ReactNode;
    /** The current choice's name, for the narrow button; empty while it is still loading. */
    readonly value: string;
}

/** The separator the bar puts between its parts. */
function Slash({ className = "" }: { className?: string }) {
    return <span className={`text-muted-foreground/40 ${className}`.trim()}>/</span>;
}

/**
 * The narrow bar's button and what it opens. A single chooser closes its sheet
 * once its value changes, since picking is the whole job; several stay open,
 * because changing one is often the step before changing the next.
 */
function ScopeSheet({ scopes }: { scopes: readonly HeaderScope[] }) {
    const t = useTranslations("components");
    const [open, setOpen] = useState(false);
    const single = scopes.length === 1 ? scopes[0] : null;
    const current = scopes.map((scope) => scope.value).filter(Boolean).join(" / ");
    const singleValue = single?.value;
    const seen = useRef(singleValue);
    useEffect(() => {
        if (seen.current !== singleValue) setOpen(false);
        seen.current = singleValue;
    }, [singleValue]);
    // An entry that navigates without changing the value ("New venue") opens its own dialog; one at a time.
    const openedAt = useRef("");
    useEffect(() => {
        if (open && single && openedAt.current && openedAt.current !== window.location.href) setOpen(false);
    });

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <Button
                type="button"
                variant="ghost"
                size="sm"
                data-header-scopes-trigger=""
                className="min-w-0 max-w-56 shrink gap-1.5 px-1.5 tb-md:hidden"
                title={current}
                aria-label={t("headerScopes.open", { current })}
                aria-haspopup="dialog"
                onClick={() => {
                    openedAt.current = window.location.href;
                    setOpen(true);
                }}
            >
                <span className="min-w-0 truncate font-medium">{current || (single?.label ?? t("headerScopes.title"))}</span>
                <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Button>
            {single ? (
                <DialogContent aria-describedby={undefined} className="flex max-w-md flex-col gap-4">
                    <DialogHeader>
                        <DialogTitle>{single.label}</DialogTitle>
                    </DialogHeader>
                    <div data-header-scope={single.key} className="flex w-full min-w-0 items-center gap-2">
                        {single.control}
                    </div>
                </DialogContent>
            ) : (
                <DialogScreen aria-describedby={undefined} title={t("headerScopes.title")}>
                    {scopes.map((scope) => (
                        <div key={scope.key} data-header-scope={scope.key} className="flex min-w-0 flex-col gap-1.5">
                            <span className="text-sm text-muted-foreground">{scope.label}</span>
                            <div className="flex w-full min-w-0 items-center gap-2">{scope.control}</div>
                        </div>
                    ))}
                </DialogScreen>
            )}
        </Dialog>
    );
}

/**
 * `children` go into the bar as they are. `scopes` are the screen's choosers,
 * drawn inline or behind the narrow button; `actions` follow them at every width,
 * so a button that opens a dialog of its own is never inside the sheet.
 */
export function HeaderPortal({
    children,
    scopes,
    actions
}: {
    children?: ReactNode;
    scopes?: readonly HeaderScope[];
    actions?: ReactNode;
}) {
    const [target, setTarget] = useState<HTMLElement | null>(null);
    useEffect(() => {
        setTarget(document.getElementById("polaris-header-slot"));
    }, []);
    if (!target) return null;
    const shown = scopes?.filter((scope) => scope.control !== null && scope.control !== undefined) ?? [];
    return createPortal(
        <>
            {children}
            {shown.length > 0 ? (
                <>
                    <Slash />
                    <span data-header-scopes-inline="" className="hidden min-w-0 items-center gap-2 tb-md:flex">
                        {shown.map((scope, index) => (
                            <Fragment key={scope.key}>
                                {index > 0 ? <Slash /> : null}
                                {scope.control}
                            </Fragment>
                        ))}
                    </span>
                    <ScopeSheet scopes={shown} />
                </>
            ) : null}
            {actions}
        </>,
        target
    );
}
