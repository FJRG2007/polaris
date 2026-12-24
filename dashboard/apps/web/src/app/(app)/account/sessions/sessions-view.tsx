"use client";

/**
 * The session list. Pending sign-ins are pulled to the top and styled as a
 * decision, not a row: they are the only thing here that needs an answer, and
 * approving one is what lets somebody in.
 *
 * Device labels come from the client-supplied user-agent, so they are treated as
 * hints - the address and the timestamps are what a user should judge by. When
 * those are not enough to place a session, Activity leads to the log narrowed to
 * that session, which is what was actually done from it.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { useRef, useState, type FormEvent } from "react";
import { QuickPinInput, pinReady } from "@/components/quick-pin-input";
import { useConfirm } from "@/components/confirm-dialog";
import { useSignOut } from "@/components/use-sign-out";
import { Check, LogOut, ScanLine, X } from "lucide-react";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { VaultClientRow } from "@/lib/vault/devices";
import type { DeviceSessionView } from "@/lib/device-sessions/sessions";
import { deviceSessionLabel } from "@/lib/device-sessions/kinds";
import type { ExtensionSessionView } from "@/lib/extension/sessions";
import { TrustedDevicesCard } from "./trusted-devices-card";
import type { Page } from "@/lib/pagination/cursor";
import { BlockedDevicesCard } from "./blocked-devices-card";
import type { DeviceGroup } from "@/lib/device-sessions/device-groups";
import type { BlockedDeviceView } from "@/lib/device-sessions/device-block";
import { signInParts, signInText } from "@/lib/sign-in-words";
import { sessionOrigin } from "@/components/sessions-table";
import { DeviceList } from "./device-list";
import type { SessionDeviceView } from "@/lib/account-lists/session-devices";
import type { SessionView, TrustedDeviceRow } from "@/lib/session-directory";
import {
    blockDeviceAction,
    decideLoginApprovalAction,
    disconnectExtensionAction,
    signOutDeviceGroupAction,
    revokeOtherSessionsAction,
    pinDeviceSessionAction,
    pinExtensionAction,
    pinSessionAction,
    revokeSessionAction,
    signOutDeviceSessionAction
} from "./actions";
import {
    Button,
    Card,
    CardBody,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    settingType,
    useResetOnOpen
} from "@polaris/ui";

function Origin({ session }: { session: SessionView }) {
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("components");
    return (
        <>
            <p className={settingType.hint}>
                {t.rich("sessions.origin", {
                    origin: sessionOrigin(
                        session,
                        tc("sessionsTable.unknownLocation"),
                        tc("deviceAddress.via")
                    ),
                    time: <RelativeTime key="time" iso={session.lastSeenAt} />
                })}
            </p>
            {/* Most of what this decision rests on, next to where it came from:
                a sign-in that already answered a code is a different thing to
                allow than one that only had the password. */}
            {signInParts(tc, session.signIn).length > 0 ? (
                <p className={settingType.hint}>
                    {t("sessions.signedInWith", { summary: signInText(tc, session.signIn) })}
                </p>
            ) : null}
        </>
    );
}

const NO_BLOCKED_DEVICES: Page<BlockedDeviceView> = { items: [], next: null };

