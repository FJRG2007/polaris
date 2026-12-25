"use client";

/**
 * One field of an item on a phone: the whole row copies, holding it (or "...")
 * offers the rest, and a value can be read out in large type.
 *
 * Copy buttons are plain buttons whose click writes the clipboard before
 * anything else happens: iOS Safari refuses a write made after an await.
 */

import { useState, type ReactNode } from "react";
import { copyText } from "@polaris/ui/clipboard";
import { useLongPress } from "../chat/long-press";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PhoneActionSheet, type VaultAction } from "./vault-phone";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle } from "@polaris/ui";
import { Check, Copy, Ellipsis, ExternalLink, Eye, EyeOff, Maximize2 } from "lucide-react";

export function PhoneField({
    label,
    value,
    secret = false,
    revealed = false,
    href = null,
    multiline = false,
    copied = false,
    note,
    onCopy,
    onReveal,
    onShown
}: {
    label: string;
    value: string;
    secret?: boolean;
    revealed?: boolean;
    href?: string | null;
    multiline?: boolean;
    copied?: boolean;
    note?: ReactNode;
    /** The item screen's own copy, which records the use. A field without one copies itself. */
    onCopy?: () => void;
    onReveal?: () => void;
    /** A hidden value was put on screen in large type. */
    onShown?: () => void;
}) {
    const t = useTranslations("vault");
    const [ownCopied, setOwnCopied] = useState(false);
    const [menu, setMenu] = useState(false);
    const [large, setLarge] = useState(false);
    const hold = useLongPress(() => setMenu(true));
    const done = copied || ownCopied;

    function copy(): void {
        if (onCopy) return onCopy();
        void copyText(value).then((ok) => {
            if (!ok) return;
            setOwnCopied(true);
            window.setTimeout(() => setOwnCopied(false), 2000);
        });
    }

    const actions: VaultAction[] = [
        { id: "copy", group: "value", label: t("app.copy"), icon: Copy, run: copy },
        ...(onReveal
            ? [
                  {
                      id: "reveal",
                      group: "value",
                      label: revealed ? t("app.hide") : t("app.show"),
                      icon: revealed ? EyeOff : Eye,
                      run: onReveal
                  }
              ]
            : []),
        {
            id: "large",
            group: "value",
            label: t("phone.largeType"),
            icon: Maximize2,
            run: () => {
                if (secret) onShown?.();
                setLarge(true);
            }
        },
        ...(href
            ? [{ id: "open", group: "value", label: t("app.menu.openWebsite"), icon: ExternalLink, href }]
            : [])
    ];

    const text = (
        <>
            <span
                className={`block text-xs ${done ? "text-success" : "text-muted-foreground"}`}
                aria-live="polite"
            >
                {done ? t("phone.copied") : label}
            </span>
            <span
                className={`block text-base ${href ? "text-primary" : "font-mono"} ${
                    multiline ? "whitespace-pre-wrap break-words" : "truncate"
                }`}
            >
                {secret ? "••••••••••••" : value}
            </span>
        </>
    );
    const surface =
        "min-h-14 min-w-0 select-none py-2 text-start active:bg-muted [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none]";

    return (
        <div className="flex min-w-0 items-center gap-1 pe-1 ps-3">
            <div className="min-w-0 flex-1">
                {href ? (
                    <a
                        {...hold}
                        href={href}
                        target="_blank"
                        rel="noreferrer noopener"
                        className={`block ${surface}`}
                    >
                        {text}
                    </a>
                ) : (
                    <button
                        type="button"
                        {...hold}
                        onClick={copy}
                        aria-label={t("app.copyNamed", { label })}
                        className={`block w-full ${surface}`}
                    >
                        {text}
                    </button>
                )}
                {note ? <div className="pb-2">{note}</div> : null}
            </div>
            {onReveal ? (
                <Button
                    size="icon"
                    variant="ghost"
                    className="size-11 shrink-0"
                    aria-label={revealed ? t("app.hideNamed", { label }) : t("app.showNamed", { label })}
                    onClick={onReveal}
                >
                    {revealed ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
                </Button>
            ) : null}
            {href ? (
                <Button
                    size="icon"
                    variant="ghost"
                    className="size-11 shrink-0"
                    aria-label={t("app.copyNamed", { label })}
                    onClick={copy}
                >
                    {done ? <Check className="size-5 text-success" /> : <Copy className="size-5" />}
                </Button>
            ) : null}
            <Button
                size="icon"
                variant="ghost"
                className="size-11 shrink-0"
                aria-label={t("phone.fieldOptions", { label })}
                onClick={() => setMenu(true)}
            >
                <Ellipsis className="size-5" />
            </Button>
            <PhoneActionSheet title={label} actions={menu ? actions : null} onClose={() => setMenu(false)} />
            <Dialog open={large} onOpenChange={setLarge}>
                <DialogContent aria-describedby={undefined}>
                    <DialogHeader>
                        <DialogTitle className="truncate">{label}</DialogTitle>
                    </DialogHeader>
                    <p className="max-h-[60dvh] overflow-y-auto overscroll-contain whitespace-pre-wrap break-all text-center font-mono text-3xl tracking-wide">
                        {value}
                    </p>
                </DialogContent>
            </Dialog>
        </div>
    );
}
