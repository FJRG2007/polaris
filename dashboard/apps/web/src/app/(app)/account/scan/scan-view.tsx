"use client";

/**
 * Reading a sign-in code and deciding on it.
 *
 * Three ways in, one answer. The camera here decodes the QR; the phone's own
 * camera opens the same link and lands on this screen with the code already in
 * the address; and the code printed under the QR can be typed when neither is
 * available - the sign-in screen may be published on an address this device
 * cannot reach, and a camera needs a secure connection the LAN name does not
 * always have.
 *
 * Allowing a sign-in costs the quick-unlock PIN. An unlocked dashboard somebody
 * walked up to must not be enough to sign in a device they are holding, which is
 * the same reason the approval on Account > Sessions asks for it.
 */

import { USER_CODE_LENGTH } from "@/lib/device-code";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { scanTarget } from "@/lib/scan-target";
import { decideQrSignInAction } from "./actions";
import { QuickPinInput, pinReady } from "@/components/quick-pin-input";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, cn, settingType, CodeInput } from "@polaris/ui";
import { Camera, Check, ShieldQuestion, X } from "lucide-react";
import type { QrSignInRequest } from "@/lib/qr-sign-in-service";
import { useEffect, useRef, useState, type FormEvent } from "react";

/** How often the camera frame is examined. Fast enough to feel instant, slow
 *  enough to leave a phone's battery alone. */
const SCAN_INTERVAL_MS = 200;

export function ScanView({
    request,
    scanned,
    hasPin,
    pinLength,
    keyDeviceId = null
}: {
    request: QrSignInRequest | null;
    /** Whether a code was in the address at all, so a dead one can say so. */
    scanned: boolean;
    hasPin: boolean;
    /** The PIN's length, null when unknown, so the PIN is checked on its last digit. */
    pinLength: number | null;
    /** Chat end-to-end encryption (internal flag): this session's id, which an
     *  approval seals the account key under. Null while the flag is off. */
    keyDeviceId?: string | null;
}) {
    if (request)
        return (
            <DecideCard
                request={request}
                hasPin={hasPin}
                pinLength={pinLength}
                keyDeviceId={keyDeviceId}
            />
        );
    return <ReadCard stale={scanned} />;
}

/**
 * The chat account key sealed for the browser asking, behind the internal flag
 * only: needs the waiting browser's offer, this session's id and the
 * commitment the scanned link carried. Anything missing - or a failure - is
 * null, and the sign-in is answered exactly as it would be without it.
 */
async function sealedKey(request: QrSignInRequest, keyDeviceId: string | null) {
    if (!keyDeviceId || !request.keyOffer) return null;
    const client = await import("@/lib/chat/e2ee/account-key-client");
    return client.sealForScannedCode({
        approverDeviceId: keyDeviceId,
        flowId: request.userCode,
        keyOffer: request.keyOffer,
        fragment: window.location.hash
    });
}