export function SessionsView({
    sessions,
    trusted,
    trustedTotal = 0,
    extensions,
    clients,
    deviceSessions,
    pinLength,
    blockedDevices = NO_BLOCKED_DEVICES,
    devices,
    countries = []
}: {
    sessions: SessionView[];
    /** Browsers allowed to skip the second-factor challenge. Empty on an account
     *  that has never armed one, which is when the card stays away. */
    /** The first page of the remembered devices, and how many there are. */
    trusted: Page<TrustedDeviceRow>;
    trustedTotal?: number;
    /** The browser extensions connected to this account, ended from here like
     *  any other device. */
    extensions: ExtensionSessionView[];
    /** Apps signed in to this account - the extension, and anything else that was
     *  let in. They belong in the table above rather than in a card of their own:
     *  the extension is this account signed in from the same machine as the row
     *  beside it, and listing it separately said it was something external. */
    clients: VaultClientRow[];
    /** The command-line sign-ins, listed and ended like any other session. */
    deviceSessions: DeviceSessionView[];
    /** The PIN's length, null when unknown, so approving checks it on its last digit. */
    pinLength: number | null;
    /** The devices this account blocked, listed with their Unblock. */
    /** The first page of the devices this account blocked. */
    blockedDevices?: Page<BlockedDeviceView>;
    /** The first page of the signed-in devices, each with everything on it;
     *  left out, the list asks for it after the first paint. */
    devices?: Page<SessionDeviceView>;
    /** The countries those devices were seen from, for the country cut. */
    countries?: string[];
}) {
    const router = useRouter();
    const t = useTranslations("accountSecurity");
    const words = useTranslations("components");
    const [confirm, confirmElement] = useConfirm();
    const [signOut, signOutDialog] = useSignOut();
    const gate = useStepUpGate("device-security");
    const [busyId, setBusyId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [approving, setApproving] = useState<SessionView | null>(null);

    const pending = sessions.filter((session) => session.approval === "pending");
    const active = sessions.filter((session) => session.approval !== "pending");
    const others = active.filter((session) => !session.current);
    // What "everywhere else" reaches: the other browsers and every extension.
    // And every command-line sign-in: none of them is the browser this is.
    const elsewhere = others.length + extensions.length + deviceSessions.length;

    /** Refusing is immediate; allowing goes through the PIN prompt first. */
    async function deny(sessionId: string) {
        setBusyId(sessionId);
        setError(null);
        const result = await decideLoginApprovalAction(sessionId, false);
        setBusyId(null);
        if (result.error) setError(result.error);
        else router.refresh();
    }

    async function revoke(session: SessionView) {
        const ok = await confirm({
            title: t("sessions.revoke.title"),
            description: t("sessions.revoke.description", { device: session.device }),
            confirmLabel: t("sessions.revoke.confirm"),
            danger: true
        });
        if (!ok) return;
        setBusyId(session.id);
        setError(null);
        const result = await gate.run(() => revokeSessionAction(session.id));
        setBusyId(null);
        if (!result) return;
        if (result.error) setError(result.error);
        else router.refresh();
    }

    /** Sign a device's app out. Its key is revoked, so the app's next request
     *  says it was signed out and asks to be connected again. */
    async function signOutDevice(session: DeviceSessionView) {
        const named = { app: words(deviceSessionLabel(session)), name: session.name };
        const ok = await confirm({
            title: t("sessions.app.title", named),
            description: t("sessions.app.description"),
            confirmLabel: t("sessions.app.confirm"),
            danger: true
        });
        if (!ok) return;
        setBusyId(session.id);
        setError(null);
        const result = await gate.run(() => signOutDeviceSessionAction(session.id));
        setBusyId(null);
        if (!result) return;
        if (result.error) setError(result.error);
        else router.refresh();
    }

    async function pinDevice(session: DeviceSessionView, pinned: boolean | null) {
        setBusyId(session.id);
        setError(null);
        const result = await pinDeviceSessionAction(session.id, pinned);
        setBusyId(null);
        if (result.error) setError(result.error);
        else router.refresh();
    }

    /**
     * End one extension's connection.
     *
     * What it takes with it is said before it is done: a connection that was let
     * into a vault took the key with it, and ending the connection is what
     * closes that as well.
     */
    async function disconnect(extension: ExtensionSessionView) {
        const ok = await confirm({
            title: t("sessions.disconnect.title"),
            description:
                extension.vaultClients > 0
                    ? t("sessions.disconnect.withVault", {
                          browser: extension.browser,
                          os: extension.os
                      })
                    : t("sessions.disconnect.description", {
                          browser: extension.browser,
                          os: extension.os
                      }),
            confirmLabel: t("sessions.disconnect.confirm"),
            danger: true
        });
        if (!ok) return;
        setBusyId(extension.id);
        setError(null);
        const result = await gate.run(() => disconnectExtensionAction(extension.id));
        setBusyId(null);
        if (!result) return;
        if (result.error) setError(result.error);
        else router.refresh();
    }

    /** Tie one session to its address, untie it, or hand it back to the account
     *  rule. No confirmation: it takes nothing away that a press cannot put back,
     *  and the button says what it is about to do. */
    async function pin(session: SessionView, pinned: boolean | null) {
        setBusyId(session.id);
        setError(null);
        const result = await pinSessionAction(session.id, pinned);
        setBusyId(null);
        if (result.error) setError(result.error);
        else router.refresh();
    }

    /** The same three answers for an extension's connection. */
    async function pinExtension(extension: ExtensionSessionView, pinned: boolean | null) {
        setBusyId(extension.id);
        setError(null);
        const result = await pinExtensionAction(extension.id, pinned);
        setBusyId(null);
        if (result.error) setError(result.error);
        else router.refresh();
    }

    /** Sign out every session on one device. Confirmed first: it can reach
     *  several apps at once. */
    async function signOutGroup(group: DeviceGroup) {
        const device = group.name ?? words("sessionsTable.deviceGroup.unnamed");
        const ok = await confirm({
            title: t("sessions.machine.signOutTitle", { device }),
            description: t("sessions.machine.signOutDescription", { device }),
            confirmLabel: t("sessions.machine.signOutConfirm"),
            danger: true
        });
        if (!ok) return;
        setBusyId(group.key);
        setError(null);
        const result = await gate.run(() =>
            signOutDeviceGroupAction({ key: group.key, label: device, os: group.os })
        );
        setBusyId(null);
        if (!result) return;
        if (result.error) setError(result.error);
        else router.refresh();
    }

    /** Block one device. What it does and does not reach is said before it is done. */
    async function blockGroup(group: DeviceGroup) {
        const device = group.name ?? words("sessionsTable.deviceGroup.unnamed");
        const ok = await confirm({
            title: t("sessions.machine.blockTitle", { device }),
            description: t("sessions.machine.blockDescription", { device }),
            confirmLabel: t("sessions.machine.blockConfirm"),
            danger: true
        });
        if (!ok) return;
        setBusyId(group.key);
        setError(null);
        const result = await gate.run(() =>
            blockDeviceAction({ key: group.key, label: device, os: group.os })
        );
        setBusyId(null);
        if (!result) return;
        if (result.error) setError(result.error);
        else router.refresh();
    }

    /** Ending your own session goes through the auth client, so the cookie is
     *  dropped here too - deleting the row alone would leave a stale one. */
    async function signOutHere() {
        const refused = await signOut();
        if (refused) setError(refused);
    }

    async function revokeOthers() {
        const ok = await confirm({
            title: t("sessions.others.title"),
            description:
                extensions.length > 0
                    ? t("sessions.others.withExtensions", {
                          sessions: others.length,
                          extensions: extensions.length
                      })
                    : t("sessions.others.description", { sessions: others.length }),
            confirmLabel: t("sessions.others.confirm"),
            danger: true
        });
        if (!ok) return;
        setBusyId("all");
        const result = await gate.run(() => revokeOtherSessionsAction());
        setBusyId(null);
        if (!result) return;
        if (result.error) setError(result.error);
        else router.refresh();
    }

    return (
        <div className="flex flex-col gap-4">
            {error ? <p className={settingType.error}>{error}</p> : null}

            {pending.length > 0 ? (
                <Card className="border-warning-edge">
                    <CardBody className="flex flex-col gap-3">
                        <div>
                            <h2 className="text-sm font-medium">{t("sessions.pending.title")}</h2>
                            <p className={settingType.hint}>{t("sessions.pending.hint")}</p>
                        </div>
                        {pending.map((session) => (
                            <div
                                key={session.id}
                                className="flex flex-col gap-2 rounded-md border border-border p-3 sm:flex-row sm:items-center sm:justify-between"
                            >
                                <div className="min-w-0">
                                    <p className={settingType.body}>{session.device}</p>
                                    <Origin session={session} />
                                </div>
                                <div className="flex shrink-0 gap-2">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        disabled={busyId === session.id}
                                        onClick={() => void deny(session.id)}
                                    >
                                        <X className="size-4" />
                                        {t("sessions.pending.deny")}
                                    </Button>
                                    <Button
                                        size="sm"
                                        disabled={busyId === session.id}
                                        onClick={() => setApproving(session)}
                                    >
                                        <Check className="size-4" />
                                        {t("sessions.pending.approve")}
                                    </Button>
                                </div>
                            </div>
                        ))}
                    </CardBody>
                </Card>
            ) : null}

            <Card>
                <CardBody className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-sm font-medium">{t("sessions.active.title")}</h2>
                        <div className="flex flex-wrap gap-2">
                            {/* The other way a sign-in gets let in: the code on the
                                sign-in screen, answered here instead of waiting for
                                somebody to find this page. */}
                            <Link href="/account/scan">
                                <Button variant="outline" size="sm">
                                    <ScanLine className="size-4" />
                                    {t("sessions.active.scan")}
                                </Button>
                            </Link>
                            {elsewhere > 0 ? (
                                <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={busyId === "all"}
                                    onClick={() => void revokeOthers()}
                                >
                                    <LogOut className="size-4" />
                                    {t("sessions.active.signOutOthers")}
                                </Button>
                            ) : null}
                        </div>
                    </div>

                    {/* One device at a time, searched and paged by the server; each
                        device's rows are drawn by the same table and presses as before. */}
                    <DeviceList
                        first={devices}
                        countries={countries}
                        rows={{
                            onDisconnect: disconnect,
                            onPinExtension: (extension, pinned) =>
                                void pinExtension(extension, pinned),
                            busyId,
                            activityHref: (session) => `/account/activity?session=${session.id}`,
                            onRevoke: (session) =>
                                void (session.current ? signOutHere() : revoke(session)),
                            onPin: (session, pinned) => void pin(session, pinned),
                            onSignOutDevice: (session) => void signOutDevice(session),
                            onPinDevice: (session, pinned) => void pinDevice(session, pinned),
                            onSignOutGroup: (group) => void signOutGroup(group),
                            onBlockGroup: (group) => void blockGroup(group)
                        }}
                    />

                    {/* The table says nothing about apps until one is connected,
                        and the way to the screen that manages them is on a row. So
                        with no rows this page answers neither "is anything
                        connected" nor "where do I go about it", which is the
                        question that brings people here. */}
                    {extensions.length === 0 &&
                    clients.length === 0 &&
                    deviceSessions.length === 0 ? (
                        <p className={settingType.hint}>
                            {t.rich("sessions.active.nothingElse", {
                                link: (chunks) => (
                                    <Link
                                        key="link"
                                        href="/account/extension"
                                        className="underline-offset-2 hover:text-foreground hover:underline"
                                    >
                                        {chunks}
                                    </Link>
                                )
                            })}
                        </p>
                    ) : null}
                </CardBody>
            </Card>

            {trusted.items.length > 0 ? (
                <TrustedDevicesCard first={trusted} total={trustedTotal} />
            ) : null}

            {blockedDevices.items.length > 0 ? <BlockedDevicesCard first={blockedDevices} /> : null}

            <ApproveSignInDialog
                pinLength={pinLength}
                session={approving}
                onOpenChange={(open) => {
                    if (!open) setApproving(null);
                }}
                onApproved={() => {
                    setApproving(null);
                    router.refresh();
                }}
            />

            {confirmElement}
            {signOutDialog}
            {gate.dialog}
        </div>
    );
}

/**
 * The PIN prompt in front of an approval. An open dashboard is not proof that
 * the person at it is the account owner, so letting a new device in asks for the
 * quick-unlock PIN - the same secret that reopens a locked session.
 */
export function ApproveSignInDialog({
    session,
    pinLength,
    onOpenChange,
    onApproved
}: {
    session: SessionView | null;
    pinLength: number | null;
    onOpenChange: (open: boolean) => void;
    onApproved: () => void;
}) {
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("common");
    const [pin, setPin] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useResetOnOpen(session !== null, () => {
        setPin("");
        setError(null);
    });
    const box = useRef<HTMLInputElement>(null);
    // One check per PIN: the last digit and the button can both ask.
    const checking = useRef(false);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!session || checking.current || !pinReady(pin, pinLength)) return;
        checking.current = true;
        setBusy(true);
        setError(null);
        const result = await decideLoginApprovalAction(session.id, true, pin);
        setBusy(false);
        checking.current = false;
        if (result.error) {
            setError(result.error);
            setPin("");
            box.current?.focus();
            return;
        }
        setPin("");
        onApproved();
    }

    return (
        <Dialog
            open={session !== null}
            onOpenChange={(next) => {
                onOpenChange(next);
                if (!next) {
                    setPin("");
                    setError(null);
                }
            }}
        >
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{t("sessions.approve.title")}</DialogTitle>
                    <DialogDescription>
                        {t("sessions.approve.description", { device: session?.device ?? "" })}
                    </DialogDescription>
                </DialogHeader>
                <form onSubmit={onSubmit} className="flex flex-col gap-3">
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        {t("sessions.approve.pin")}
                        <QuickPinInput
                            ref={box}
                            autoFocus
                            length={pinLength}
                            value={pin}
                            readOnly={busy}
                            onValueChange={setPin}
                            required
                        />
                    </label>
                    {error ? <p className={settingType.error}>{error}</p> : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                            {tc("actions.cancel")}
                        </Button>
                        <Button type="submit" disabled={busy || !pinReady(pin, pinLength)}>
                            {busy ? t("sessions.approve.checking") : t("sessions.pending.approve")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
