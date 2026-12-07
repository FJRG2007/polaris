"use client";

/**
 * The keys this computer's own keyboard keeps for itself, sent to the remote
 * one with a click: the Windows key, Ctrl+Alt+Del, Alt+Tab and the rest. Each
 * is a whole chord (pressed in order, released in reverse) through the engine.
 */

import { useRemoteT } from "./i18n";
import { Keyboard } from "lucide-react";
import { chordEvents, type CapturedKey } from "./keyboard-capture";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@polaris/ui";

/** The shortcuts, by `KeyboardEvent.code`; null is Ctrl+Alt+Del, which the engine sends its own way. */
const SHORTCUTS = [
    { id: "ctrlAltDel", label: "Ctrl+Alt+Del", codes: null },
    { id: "win", label: "Win", codes: ["MetaLeft"] },
    { id: "altTab", label: "Alt+Tab", codes: ["AltLeft", "Tab"] },
    { id: "winR", label: "Win+R", codes: ["MetaLeft", "KeyR"] },
    { id: "esc", label: "Esc", codes: ["Escape"] },
    { id: "printScreen", label: "PrtSc", codes: ["PrintScreen"] },
    { id: "altF4", label: "Alt+F4", codes: ["AltLeft", "F4"] }
] as const;

const FUNCTION_KEYS = Array.from({ length: 12 }, (_, index) => `F${index + 1}`);

export function VirtualKeyboard({
    disabled,
    onKey,
    onCtrlAltDel
}: {
    disabled: boolean;
    onKey: (key: CapturedKey) => void;
    onCtrlAltDel: () => void;
}) {
    const t = useRemoteT();
    const press = (codes: readonly string[] | null) => {
        if (codes === null) onCtrlAltDel();
        else for (const key of chordEvents(codes)) onKey(key);
    };

    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button variant="ghost" size="sm" disabled={disabled} aria-label={t("session.keyboard.open")}>
                    <Keyboard className="size-4 shrink-0" aria-hidden />
                    <span className="hidden md:inline">{t("session.keyboard.open")}</span>
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="flex flex-col gap-3">
                <p className="text-xs text-muted-foreground">{t("session.keyboard.hint")}</p>
                <div className="flex flex-wrap gap-2" role="group" aria-label={t("session.keyboard.shortcuts")}>
                    {SHORTCUTS.map((shortcut) => (
                        <Button key={shortcut.id} variant="outline" size="xs" disabled={disabled} onClick={() => press(shortcut.codes)}>
                            {shortcut.codes === null ? t("session.ctrlAltDel") : shortcut.label}
                        </Button>
                    ))}
                </div>
                <div className="grid grid-cols-6 gap-2" role="group" aria-label={t("session.keyboard.functionKeys")}>
                    {FUNCTION_KEYS.map((code) => (
                        <Button key={code} variant="outline" size="xs" disabled={disabled} onClick={() => press([code])}>
                            {code}
                        </Button>
                    ))}
                </div>
            </PopoverContent>
        </Popover>
    );
}
