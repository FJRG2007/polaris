"use client";

/**
 * Who is serving on a shared handheld or till. With the venue's mode at
 * "none" (the default) it renders the service and nothing else. Otherwise the
 * service waits for a name: one tap on a big tile, and the PIN when the mode
 * asks for it. A slim bar then shows who is on the device, with Switch (and
 * Sign out in a shift). In tap and pin modes the device asks again after each
 * round reaches the kitchen.
 *
 * Fails open: a device that cannot read the list (offline, an older server)
 * keeps serving under its own name rather than stopping service.
 *
 * enigma:allow-no-breach-check - a 4-8 digit staff PIN, not an account
 * password; the server throttles wrong guesses (lib/staff.ts).
 */

import { TOUCH } from "./touch";
import { SWATCH } from "./swatch";
import { Button, Input, cn, useToast } from "@polaris/ui";
import type { OnDutyView, ServerView } from "../lib/staff";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Delete, LogOut, UserRound, Users } from "lucide-react";
import { goOffDutyAction, readOnDutyAction, takeOverAction } from "../actions/orders";
import { ORDER_SENT_EVENT, asksAfterSend, asksPin, asksWho } from "../model/staff-mode";

const CACHE = "on-duty";

export function StaffGate({ children }: { children: ReactNode }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [duty, setDuty] = useState<OnDutyView | null>(() => readCache<OnDutyView>(CACHE));
    const [picking, setPicking] = useState(false);
    const remember = useCallback((next: OnDutyView) => {
        setDuty(next);
        writeCache(CACHE, next);
    }, []);

    // Read once when the screen opens; a tap or sign-out updates it from here.
    const loadFailed = useRef(t("errors.loadFailed"));
    useEffect(() => {
        unwrap(() => readOnDutyAction(), loadFailed.current)
            .then((answer) => remember(answer.duty))
            // Fails open: the device serves under its own name.
            .catch(() => undefined);
    }, [remember]);

    const mode = duty?.mode ?? "none";
    const current = duty?.staff.find((s) => s.id === duty.current) ?? null;

    const offDuty = useCallback(() => {
        if (!duty) return;
        remember({ ...duty, current: null });
        unwrap(() => goOffDutyAction(), t("errors.saveFailed")).catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }));
    }, [duty, remember, t, toast]);

    useEffect(() => {
        if (!asksAfterSend(mode)) return;
        const next = () => offDuty();
        window.addEventListener(ORDER_SENT_EVENT, next);
        return () => window.removeEventListener(ORDER_SENT_EVENT, next);
    }, [mode, offDuty]);

    if (!duty || !asksWho(mode)) return <>{children}</>;
    if (!current || picking) {
        return (
            <StaffPicker
                duty={duty}
                onBack={current ? () => setPicking(false) : undefined}
                onPicked={(id) => {
                    remember({ ...duty, current: id });
                    setPicking(false);
                }}
            />
        );
    }
    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 shrink-0 items-center gap-2 border-b bg-surface px-3 py-1">
                <span className={cn("size-3 shrink-0 rounded-full", SWATCH[current.color] ?? SWATCH.slate)} aria-hidden />
                <span className="min-w-0 flex-1 truncate text-sm font-medium" title={current.name}>
                    {t("staff.serving", { name: current.name })}
                </span>
                <Button type="button" variant="outline" className={cn("shrink-0", TOUCH)} onClick={() => setPicking(true)}>
                    <Users aria-hidden /> {t("staff.switch")}
                </Button>
                {mode === "shift" ? (
                    <Button type="button" variant="ghost" className={cn("shrink-0", TOUCH)} onClick={offDuty}>
                        <LogOut aria-hidden /> <span className="max-sm:sr-only">{t("staff.signOut")}</span>
                    </Button>
                ) : null}
            </div>
            {children}
        </div>
    );
}

