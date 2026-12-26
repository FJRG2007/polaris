"use client";

/**
 * The permission mode in Polar's composer, always in reach: a chip that names
 * the mode, a menu to pick another, and Shift+Tab to move to the next one, as
 * in Claude Code. Bypass asks once in a dialog before it turns on. The server
 * holds the mode under the administrator's cap and refuses anything above it;
 * a mode the cap rules out is shown disabled with the reason.
 *
 * The last mode read is kept in localStorage and shown at once; the server's
 * answer replaces it when it differs. A change shows at once and goes back if
 * the server refuses it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ShieldCheck, ShieldAlert, ShieldOff } from "lucide-react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger
} from "@polaris/ui";
import * as perm from "@/lib/polar/permission-mode";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PromptInputButton } from "@/components/polar/elements/prompt-input";

const CACHE_KEY = "polar.permissionMode";

interface ModeState {
    mode: perm.PermissionMode;
    cap: perm.PermissionMode;
}

/** A mode and cap as stored or answered, or null when it does not read as one. */
function modeStateOf(raw: unknown): ModeState | null {
    const value = raw && typeof raw === "object" ? (raw as Partial<ModeState>) : {};
    const mode = perm.permissionModeSchema.safeParse(value.mode);
    const cap = perm.permissionModeSchema.safeParse(value.cap);
    return mode.success && cap.success ? { mode: mode.data, cap: cap.data } : null;
}

function cached(): ModeState | null {
    try {
        return modeStateOf(JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null"));
    } catch {
        return null;
    }
}

function remember(state: ModeState): void {
    try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(state));
    } catch {
        // A full or blocked store only costs the instant first paint.
    }
}

const FRESH_MS = 30_000;
let shared: { at: number; answer: Promise<ModeState | null> } | null = null;

/** The mode and cap from the server, one request for every caller within a short window. */
function loadModeState(): Promise<ModeState | null> {
    if (shared && Date.now() - shared.at < FRESH_MS) return shared.answer;
    const answer = fetch("/api/polar/permissions")
        .then((response) => (response.ok ? (response.json() as Promise<unknown>) : null))
        .then((found) => {
            const next = modeStateOf(found);
            if (next) remember(next);
            return next;
        })
        .catch(() => null);
    shared = { at: Date.now(), answer };
    return answer;
}

/**
 * Whether an "Always" answer can be stored under the administrator's cap: below
 * Bypass a trusted site is never kept, so the card does not offer it. Unknown
 * reads as no.
 */
export function useTrustAllowed(): boolean {
    const [cap, setCap] = useState<perm.PermissionMode | null>(null);
    useEffect(() => {
        setCap(cached()?.cap ?? null);
        let live = true;
        void loadModeState().then((next) => {
            if (live && next) setCap(next.cap);
        });
        return () => {
            live = false;
        };
    }, []);
    return cap !== null && perm.trustAllowed(cap);
}

const ICONS = { ask: ShieldCheck, auto: ShieldAlert, bypass: ShieldOff } as const;

export function PermissionModeSwitch({
    disabled,
    registerCycle
}: {
    disabled?: boolean;
    /** Hands the composer the Shift+Tab step. */
    registerCycle?: (cycle: () => void) => void;
}) {
    const t = useTranslations("polar");
    const [state, setState] = useState<ModeState | null>(null);
    const [confirming, setConfirming] = useState(false);
    const [failed, setFailed] = useState(false);
    const latest = useRef<ModeState | null>(null);
    latest.current = state;

    useEffect(() => {
        setState(cached());
        let live = true;
        void loadModeState().then((next) => {
            if (!live || !next) return;
            setState((now) => (now?.mode === next.mode && now.cap === next.cap ? now : next));
        });
        return () => {
            live = false;
        };
    }, []);

    const apply = useCallback(async (mode: perm.PermissionMode) => {
        const before = latest.current;
        if (!before || before.mode === mode || !perm.modeAllowed(mode, before.cap)) return;
        setFailed(false);
        setState({ ...before, mode });
        const response = await fetch("/api/polar/permissions", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ mode })
        }).catch(() => null);
        const next = response?.ok ? modeStateOf(await response.json().catch(() => null)) : null;
        if (!next) {
            setState(before);
            setFailed(true);
            return;
        }
        remember(next);
        shared = { at: Date.now(), answer: Promise.resolve(next) };
        setState(next);
    }, []);

    const pick = useCallback(
        (mode: perm.PermissionMode) => {
            if (mode === "bypass") setConfirming(true);
            else void apply(mode);
        },
        [apply]
    );

    useEffect(() => {
        registerCycle?.(() => {
            const now = latest.current;
            if (now) pick(perm.nextMode(now.mode, now.cap));
        });
    }, [registerCycle, pick]);

    if (!state) return null;
    const Icon = ICONS[state.mode];
    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild disabled={disabled}>
                    <PromptInputButton
                        label={t("permissionMode.switch")}
                        // As wide as its word: the icon square cut it to a letter.
                        size="sm"
                        title={`${t(`permissionMode.modes.${state.mode}`)} - ${t("permissionMode.switch")}`}
                        className={`min-w-0 gap-1 px-2 ${state.mode === "bypass" ? "text-warning-ink" : ""}`}
                    >
                        <Icon />
                        <span className="max-w-[8rem] truncate text-xs">
                            {t(`permissionMode.modes.${state.mode}`)}
                        </span>
                    </PromptInputButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    side="top"
                    align="start"
                    className="w-80 max-w-[calc(100vw-2rem)]"
                >
                    {perm.PERMISSION_MODES.map((mode) => {
                        const allowed = perm.modeAllowed(mode, state.cap);
                        const ModeIcon = ICONS[mode];
                        return (
                            <DropdownMenuItem
                                key={mode}
                                disabled={!allowed}
                                onSelect={() => pick(mode)}
                                className="items-start"
                            >
                                <ModeIcon className="mt-0.5" />
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="min-w-0 truncate">
                                        {t(`permissionMode.modes.${mode}`)}
                                    </span>
                                    <span className="text-xs text-muted-foreground">
                                        {allowed
                                            ? t(`permissionMode.hints.${mode}`)
                                            : t("permissionMode.capped", {
                                                  mode: t(`permissionMode.modes.${state.cap}`)
                                              })}
                                    </span>
                                </span>
                                {mode === state.mode ? <Check className="mt-0.5 shrink-0" /> : null}
                            </DropdownMenuItem>
                        );
                    })}
                </DropdownMenuContent>
            </DropdownMenu>
            {failed ? (
                <p role="alert" className="px-2 pt-1 text-xs text-danger">
                    {t("permissionMode.failed")}
                </p>
            ) : null}
            <Dialog open={confirming} onOpenChange={setConfirming}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("permissionMode.bypassTitle")}</DialogTitle>
                        <DialogDescription>{t("permissionMode.bypassBody")}</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
                            {t("permissionMode.cancel")}
                        </Button>
                        <Button
                            type="button"
                            variant="danger"
                            onClick={() => {
                                setConfirming(false);
                                void apply("bypass");
                            }}
                        >
                            {t("permissionMode.bypassConfirm")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
