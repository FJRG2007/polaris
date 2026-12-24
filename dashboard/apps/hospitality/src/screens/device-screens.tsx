"use client";
/**
 * What a handheld, till or kitchen screen shows at `/hospitality-link`: the
 * code to type on the Devices tab while it is not linked, and straight away
 * the work screen of its role (`model/device-roles`) once it is. Nobody signs
 * in on the device; it acts for its venue only, and the server refuses any
 * work outside its role. It stays on the address it was opened from; it moves
 * to a proven LAN address of this Polaris (`useMoveToLan`) only when the device
 * chose the local network in its View menu, or when it was opened on a bare IP
 * with no domain to keep.
 */
import { StaffGate } from "./staff-gate";
import { TOUCH, TOUCH_PAGE } from "./touch";
import { DegradedBanner } from "./connection";
import { PrintAgent } from "./print-agent";
import { DeviceSettingsPage, ViewPrefsRoot } from "./view-menu";
import { DEVICE_FRAME, STRIP_ROW, TAB_STRIP, WorkArea } from "./frame";
import { useHospitalityT } from "./i18n";
import { ServiceScreen } from "./service-screen";
import { KitchenScreen } from "./kitchen-screen";
import { ExpoScreen } from "./expo-screen";
import { CallingScreen } from "./calling-screen";
import { DeliveryScreen } from "./delivery-screen";
import { CustomerDisplay } from "./customer-display";
import { ReservationsScreen } from "./reservations-screen";
import { ClockTerminal } from "./clock-screen";
import { KioskScreen } from "./kiosk-screen";
import { TillScreen } from "./till-screen";
import { useEffect, useRef, useState } from "react";
import { CopyValue } from "./copy-value";
import { MonitorCog } from "lucide-react";
import { Button, Card, CardBody, CardHeader, Skeleton, ToastProvider } from "@polaris/ui";
import { approveLink, displayUserCode } from "../model/device-link";
import { hostUi } from "@polaris/app-host/client";
import { readCarry } from "../model/device-carry";
import { DeviceRolePanel } from "./device-role-panel";
import type { StaffMode } from "../model/staff-mode";
import { DeviceGrants } from "./device-grants";
import { useAddresses, useMoveToLan } from "./lan-address";
import { useDevicePageKept } from "./device-offline";
import { worksOf, type DeviceRole, type DeviceWork as Work } from "../model/device-roles";

type Started = { readonly deviceCode: string; readonly userCode: string; readonly interval: number };

async function step(body: object): Promise<Record<string, unknown>> {
    const response = await fetch("/api/hospitality/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
    });
    return (await response.json().catch(() => ({}))) as Record<string, unknown>;
}

export function LinkScreen() {
    const t = useHospitalityT();
    const [link, setLink] = useState<Started | null>(null);
    const [failed, setFailed] = useState(false);
    const [round, setRound] = useState(0);
    /** Arrived from the internet address with a carry: redeemed instead of asking for a code. */
    const [carrying, setCarrying] = useState<boolean | null>(null);
    useMoveToLan(useAddresses(), false);
    useDevicePageKept();

    useEffect(() => {
        const carry = readCarry(window.location.hash);
        if (!carry) return setCarrying(false);
        setCarrying(true);
        history.replaceState(null, "", window.location.pathname);
        step({ step: "redeem", carry })
            .then((answer) => (answer.status === "approved" ? window.location.reload() : setCarrying(false)))
            .catch(() => setCarrying(false));
    }, []);

    useEffect(() => {
        if (carrying !== false) return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        setFailed(false);
        setLink(null);
        step({ step: "start" })
            .then((answer) => {
                if (stopped) return;
                if (typeof answer.deviceCode !== "string" || typeof answer.userCode !== "string") return setFailed(true);
                const started = { deviceCode: answer.deviceCode, userCode: answer.userCode, interval: Number(answer.interval) || 4000 };
                setLink(started);
                let wait = started.interval;
                const poll = () => {
                    timer = setTimeout(async () => {
                        const polled = await step({ step: "poll", deviceCode: started.deviceCode }).catch(() => ({ status: "pending" }));
                        if (stopped) return;
                        if (polled.status === "approved") return window.location.reload();
                        // A new code once this one has expired or was used elsewhere.
                        if (polled.status === "expired" || polled.status === "used") return setRound((n) => n + 1);
                        if (polled.status === "slowDown") wait += started.interval;
                        poll();
                    }, wait);
                };
                poll();
            })
            .catch(() => !stopped && setFailed(true));
        return () => {
            stopped = true;
            if (timer) clearTimeout(timer);
        };
    }, [round, carrying]);

    return (
        <main className="flex min-h-dvh min-w-0 flex-col items-center justify-center bg-background safe-p-4">
            <Card data-link-card className="flex w-full min-w-0 max-w-md flex-col">
                <CardHeader className="gap-1 px-5 py-4">
                    <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t(carrying ? "link.moving" : "link.title")}</h1>
                    <p className="text-sm text-muted-foreground">{t(carrying ? "link.movingHint" : "link.hint")}</p>
                </CardHeader>
                <CardBody className="flex min-w-0 flex-col gap-4 px-5">
                    {failed ? (
                        <div className="flex flex-col items-start gap-3">
                            <p className="text-sm text-danger" role="alert">{t("link.failed")}</p>
                            <Button className={TOUCH} onClick={() => setRound((n) => n + 1)}>
                                {t("link.retry")}
                            </Button>
                        </div>
                    ) : link && !carrying ? (
                        <div className="flex min-w-0 flex-col items-center gap-4 sm:flex-row sm:items-center sm:gap-5">
                            <div className="flex w-full min-w-0 flex-col gap-1.5">
                                <span className="text-xs font-medium text-muted-foreground">{t("link.code")}</span>
                                <div className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-muted/40 py-2 ps-3 pe-1.5">
                                    <output data-link-code aria-live="polite" aria-label={t("link.code")} className="min-w-0 whitespace-nowrap font-mono text-xl font-semibold tracking-[0.12em] tabular-nums">
                                        {displayUserCode(link.userCode)}
                                    </output>
                                    <CopyValue value={displayUserCode(link.userCode)} label={t("link.code")} />
                                </div>
                            </div>
                            <LinkQr code={link.userCode} />
                        </div>
                    ) : (
                        <Skeleton className="h-[148px] w-full rounded-md" aria-label={t("link.code")} />
                    )}
                    <p className="text-xs text-muted-foreground">{t("link.expires")}</p>
                </CardBody>
            </Card>
        </main>
    );
}

