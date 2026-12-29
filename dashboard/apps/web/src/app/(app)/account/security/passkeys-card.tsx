"use client";

/**
 * Passkeys on the account: registering one, naming it, and removing it.
 *
 * Registration runs in the browser through the passkey client - the credential
 * is created by the device and never passes through Polaris code, so there is no
 * server action that adds one. What does go through the server is the step
 * before it: the account password, proved once so the ceremony is allowed to
 * start. Without it an open session on a borrowed screen is enough to attach a
 * permanent way in, because WebAuthn only ever proves the device.
 *
 * WebAuthn ties a credential to one address. The server issues the challenge for
 * whichever of this deployment's names the browser is on, so a passkey can be
 * added anywhere it is reachable; the table names the address on each one and
 * says when the address in hand cannot hold a passkey at all.
 *
 * Naming is optional: the field opens on a guess from the browser and system, and
 * left at that the server names the passkey from the authenticator that made it
 * (`lib/passkey-naming`). A name the person types has to be unlike the others,
 * because it is the only handle they have on a credential they come to remove.
 * The field says so as it is typed; the server refuses the same thing, because
 * the ceremony is reachable without this screen.
 */

import { useRouter } from "next/navigation";
import { passkeyProblem } from "./known-sentences";
import { usePasskeyNameGuess } from "@/components/use-passkey-name-guess";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { authClient } from "@/lib/auth-client";
import { rememberLocalPasskey } from "@/lib/local-passkeys";
import { useConfirm } from "@/components/confirm-dialog";
import { useStepUpGate } from "@/components/use-step-up-gate";
import type { PasskeySummary, PasskeyView } from "@/lib/passkey-directory";
import { useServerListed } from "@/components/already-listed";
import { Feedback, type SettingLock } from "./setting-card";
import { ExternalLink, Plus, ShieldCheck } from "lucide-react";
import type { Page } from "@/lib/pagination/cursor";
import { PasskeysTable } from "./passkeys-table";
import { PasskeyToggleDialog } from "./passkey-toggle-dialog";
import { useEffect, useMemo, useState, useTransition, type FormEvent } from "react";
import {
    PASSKEY_NAME_MAX,
    passkeyNameKey,
    passkeyRelyingPartyId,
    passkeyWorksOn
} from "@polaris/core";
import {
    confirmPasswordForPasskeyAction,
    notePasskeyAddedAction,
    passkeyNameTakenAction,
    removePasskeyAction
} from "./passkey-actions";
import { passwordToSend } from "@/lib/password-proof-client";
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import { PasskeyElsewhere } from "@/components/passkey-elsewhere";
import { settlePasskeyHost, type PasskeyHost } from "@/lib/passkey-relying-party";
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
    Input,
    settingType,
    useResetOnOpen
} from "@polaris/ui";

/** The address this browser is on: the name a new passkey would be bound to, and
 *  whether the page is served securely enough for the browser to create one. Read
 *  after mount, since the server has no view of it. */
interface Here {
    host: string | null;
    secure: boolean;
}

/** Why this name cannot be used locally, or null when it can. Runs on every
 *  keystroke, so the problem is named before the device raises a prompt that
 *  would only fail; a repeat is asked of the server (`passkeyNameTakenAction`). */
function nameProblem(t: NamespaceTranslator<"accountSecurity">, name: string): string | null {
    const trimmed = name.trim();
    if (!trimmed) return null;
    if (trimmed.length > PASSKEY_NAME_MAX)
        return t("passkeys.nameTooLong", { max: PASSKEY_NAME_MAX });
    return null;
}

/** The key maker's own store, checked to be on its own domain. */
const SECURITY_KEY_STORE = "https://www.yubico.com/store/";