/** The camera, and the typed code for when it is not an option. */
function ReadCard({ stale }: { stale: boolean }) {
    const router = useRouter();
    const t = useTranslations("account");
    const videoRef = useRef<HTMLVideoElement>(null);
    const [scanning, setScanning] = useState(false);
    const [typed, setTyped] = useState("");
    const [error, setError] = useState<string | null>(null);

    // A TV's QR opens the TV's approval page; anything else is a sign-in code.
    function open(target: string) {
        router.push(target);
    }

    // The camera runs only while it is asked for, and its track is stopped on the
    // way out - a stream left open keeps the recording light on.
    useEffect(() => {
        if (!scanning) return;
        const video = videoRef.current;
        if (!video) return;
        let stream: MediaStream | null = null;
        let timer = 0;
        let live = true;

        async function start() {
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: "environment" }
                });
                if (!live) return;
                video!.srcObject = stream;
                await video!.play();
            } catch {
                if (!live) return;
                setScanning(false);
                setError(t("scan.cameraUnavailable"));
                return;
            }

            const { default: jsQR } = await import("jsqr");
            const canvas = document.createElement("canvas");
            const context = canvas.getContext("2d", { willReadFrequently: true });
            if (!context) return;

            timer = window.setInterval(() => {
                if (!video!.videoWidth) return;
                canvas.width = video!.videoWidth;
                canvas.height = video!.videoHeight;
                context.drawImage(video!, 0, 0, canvas.width, canvas.height);
                const frame = context.getImageData(0, 0, canvas.width, canvas.height);
                const found = jsQR(frame.data, frame.width, frame.height, {
                    inversionAttempts: "dontInvert"
                });
                const target = found ? scanTarget(found.data) : null;
                if (target) {
                    window.clearInterval(timer);
                    open(target);
                }
            }, SCAN_INTERVAL_MS);
        }

        void start();
        return () => {
            live = false;
            window.clearInterval(timer);
            for (const track of stream?.getTracks() ?? []) track.stop();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scanning]);

    function onSubmit(event: FormEvent) {
        event.preventDefault();
        const target = scanTarget(typed);
        if (!target) {
            setError(t("scan.errors.notACode"));
            return;
        }
        open(target);
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                {stale ? (
                    <p
                        className={cn(
                            settingType.small,
                            "rounded-md border border-border bg-muted/40 px-3 py-2 text-muted-foreground"
                        )}
                    >
                        {t("scan.stale")}
                    </p>
                ) : null}

                <div className="flex flex-col items-center gap-3">
                    <div className="grid aspect-square w-full max-w-xs place-items-center overflow-hidden rounded-lg border border-border bg-muted/40">
                        <video
                            ref={videoRef}
                            muted
                            playsInline
                            className={scanning ? "size-full object-cover" : "hidden"}
                        />
                        {scanning ? null : (
                            <Camera className="size-8 text-muted-foreground" aria-hidden />
                        )}
                    </div>
                    {scanning ? (
                        <Button variant="outline" onClick={() => setScanning(false)}>
                            {t("scan.stopCamera")}
                        </Button>
                    ) : (
                        <Button onClick={() => setScanning(true)}>
                            <Camera className="size-4" />
                            {t("scan.startCamera")}
                        </Button>
                    )}
                </div>

                <form
                    onSubmit={onSubmit}
                    className="flex flex-col gap-2 border-t border-border pt-4"
                >
                    <label className={settingType.body} htmlFor="qr-code">
                        {t("scan.typeCode")}
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                        <CodeInput
                            id="qr-code"
                            autoSubmit
                            autoFocus={false}
                            length={USER_CODE_LENGTH}
                            alphabet="alphanumeric"
                            group={4}
                            className="min-w-0 flex-1"
                            value={typed}
                            onValueChange={(next) => {
                                setTyped(next);
                                setError(null);
                            }}
                            // A pasted link carries its own code, and boxes would cut it up.
                            onPaste={(event) => {
                                const text = event.clipboardData.getData("text");
                                const target = text.includes("/") ? scanTarget(text) : null;
                                if (!target) return;
                                event.preventDefault();
                                open(target);
                            }}
                        />
                        <Button type="submit" disabled={typed.trim().length === 0}>
                            {t("scan.continue")}
                        </Button>
                    </div>
                    {error ? <p className={settingType.error}>{error}</p> : null}
                </form>
            </CardBody>
        </Card>
    );
}

