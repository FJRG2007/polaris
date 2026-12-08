"use client";

/**
 * Who is serving on a shared handheld or till. With the venue's mode at
 * "none" (the default) it renders the service and nothing else. Otherwise the
 * service waits for a name: one tap on a big tile, and the PIN when the mode
 * asks for it. A slim bar then shows who is on the device, with Switch (and
 * Sign out in a shift). In tap and pin modes the device stays with its person
 * until it sits untouched for the venue's idle timeout (2 minutes unless set)
 * or someone taps Switch; asking again after each send is the venue's opt-in.
 *
 * Fails open: a device that cannot read the list (offline, an older server)
 * keeps serving under its own name rather than stopping service, and says so
 * in a banner so nobody wonders why orders carry the device's name.
 *
 * enigma:allow-no-breach-check - a 4-8 digit staff PIN, not an account
 * password; the server throttles wrong guesses (lib/staff.ts).
 */

import Link from "next/link";
import { TOUCH, TOUCH_TALL } from "./touch";
import { settingsHref } from "../model/settings-sections";
import { SWATCH } from "./swatch";
import { Button, cn, useToast } from "@polaris/ui";
import { PinPad, pinReady } from "./pin-pad";
import type { OnDutyView, ServerView } from "../lib/staff";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, LogOut, UserRound, Users } from "lucide-react";
import { goOffDutyAction, readOnDutyAction, takeOverAction } from "../actions/orders";
import { ORDER_SENT_EVENT, asksAfterSend, asksPin, asksWho, idleExpired, readIdleSeconds, signsOutAlone } from "../model/staff-mode";

const CACHE = "on-duty";
/** How often an idle device checks whether its person has walked away. */
const IDLE_TICK_MS = 5000;

/** A cached duty from an older build may lack the gate fields: read them total. */
function readCachedDuty(): OnDutyView | null {
    const cached = readCache<OnDutyView>(CACHE);
    if (!cached) return null;
    return { ...cached, idleSeconds: readIdleSeconds(cached.idleSeconds), askAfterSend: cached.askAfterSend === true };
}

/** `manager` adds a way to Settings > Staff where the list is empty; devices pass none. */
export function StaffGate({ children, manager = false }: { children: ReactNode; manager?: boolean }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [duty, setDuty] = useState<OnDutyView | null>(readCachedDuty);
    const [picking, setPicking] = useState(false);
    const [failed, setFailed] = useState(false);
    const remember = useCallback((next: OnDutyView) => {
        setDuty(next);
        writeCache(CACHE, next);
    }, []);

    // Read once when the screen opens; a tap or sign-out updates it from here.
    const loadFailed = useRef(t("errors.loadFailed"));
    useEffect(() => {
        unwrap(() => readOnDutyAction(), loadFailed.current)
            .then((answer) => {
                remember(answer.duty);
                setFailed(false);
            })
            // Fails open: the device serves under its own name, and the banner says so.
            .catch(() => setFailed(true));
    }, [remember]);

    const mode = duty?.mode ?? "none";
    const current = duty?.staff.find((s) => s.id === duty.current) ?? null;

    const offDuty = useCallback(() => {
        if (!duty) return;
        remember({ ...duty, current: null });
        unwrap(() => goOffDutyAction(), t("errors.saveFailed")).catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }));
    }, [duty, remember, t, toast]);

    const askAfterSend = asksAfterSend(mode, duty?.askAfterSend ?? false);
    useEffect(() => {
        if (!askAfterSend) return;
        const next = () => offDuty();
        window.addEventListener(ORDER_SENT_EVENT, next);
        return () => window.removeEventListener(ORDER_SENT_EVENT, next);
    }, [askAfterSend, offDuty]);

    // A tap or pin device left untouched gives its person up, so the next one to pick it up is asked.
    const idleSeconds = duty ? readIdleSeconds(duty.idleSeconds) : 0;
    const watching = signsOutAlone(mode) && current !== null && idleSeconds > 0;
    const lastActivity = useRef(Date.now());
    useEffect(() => {
        if (!watching) return;
        lastActivity.current = Date.now();
        const touched = () => {
            lastActivity.current = Date.now();
        };
        window.addEventListener("pointerdown", touched, true);
        window.addEventListener("keydown", touched, true);
        const tick = window.setInterval(() => {
            if (idleExpired(lastActivity.current, Date.now(), idleSeconds)) offDuty();
        }, IDLE_TICK_MS);
        return () => {
            window.removeEventListener("pointerdown", touched, true);
            window.removeEventListener("keydown", touched, true);
            window.clearInterval(tick);
        };
    }, [watching, idleSeconds, offDuty]);

    if (!duty) {
        if (!failed) return <>{children}</>;
        return (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <p role="status" className="shrink-0 border-b bg-surface px-3 py-1.5 text-sm text-muted-foreground">
                    {t("staff.unavailable")}
                </p>
                {children}
            </div>
        );
    }
    if (!asksWho(mode)) return <>{children}</>;
    if (!current || picking) {
        return (
            <StaffPicker
                duty={duty}
                manager={manager}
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

export function StaffPicker(props: { duty: OnDutyView; onPicked: (id: string) => void; onBack?: () => void; manager?: boolean }) {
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
        const ready = pinReady(pin) && !pending;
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
                <PinPad
                    pin={pin}
                    onPin={setPin}
                    error={error}
                    errorId="staff-pin-error"
                    autoFocus
                    onSubmit={() => {
                        if (ready) take(asking, pin);
                    }}
                    submit={
                        <Button type="submit" size="lg" className={TOUCH_TALL} disabled={!ready} aria-disabled={!ready}>
                            {t("staff.go")}
                        </Button>
                    }
                />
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
            {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
            {staff.length === 0 ? (
                <div className="flex flex-col items-center gap-2 p-6 text-center">
                    <UserRound className="size-8 text-muted-foreground" aria-hidden />
                    <p className="font-medium">{t("staff.none")}</p>
                    <p className="text-sm text-muted-foreground">{t("staff.noneHint")}</p>
                    {props.manager ? (
                        <Button asChild variant="outline" className={TOUCH}>
                            <Link href={settingsHref("staff")}>{t("staff.openSettings")}</Link>
                        </Button>
                    ) : null}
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