/**
 * The same code as a QR: a manager scans it with their phone and lands on the
 * Devices tab with the code already typed, so linking is naming the device and
 * one tap. It points at the address this device reached Polaris on, which the
 * phone on the same network reaches too. Drawn at the size of Polaris' own
 * sign-in QR (`oauth/login/qr-panel`).
 */
function LinkQr({ code }: { code: string }) {
    const t = useHospitalityT();
    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    if (!QRCodeSVG) return null;
    const href = approveLink(window.location.origin, code);
    return (
        <figure className="flex shrink-0 flex-col items-center gap-2">
            <div className="rounded-lg bg-white p-3" role="img" aria-label={t("link.qr")}>
                <QRCodeSVG value={href} size={148} />
            </div>
            <figcaption className="max-w-[12rem] text-center text-xs text-muted-foreground">{t("link.qrHint")}</figcaption>
        </figure>
    );
}

const WORK_KEY = "hospitality:device-work";

function readWork(works: readonly Work[]): Work {
    try {
        const kept = localStorage.getItem(WORK_KEY);
        return works.find((x) => x === kept) ?? works[0]!;
    } catch {
        return works[0]!;
    }
}

/** A linked device: the first screen of its role at once, and a switch between that role's screens only. */
export function DeviceWork(props: { name: string; role: DeviceRole; staffMode: StaffMode; customerScreen: boolean }) {
    const t = useHospitalityT();
    const works = worksOf(props.role);
    const [work, setWork] = useState<Work>(works[0]!);
    const [settings, setSettings] = useState(false);
    const read = useRef(false);
    useMoveToLan(useAddresses(), true);
    useDevicePageKept();
    useEffect(() => {
        if (read.current) return;
        read.current = true;
        setWork(readWork(works));
    }, [works]);
    const choose = (next: Work) => {
        setSettings(false);
        setWork(next);
        try {
            localStorage.setItem(WORK_KEY, next);
        } catch {
            // Remembering is a convenience; the switch still works.
        }
    };
    // The counter's kiosk is the guests' screen: full screen, no switch, nothing of the staff's.
    if (props.role === "kiosk") {
        return (
            <ToastProvider>
                <div className={`${DEVICE_FRAME} ${TOUCH_PAGE}`}>
                    <KioskScreen />
                </div>
            </ToastProvider>
        );
    }
    return (
        <ToastProvider>
            <DeviceGrants role={props.role}>
            <div className={`${DEVICE_FRAME} ${TOUCH_PAGE}`}>
                <div className={STRIP_ROW}>
                <nav className={`${TAB_STRIP} flex-1 border-b-0`} aria-label={t("tabs.label")}>
                    {works.length > 1 ? works.map((x) => (
                        <Button key={x} className={TOUCH} variant={x === work && !settings ? "secondary" : "ghost"} aria-pressed={x === work && !settings} onClick={() => choose(x)}>
                            {t(`tabs.${x}`)}
                        </Button>
                    )) : <span className="px-1 text-sm font-medium">{t(`tabs.${works[0]!}`)}</span>}
                    <span className="ms-auto min-w-0 truncate text-xs text-muted-foreground" title={`${props.name} · ${t(`devices.roles.${props.role}`)}`}>
                        {props.name} · {t(`devices.roles.${props.role}`)}
                    </span>
                    <Button className={TOUCH} variant={settings ? "secondary" : "ghost"} aria-pressed={settings} aria-label={t("view.title")} title={t("view.title")} onClick={() => setSettings(true)}>
                        <MonitorCog aria-hidden />
                        <span className="max-md:sr-only">{t("view.button")}</span>
                    </Button>
                </nav>
                <ViewPrefsRoot />
                </div>
                <DegradedBanner />
                <PrintAgent />
                <WorkArea tab={settings ? "settings" : work}>
                    {settings ? (
                        <DeviceSettingsPage extra={<DeviceRolePanel role={props.role} staffMode={props.staffMode} customerScreen={props.customerScreen} />} />
                    ) : work === "till" ? (
                        <StaffGate>
                            <TillScreen manager={false} device />
                        </StaffGate>
                    ) : work === "kitchen" ? (
                        <KitchenScreen />
                    ) : work === "pass" ? (
                        <ExpoScreen />
                    ) : work === "calling" ? (
                        <CallingScreen />
                    ) : work === "delivery" ? (
                        <DeliveryScreen manager={false} />
                    ) : work === "reservations" ? (
                        <ReservationsScreen />
                    ) : work === "display" ? (
                        <CustomerDisplay />
                    ) : work === "clock" ? (
                        <ClockTerminal />
                    ) : (
                        <StaffGate>
                            <ServiceScreen manager={false} />
                        </StaffGate>
                    )}
                </WorkArea>
            </div>
            </DeviceGrants>
        </ToastProvider>
    );
}
