"use client";

/**
 * Share a port of one of the owner's servers. A computer's port is shared from
 * that computer (`polaris share`, or the desktop app), which the dialog names;
 * a server has no one at its keyboard, so both ends start from here.
 */

import { z } from "zod";
import { useState } from "react";
import { Share2 } from "lucide-react";
import { useRouter } from "next/navigation";
import type { ShareOrg } from "./shares-view";
import { openServerShareAction } from "./actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DeployTargetPicker } from "@/components/deploy-target-picker";
import {
    shareNameSchema,
    sharePortSchema,
    type ShareAccess,
    type ShareProtocol
} from "@polaris/core";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
    Input,
    SegmentedControl,
    Select,
    useResetOnOpen
} from "@polaris/ui";

const EXPIRY = { "1h": 3600, "8h": 8 * 3600, "24h": 86400, "7d": 7 * 86400, never: 0 } as const;
type Expiry = keyof typeof EXPIRY;

const optionalName = z.union([z.literal(""), shareNameSchema]);

/** A port of a machine rather than of a server picked in the dialog. */
export interface ShareSource {
    readonly name: string;
    readonly open: (input: object) => Promise<{ error?: string }>;
    readonly onShared: () => void | Promise<void>;
}

export function ShareDialog({ orgs, source }: { orgs: readonly ShareOrg[]; source?: ShareSource }) {
    const t = useTranslations("tunnels");
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [serverId, setServerId] = useState("");
    const [port, setPort] = useState("");
    const [protocol, setProtocol] = useState<ShareProtocol>("http");
    const [name, setName] = useState("");
    const [access, setAccess] = useState<ShareAccess>("password");
    const [password, setPassword] = useState("");
    const [orgId, setOrgId] = useState("");
    const [expiry, setExpiry] = useState<Expiry>("24h");
    const [confirmPublic, setConfirmPublic] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    function reset(): void {
        setServerId("");
        setPort("");
        setProtocol("http");
        setName("");
        setAccess("password");
        setPassword("");
        setOrgId("");
        setExpiry("24h");
        setConfirmPublic(false);
        setError(null);
    }
    useResetOnOpen(open, reset);

    // Only HTTP can ask for a password or a sign-in; TCP and UDP are open to anyone.
    const effectiveAccess: ShareAccess = protocol === "http" ? access : "public";
    const portError =
        port && !sharePortSchema.safeParse(port).success ? t("shareDialog.portInvalid") : null;
    const nameError = !optionalName.safeParse(name.trim().toLowerCase()).success
        ? t("shareDialog.nameInvalid")
        : null;
    const passwordError =
        effectiveAccess === "password" && password && password.length < 8
            ? t("shareDialog.passwordShort")
            : null;
    const ready =
        Boolean(source || serverId) &&
        Boolean(port) &&
        !portError &&
        !nameError &&
        (effectiveAccess !== "password" || password.length >= 8) &&
        (effectiveAccess !== "org" || Boolean(orgId)) &&
        (protocol !== "http" || effectiveAccess !== "public" || confirmPublic);

    async function submit(event: React.FormEvent): Promise<void> {
        event.preventDefault();
        if (!ready || pending) return;
        setPending(true);
        setError(null);
        const choice = {
            port: Number(port),
            protocol,
            name: name.trim().toLowerCase(),
            access: effectiveAccess,
            password: effectiveAccess === "password" ? password : undefined,
            orgId: effectiveAccess === "org" ? orgId : undefined,
            expiresIn: EXPIRY[expiry] || undefined,
            confirmPublic
        };
        const reply = await (source
            ? source.open(choice)
            : openServerShareAction({ originServerId: serverId, ...choice }));
        setPending(false);
        if (reply.error) {
            setError(reply.error);
            return;
        }
        setOpen(false);
        if (source) await source.onShared();
        else router.refresh();
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!pending) setOpen(next);
            }}
        >
            <DialogTrigger asChild>
                <Button size="sm" variant="outline">
                    <Share2 />
                    {t(source ? "shareDialog.share" : "shareDialog.trigger")}
                </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle className="truncate">
                        {source
                            ? t("shareDialog.machineTitle", { name: source.name })
                            : t("shareDialog.title")}
                    </DialogTitle>
                    <DialogDescription>
                        {source
                            ? t("shareDialog.machineDescription")
                            : t("shareDialog.description", { command: "polaris share 3000" })}
                    </DialogDescription>
                </DialogHeader>
                <form onSubmit={submit} className="flex flex-col gap-3">
                    {source ? null : (
                        <Field
                            label={`${t("shareDialog.server")} *`}
                            hint={t("shareDialog.serverHint")}
                        >
                            <DeployTargetPicker
                                scope="mine"
                                value={serverId || null}
                                onValueChange={setServerId}
                                placeholder={t("dialog.pickServer")}
                                aria-label={t("shareDialog.server")}
                                localLabel={(server) => t("dialog.thisMachine", { name: server })}
                            />
                        </Field>
                    )}
                    <Field label={`${t("shareDialog.port")} *`} error={portError}>
                        <Input
                            value={port}
                            onChange={(event) => setPort(event.target.value.replace(/\D/g, ""))}
                            inputMode="numeric"
                            placeholder="3000"
                            maxLength={5}
                            aria-invalid={portError ? true : undefined}
                        />
                    </Field>
                    <Field label={t("shareDialog.protocol")}>
                        <SegmentedControl
                            value={protocol}
                            onValueChange={setProtocol}
                            aria-label={t("shareDialog.protocol")}
                            options={[
                                { value: "http", label: t("shares.protocol.http") },
                                { value: "tcp", label: t("shares.protocol.tcp") },
                                { value: "udp", label: t("shares.protocol.udp") }
                            ]}
                        />
                    </Field>
                    <Field
                        label={t("shareDialog.name")}
                        hint={t("shareDialog.nameHint")}
                        error={nameError}
                    >
                        <Input
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            placeholder="my-app"
                            autoComplete="off"
                            spellCheck={false}
                            maxLength={40}
                            aria-invalid={nameError ? true : undefined}
                        />
                    </Field>
                    {protocol === "http" ? (
                        <Field label={t("shareDialog.access")}>
                            <SegmentedControl
                                value={access}
                                onValueChange={setAccess}
                                aria-label={t("shareDialog.access")}
                                options={[
                                    { value: "password", label: t("shares.access.password") },
                                    {
                                        value: "org",
                                        label: t("shares.access.org"),
                                        disabled: orgs.length === 0,
                                        title:
                                            orgs.length === 0 ? t("shareDialog.noOrgs") : undefined
                                    },
                                    { value: "public", label: t("shares.access.public") }
                                ]}
                            />
                        </Field>
                    ) : (
                        <p className="text-xs text-muted-foreground">{t("shareDialog.rawOpen")}</p>
                    )}
                    {effectiveAccess === "password" ? (
                        <Field label={`${t("shareDialog.password")} *`} error={passwordError}>
                            {/* enigma:allow-no-breach-check enigma:allow-identity-password -
                                a share's own passphrase, not a credential: it signs nobody
                                in and guesses at it are limited per share per address. */}
                            <Input
                                type="password"
                                generate="readable"
                                value={password}
                                onChange={(event) => setPassword(event.target.value)}
                                autoComplete="new-password"
                                maxLength={200}
                                aria-invalid={passwordError ? true : undefined}
                            />
                        </Field>
                    ) : null}
                    {effectiveAccess === "org" ? (
                        <Field label={`${t("shareDialog.org")} *`}>
                            <Select
                                value={orgId}
                                onValueChange={setOrgId}
                                placeholder={t("shareDialog.pickOrg")}
                                aria-label={t("shareDialog.org")}
                                options={orgs.map((org) => ({ value: org.id, label: org.name }))}
                            />
                        </Field>
                    ) : null}
                    {protocol === "http" && effectiveAccess === "public" ? (
                        <label className="flex items-start gap-2 text-sm">
                            <Checkbox
                                checked={confirmPublic}
                                onChange={(event) => setConfirmPublic(event.target.checked)}
                            />
                            <span>{t("shareDialog.confirmPublic")}</span>
                        </label>
                    ) : null}
                    <Field label={t("shareDialog.expiry")}>
                        <SegmentedControl
                            value={expiry}
                            onValueChange={setExpiry}
                            aria-label={t("shareDialog.expiry")}
                            options={(Object.keys(EXPIRY) as Expiry[]).map((key) => ({
                                value: key,
                                label: t(`shareDialog.expiries.${key}`)
                            }))}
                        />
                    </Field>
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button
                            type="button"
                            variant="ghost"
                            disabled={pending}
                            onClick={() => setOpen(false)}
                        >
                            {t("dialog.cancel")}
                        </Button>
                        <Button type="submit" aria-disabled={!ready || pending} disabled={pending}>
                            {pending ? t("shareDialog.sharing") : t("shareDialog.share")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

function Field({
    label,
    hint,
    error,
    children
}: {
    label: string;
    hint?: string;
    error?: string | null;
    children: React.ReactNode;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-1 text-sm">
            <span>{label}</span>
            {children}
            {error ? <span className="text-xs text-danger">{error}</span> : null}
            {hint && !error ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
        </div>
    );
}
