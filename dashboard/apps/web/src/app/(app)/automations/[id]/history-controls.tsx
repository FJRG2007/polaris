"use client";

/**
 * Undo and redo for the editor, the same in every view: two buttons in its
 * toolbar, the keys on the whole page, and how a step's fields say a change is
 * their own starting setting rather than something to take back.
 */

import { Redo2, Undo2 } from "lucide-react";
import { createContext, useEffect, useState } from "react";
import { Button, applePlatform, formatShortcut } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** Runs a change that is not an undo step (`DraftHistory.silently`). */
export const SilentChange = createContext<(work: () => void) => void>((work) => work());

export function HistoryButtons({
    canUndo,
    canRedo,
    undo,
    redo
}: {
    readonly canUndo: boolean;
    readonly canRedo: boolean;
    readonly undo: () => void;
    readonly redo: () => void;
}) {
    const t = useTranslations("automations");
    // The server prints the PC keys; a Mac corrects them once it is running.
    const [apple, setApple] = useState(false);
    useEffect(() => setApple(applePlatform()), []);
    const buttons = [
        { label: t("canvas.menu.undo"), keys: "Mod+Z", can: canUndo, run: undo, Icon: Undo2 },
        { label: t("canvas.menu.redo"), keys: "Mod+Shift+Z", can: canRedo, run: redo, Icon: Redo2 }
    ];
    return (
        <div className="flex shrink-0 items-center gap-1">
            {buttons.map(({ label, keys, can, run, Icon }) => (
                <Button
                    key={keys}
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={!can}
                    aria-label={label}
                    title={`${label} (${formatShortcut(keys, apple)})`}
                    onClick={run}
                >
                    <Icon aria-hidden="true" />
                </Button>
            ))}
        </div>
    );
}

/** Where the keys belong to what is being typed, or to a dialog over the editor. */
const KEEPS_KEYS = [
    "textarea",
    "select",
    '[contenteditable]:not([contenteditable="false"])',
    '[role="dialog"]',
    '[role="alertdialog"]',
    'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="range"])'
].join(", ");

/** Ctrl/Cmd+Z, and Ctrl/Cmd+Shift+Z or Ctrl+Y, anywhere on the page. */
export function useHistoryKeys(enabled: boolean, undo: () => void, redo: () => void): void {
    useEffect(() => {
        if (!enabled) return;
        const onKey = (event: KeyboardEvent) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
            const key = event.key.toLowerCase();
            if (key !== "z" && key !== "y") return;
            if (event.defaultPrevented) return;
            if (event.target instanceof Element && event.target.closest(KEEPS_KEYS)) return;
            event.preventDefault();
            if (key === "y" || event.shiftKey) redo();
            else undo();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [enabled, undo, redo]);
}