/** What is asking to be let in, and the PIN that lets it. */
function DecideCard({
    request,
    hasPin,
    pinLength,
    keyDeviceId
}: {
    request: QrSignInRequest;
    hasPin: boolean;
    pinLength: number | null;
    keyDeviceId: string | null;
}) {
    const t = useTranslations("account");
    const [pin, setPin] = useState("");
    const [picked, setPicked] = useState<number | null>(null);
    const needsPick = request.choices !== undefined && picked === null;
    const box = useRef<HTMLInputElement>(null);
    // One answer at a time: the last digit and the button can both ask.
    const deciding = useRef(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState<"approved" | "denied" | null>(null);
    const [expired, setExpired] = useState(() => new Date(request.expiresAt) <= new Date());

    // A code lives a couple of minutes. Saying so beats leaving somebody typing a
    // PIN into a decision that stopped counting.
    useEffect(() => {
        if (done) return;
        const timer = window.setInterval(() => {
            if (new Date(request.expiresAt) <= new Date()) setExpired(true);
        }, 1000);
        return () => window.clearInterval(timer);
    }, [request.expiresAt, done]);

    async function decide(approve: boolean) {
        if (deciding.current || (approve && (needsPick || !pinReady(pin, pinLength)))) return;
        deciding.current = true;
        setBusy(true);
        setError(null);
        const keyTransfer = approve ? await sealedKey(request, keyDeviceId) : null;
        const result = await decideQrSignInAction({
            userCode: request.userCode,
            approve,
            pin,
            ...(approve && picked !== null ? { picked } : {}),
            ...(keyTransfer ? { keyTransfer } : {})
        });
        setBusy(false);
        deciding.current = false;
        if (result.error) {
            setError(result.error);
            if (result.ended) {
                setPin("");
                setDone("denied");
                return;
            }
            if (approve) {
                setPin("");
                box.current?.focus();
            }
            return;
        }
        setPin("");
        setDone(approve ? "approved" : "denied");
    }

    if (done) {
        return (
            <Card>
                <CardBody className="flex flex-col items-center gap-3 py-8 text-center">
                    {done === "approved" ? (
                        <Check className="size-8 text-success" aria-hidden />
                    ) : (
                        <X className="size-8 text-muted-foreground" aria-hidden />
                    )}
                    <p className={settingType.body}>
                        {done === "approved" ? t("scan.approved") : t("scan.refused")}
                    </p>
                    {error ? <p className={settingType.error}>{error}</p> : null}
                    <Link
                        href="/account/scan"
                        className={cn(
                            settingType.small,
                            "text-muted-foreground underline underline-offset-2 hover:text-foreground"
                        )}
                    >
                        {t("scan.another")}
                    </Link>
                </CardBody>
            </Card>
        );
    }

    if (expired) {
        return (
            <Card>
                <CardBody className="flex flex-col items-center gap-3 py-8 text-center">
                    <p className={settingType.body}>{t("scan.expired")}</p>
                    <p className={settingType.hint}>{t("scan.askNew")}</p>
                    <Link href="/account/scan">
                        <Button variant="outline">{t("scan.again")}</Button>
                    </Link>
                </CardBody>
            </Card>
        );
    }

    return (
        <Card className="border-warning-edge">
            <CardBody className="flex flex-col gap-4">
                <div className="flex items-start gap-3">
                    <ShieldQuestion
                        className="mt-0.5 size-5 shrink-0 text-muted-foreground"
                        aria-hidden
                    />
                    <div className="min-w-0">
                        <h2 className="text-sm font-medium">{t("scan.decide.title")}</h2>
                        <p className={settingType.hint}>{t("scan.decide.description")}</p>
                    </div>
                </div>

                <dl
                    className={cn(
                        settingType.body,
                        "grid gap-2 rounded-md border border-border p-3"
                    )}
                >
                    <Detail label={t("scan.decide.device")} value={request.device} />
                    <Detail label={t("scan.decide.from")} value={request.origin} />
                    {request.place ? (
                        <Detail label={t("scan.decide.place")} value={request.place} />
                    ) : null}
                    {request.host ? (
                        <Detail label={t("scan.decide.openedOn")} value={request.host} />
                    ) : null}
                    <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">{t("scan.decide.asked")}</dt>
                        <dd className="text-end">
                            <RelativeTime iso={request.requestedAt} />
                        </dd>
                    </div>
                </dl>

                {request.choices ? (
                    <fieldset className="flex flex-col gap-2">
                        <legend className={cn(settingType.body, "mb-2")}>
                            {t("scan.decide.number")}
                        </legend>
                        <div className="grid grid-cols-3 gap-2">
                            {request.choices.map((choice) => (
                                <Button
                                    key={choice}
                                    type="button"
                                    variant={picked === choice ? undefined : "outline"}
                                    aria-pressed={picked === choice}
                                    disabled={busy}
                                    className="font-mono text-lg"
                                    onClick={() => setPicked(choice)}
                                >
                                    {choice}
                                </Button>
                            ))}
                        </div>
                    </fieldset>
                ) : null}

                {hasPin ? (
                    <form
                        onSubmit={(event) => {
                            event.preventDefault();
                            void decide(true);
                        }}
                    >
                        <label className={cn(settingType.body, "flex flex-col gap-1")}>
                            {t("scan.decide.pin")}
                            <QuickPinInput
                                ref={box}
                                length={pinLength}
                                value={pin}
                                readOnly={busy}
                                onValueChange={setPin}
                            />
                        </label>
                    </form>
                ) : (
                    <p
                        className={cn(
                            settingType.small,
                            "rounded-md border border-border bg-muted/40 px-3 py-2 text-muted-foreground"
                        )}
                    >
                        {t.rich("scan.decide.needsPin", {
                            link: (chunks) => (
                                <Link
                                    key="link"
                                    href="/account/security"
                                    className="underline underline-offset-2 hover:text-foreground"
                                >
                                    {chunks}
                                </Link>
                            )
                        })}
                    </p>
                )}

                {error ? <p className={settingType.error}>{error}</p> : null}

                <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="outline" disabled={busy} onClick={() => void decide(false)}>
                        <X className="size-4" />
                        {t("scan.decide.refuse")}
                    </Button>
                    <Button
                        disabled={busy || !hasPin || needsPick || !pinReady(pin, pinLength)}
                        onClick={() => void decide(true)}
                    >
                        <Check className="size-4" />
                        {busy ? t("scan.decide.checking") : t("scan.decide.allow")}
                    </Button>
                </div>
            </CardBody>
        </Card>
    );
}

function Detail({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 truncate text-end">{value}</dd>
        </div>
    );
}