export function PasskeysCard({
    summary,
    first,
    lock,
    floor = 0
}: {
    /** How many passkeys the account has, how many are on and where they
     *  work: what the floor counts. The table reads its own pages. */
    summary: PasskeySummary;
    /** The table's first page, rendered with the screen. */
    first: Page<PasskeyView>;
    lock?: SettingLock;
    /** How many passkeys must stay on (`lib/passkey-floor`); turning off the
     *  last of them is offered disabled, with the reason. */
    floor?: number;
}) {
    const router = useRouter();
    const t = useTranslations("accountSecurity");
    const tv = useTranslations("validation");
    const tc = useTranslations("common");
    const [confirm, confirmElement] = useConfirm();
    const gate = useStepUpGate("device-security");
    const [here, setHere] = useState<Here | null>(null);
    const [place, setPlace] = useState<PasskeyHost | null>(null);
    const relating = place?.relating ?? false;
    // Null while the person has not touched the field, which then shows the guess.
    const [typed, setTyped] = useState<string | null>(null);
    const guess = usePasskeyNameGuess();
    const name = typed ?? guess;
    // What they named it themselves; empty leaves the naming to the server.
    const ownName = typed !== null && typed.trim() !== guess ? typed.trim() : "";
    const [asking, setAsking] = useState(false);
    useResetOnOpen(asking, () => {
        setTyped(null);
    });
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [removing, startRemove] = useTransition();
    /** The passkey a removal is waiting on: its row dims. */
    const [removingId, setRemovingId] = useState<string | null>(null);
    const [toggling, setToggling] = useState<PasskeyView | null>(null);
    const enabledCount = summary.enabled;
    const keepReason =
        floor > 0 && enabledCount <= floor ? t("passkeys.toggle.keepOn", { count: floor }) : null;

    useEffect(() => {
        setHere({
            host: passkeyRelyingPartyId(window.location.hostname),
            secure: window.isSecureContext
        });
        // Settled before a passkey can be added, so the new one is made under
        // the main host wherever this browser can use it there.
        void settlePasskeyHost().then(setPlace);
    }, []);

    const localProblem = useMemo(() => nameProblem(t, ownName), [t, ownName]);
    const nameKey =
        asking && ownName && !localProblem ? passkeyNameKey(ownName) : null;
    const taken = useServerListed(nameKey, () => passkeyNameTakenAction(ownName));
    const problem = localProblem ?? (taken ? t("passkeys.nameTaken") : null);
    const supported = Boolean(here?.host && here.secure);
    const canAdd = supported && !lock && !problem;
    const noneHere =
        supported &&
        summary.total > 0 &&
        summary.hosts !== null &&
        !passkeyWorksOn(
            { hosts: summary.hosts, relatedHosts: summary.relatedHosts },
            here?.host ?? null,
            relating
        );

    /** Register the credential, once the password has been proved. The prompt is
     *  raised by the device; a canceled one is a choice, not a failure. */
    async function register() {
        setBusy(true);
        setError(null);
        const result = await authClient.passkey.addPasskey({
            name: ownName || undefined,
            returnWebAuthnResponse: true
        });
        setBusy(false);
        if (result?.error) {
            setError(passkeyProblem(t, tv, result.error, t("passkeys.notCompleted")));
            return;
        }
        // Made on this device (Windows Hello, Touch ID...): the next sign-in here
        // can ask for it on its own. A phone or a USB key is not noted.
        const created = (
            result as { webauthn?: { response?: { id: string; authenticatorAttachment?: string } } }
        ).webauthn?.response;
        if (created) rememberLocalPasskey(created);
        setTyped(null);
        setAsking(false);
        // The credential was written by the passkey client, so the server is told
        // to log it and alert the account. It has nothing to add to the screen,
        // and a failure here must not read as a registration that did not happen.
        await notePasskeyAddedAction().catch(() => undefined);
        router.refresh();
    }

    async function confirmPassword(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!canAdd) return;
        const form = new FormData(event.currentTarget);
        setBusy(true);
        setProtecting(false);
        setError(null);
        const password = String(form.get("password") ?? "");
        const result = await confirmPasswordForPasskeyAction(
            await passwordToSend(password, () => setProtecting(true))
        );
        if (result.error) {
            setBusy(false);
            setError(result.error);
            return;
        }
        await register();
    }

    async function remove(passkey: PasskeyView) {
        const ok = await confirm({
            title: t("passkeys.removeTitle", { name: passkey.name }),
            description: t("passkeys.removeDescription"),
            confirmLabel: t("passkeys.remove"),
            danger: true
        });
        if (!ok) return;
        startRemove(async () => {
            setRemovingId(passkey.id);
            const result = await gate.run(() => removePasskeyAction(passkey.id));
            setRemovingId(null);
            if (!result) return;
            if (result.error) {
                setError(result.error);
                return;
            }
            router.refresh();
        });
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                {/* Adding sits in the header and opens a dialog, as on every list in Polaris. */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 basis-64">
                        <h2 className="text-sm font-medium">{t("passkeys.title")}</h2>
                        <p className={settingType.hint}>{t("passkeys.description")}</p>
                    </div>
                    <Button
                        size="sm"
                        disabled={!supported || Boolean(lock)}
                        title={lock?.reason}
                        onClick={() => {
                            setTyped(null);
                            setError(null);
                            setAsking(true);
                        }}
                    >
                        <Plus className="size-4" />
                        {t("passkeys.add")}
                    </Button>
                </div>

                <PasskeysTable
                    first={first}
                    lock={lock}
                    keepReason={keepReason}
                    relating={relating}
                    removing={removing}
                    removingId={removingId}
                    onToggle={(passkey) => {
                        setError(null);
                        setToggling(passkey);
                    }}
                    onRemove={(passkey) => void remove(passkey)}
                />

                {here && !here.host && (
                    <p className={cn(settingType.small, "text-warning")}>
                        {t("passkeys.onIpAddress")}
                    </p>
                )}
                {here?.host && !here.secure && (
                    <p className={cn(settingType.small, "text-warning")}>
                        {t("passkeys.plainHttp", { host: here.host })}
                    </p>
                )}
                {noneHere && (
                    <p className={settingType.hint}>
                        {t("passkeys.noneHere", { host: here?.host ?? "" })}
                    </p>
                )}

                {summary.hasSecurityKey === false && (
                    <div className="flex items-start gap-3 rounded-lg bg-muted/40 p-3">
                        <ShieldCheck
                            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                            aria-hidden
                        />
                        <div className="min-w-0">
                            <p className={settingType.body}>{t("passkeys.hardware.title")}</p>
                            <p className={settingType.hint}>{t("passkeys.hardware.body")}</p>
                            <a
                                className={cn(
                                    settingType.hint,
                                    "mt-1 inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground"
                                )}
                                href={SECURITY_KEY_STORE}
                                target="_blank"
                                rel="noopener noreferrer"
                            >
                                {t("passkeys.hardware.buy")}
                                <ExternalLink className="size-3 shrink-0" aria-hidden />
                            </a>
                        </div>
                    </div>
                )}
                <PasskeyElsewhere host={place} />

                <Feedback error={lock?.reason ?? (asking ? null : error)} />
                {keepReason && summary.total > 0 ? (
                    <p className={settingType.hint}>{keepReason}</p>
                ) : null}
                {confirmElement}
                {gate.dialog}
                <PasskeyToggleDialog
                    passkey={toggling}
                    here={here?.host ?? null}
                    relating={relating}
                    onClose={() => setToggling(null)}
                    onDone={() => {
                        setToggling(null);
                        router.refresh();
                    }}
                />
            </CardBody>

            <Dialog
                open={asking}
                onOpenChange={(open) => {
                    if (busy) return;
                    setAsking(open);
                    if (!open) setError(null);
                }}
            >
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("passkeys.confirmTitle")}</DialogTitle>
                        <DialogDescription>{t("passkeys.confirmDescription")}</DialogDescription>
                    </DialogHeader>
                    <form onSubmit={confirmPassword} className="flex flex-col gap-3">
                        {/* The name is checked as it is typed against the account's passkeys, so the
                            problem is named before the device raises a prompt that would only fail. */}
                        <label className={cn(settingType.body, "flex flex-col gap-1")}>
                            {t("passkeys.nameLabel")}
                            <Input
                                value={name}
                                maxLength={PASSKEY_NAME_MAX}
                                placeholder={t("passkeys.namePlaceholder")}
                                aria-invalid={problem ? true : undefined}
                                autoFocus
                                autoComplete="off"
                                onChange={(event) => setTyped(event.target.value)}
                            />
                            {problem ? <span className={settingType.error}>{problem}</span> : null}
                        </label>
                        <label className={cn(settingType.body, "flex flex-col gap-1")}>
                            {t("dialog.currentPassword")}
                            <Input
                                name="password"
                                type="password"
                                required
                                autoComplete="current-password"
                            />
                        </label>
                        <Feedback error={error} />
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button
                                type="button"
                                variant="ghost"
                                disabled={busy}
                                onClick={() => setAsking(false)}
                            >
                                {tc("actions.cancel")}
                            </Button>
                            <Button
                                type="submit"
                                disabled={busy}
                                aria-disabled={!canAdd || undefined}
                            >
                                {busy ? (
                                    <SlowSubmitLabel
                                        busyLabel={t("dialog.waiting")}
                                        protecting={protecting}
                                    />
                                ) : (
                                    t("dialog.continue")
                                )}
                            </Button>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </Card>
    );
}