export function StaffPicker(props: { duty: OnDutyView; onPicked: (id: string) => void; onBack?: () => void }) {
    const t = useHospitalityT();
    const [asking, setAsking] = useState<ServerView | null>(null);
    const [pin, setPin] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);

    const take = (person: ServerView, typed?: string) => {
        setPending(true);
        setError(null);
        unwrap(() => takeOverAction({ staffId: person.id, ...(typed ? { pin: typed } : {}) }), t("errors.saveFailed"))
            .then(() => props.onPicked(person.id))
            .catch((caught: Error) => {
                setError(caught.message);
                setPin("");
            })
            .finally(() => setPending(false));
    };
    const pick = (person: ServerView) => {
        if (asksPin(props.duty.mode, person.hasPin)) {
            setAsking(person);
            setPin("");
            setError(null);
            return;
        }
        take(person);
    };

    if (asking) {
        const ready = /^\d{4,8}$/.test(pin) && !pending;
        const press = (digit: string) => setPin((p) => (p.length < 8 ? p + digit : p));
        return (
            <section className="flex min-h-0 min-w-0 flex-1 flex-col items-center gap-4 overflow-y-auto overscroll-contain p-4" aria-labelledby="staff-pin-title">
                <div className="flex w-full max-w-xs min-w-0 items-center gap-2">
                    <Button type="button" variant="ghost" size="icon" className={cn("shrink-0", TOUCH)} aria-label={t("staff.back")} onClick={() => setAsking(null)}>
                        <ArrowLeft aria-hidden />
                    </Button>
                    <h2 id="staff-pin-title" className="min-w-0 flex-1 truncate text-lg font-semibold" title={asking.name}>
                        {t("staff.pinFor", { name: asking.name })}
                    </h2>
                </div>
                <form
                    className="flex w-full max-w-xs flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (ready) take(asking, pin);
                    }}
                >
                    <Input
                        type="password"
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={8}
                        value={pin}
                        autoFocus
                        aria-label={t("staff.pin")}
                        aria-invalid={error !== null || undefined}
                        aria-describedby={error ? "staff-pin-error" : undefined}
                        className="h-14 text-center text-2xl tracking-[0.5em]"
                        onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                    />
                    {error ? (
                        <p id="staff-pin-error" role="alert" className="text-sm text-destructive">{error}</p>
                    ) : null}
                    <div className="grid grid-cols-3 gap-2">
                        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
                            <Button key={d} type="button" variant="outline" className="h-14 text-xl" onClick={() => press(d)}>
                                {d}
                            </Button>
                        ))}
                        <Button type="button" variant="ghost" className="h-14" aria-label={t("staff.erase")} onClick={() => setPin((p) => p.slice(0, -1))}>
                            <Delete aria-hidden />
                        </Button>
                        <Button type="button" variant="outline" className="h-14 text-xl" onClick={() => press("0")}>
                            0
                        </Button>
                        <Button type="submit" className="h-14" disabled={!ready} aria-disabled={!ready}>
                            {t("staff.go")}
                        </Button>
                    </div>
                </form>
            </section>
        );
    }

    const staff = props.duty.staff;
    return (
        <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4" aria-labelledby="staff-picker-title">
            <div className="flex min-w-0 items-center gap-2">
                {props.onBack ? (
                    <Button type="button" variant="ghost" size="icon" className={cn("shrink-0", TOUCH)} aria-label={t("staff.back")} onClick={props.onBack}>
                        <ArrowLeft aria-hidden />
                    </Button>
                ) : null}
                <h2 id="staff-picker-title" className="min-w-0 flex-1 truncate text-lg font-semibold">{t("staff.who")}</h2>
            </div>
            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
            {staff.length === 0 ? (
                <div className="flex flex-col items-center gap-2 p-6 text-center">
                    <UserRound className="size-8 text-muted-foreground" aria-hidden />
                    <p className="font-medium">{t("staff.none")}</p>
                    <p className="text-sm text-muted-foreground">{t("staff.noneHint")}</p>
                </div>
            ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {staff.map((s) => {
                        const blocked = props.duty.mode === "pin" && !s.hasPin;
                        return (
                            <button
                                key={s.id}
                                type="button"
                                disabled={pending || blocked}
                                onClick={() => pick(s)}
                                title={blocked ? t("staff.needsPin", { name: s.name }) : s.name}
                                className={cn(
                                    "flex min-h-20 min-w-0 flex-col items-start justify-center gap-1 rounded-lg border border-border bg-surface p-3 text-start shadow-sm active:scale-[0.98]",
                                    s.id === props.duty.current && "border-primary bg-primary/10",
                                    blocked && "opacity-50"
                                )}
                            >
                                <span className="flex w-full min-w-0 items-center gap-2">
                                    <span className={cn("size-3 shrink-0 rounded-full", SWATCH[s.color] ?? SWATCH.slate)} aria-hidden />
                                    <span className="min-w-0 flex-1 truncate text-lg font-semibold" title={s.name}>{s.name}</span>
                                </span>
                                {blocked ? <span className="w-full truncate text-xs text-muted-foreground">{t("staff.needsPinShort")}</span> : null}
                            </button>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
