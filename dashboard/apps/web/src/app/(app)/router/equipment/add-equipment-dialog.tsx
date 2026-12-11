"use client";

/**
 * Adding a router or a controller. Two steps over HTTPS: the device's
 * certificate is read and shown first, and only once the operator trusts it are
 * the credentials sent - to that certificate and no other, from then on.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Field } from "../router-field";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { EquipmentSummary } from "@/lib/router/equipment/schema";
import {
    defaultPort,
    equipmentInputSchema,
    plainAllowed,
    normalizeHost,
    type EquipmentKind,
    type Scheme
} from "@/lib/router/equipment/schema";

/** The schema's messages, each with its sentence in `equipment.problems`. */
const PROBLEMS = [
    "required",
    "tooLong",
    "badText",
    "badHost",
    "badPort",
    "badSite",
    "badFingerprint",
    "plainPublic"
] as const;

export function AddEquipmentDialog({
    kind: initialKind,
    onClose,
    onAdded
}: {
    kind: EquipmentKind;
    onClose: () => void;
    onAdded: (item: EquipmentSummary) => void;
}) {
    const t = useTranslations("router");
    const [kind, setKind] = useState<EquipmentKind>(initialKind);
    const [name, setName] = useState(initialKind === "routeros" ? "MikroTik" : "UniFi");
    const [host, setHost] = useState("");
    const [scheme, setScheme] = useState<Scheme>("https");
    const [port, setPort] = useState("");
    const [username, setUsername] = useState(initialKind === "routeros" ? "admin" : "");
    const [password, setPassword] = useState("");
    const [site, setSite] = useState("default");
    const [fingerprint, setFingerprint] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const portNumber = port.trim() === "" ? null : Number(port.replace(/\D/g, ""));
    const input = {
        kind,
        name,
        host,
        port: portNumber,
        scheme,
        username,
        password,
        site,
        fingerprint
    };
    const parsed = equipmentInputSchema.safeParse(input);
    const issues = parsed.success ? [] : parsed.error.issues;
    const issueOf = (field: string) => {
        const touched = { host, port, username, name, site }[field as "host"];
        if (touched === undefined || touched.trim() === "") return null;
        const issue = issues.find((one) => one.path[0] === field);
        if (!issue) return null;
        const code = PROBLEMS.find((one) => one === issue.message) ?? "badText";
        return t(`equipment.problems.${code}`);
    };
    const plainBlocked =
        scheme === "http" && host.trim() !== "" && !plainAllowed(normalizeHost(host));
    const effectivePort = portNumber ?? defaultPort(kind, scheme);
    const ready = parsed.success;

    function edited<T>(set: (value: T) => void) {
        return (value: T) => {
            set(value);
            setFingerprint(null);
            setError(null);
        };
    }

    async function submit() {
        if (!ready || busy) return;
        setBusy(true);
        setError(null);
        try {
            if (scheme === "https" && !fingerprint) {
                const answer = await actions.probeEquipmentAction(input);
                if (answer.error !== undefined) setError(answer.error);
                else setFingerprint(answer.fingerprint);
                return;
            }
            const answer = await actions.addEquipmentAction(input);
            if (answer.error !== undefined) setError(answer.error);
            else onAdded(answer.item);
        } catch {
            setError(t("errors.generic"));
        } finally {
            setBusy(false);
        }
    }

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("equipment.addTitle")}</ui.DialogTitle>
                    <ui.DialogDescription>
                        {kind === "routeros"
                            ? t("equipment.addRouterBody")
                            : t("equipment.addUnifiBody")}
                    </ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <Field id="equipment-kind" label={t("equipment.kind")}>
                        <ui.Select
                            id="equipment-kind"
                            aria-label={t("equipment.kind")}
                            value={kind}
                            onValueChange={(value) => {
                                const next = value === "unifi" ? "unifi" : "routeros";
                                edited(setKind)(next);
                            }}
                            options={[
                                { value: "routeros", label: t("equipment.kinds.routeros") },
                                { value: "unifi", label: t("equipment.kinds.unifi") }
                            ]}
                        />
                    </Field>
                    <Field id="equipment-name" label={`${t("name")} *`} error={issueOf("name")}>
                        <ui.Input
                            id="equipment-name"
                            value={name}
                            maxLength={64}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="equipment-host"
                        label={`${t("equipment.host")} *`}
                        error={issueOf("host")}
                        hint={
                            kind === "routeros"
                                ? t("equipment.hostRouterHint")
                                : t("equipment.hostUnifiHint")
                        }
                    >
                        <ui.Input
                            id="equipment-host"
                            className="font-mono"
                            placeholder="192.168.88.1"
                            value={host}
                            autoComplete="off"
                            onChange={(event) => edited(setHost)(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="equipment-scheme"
                        label={t("equipment.scheme")}
                        error={plainBlocked ? t("equipment.problems.plainPublic") : null}
                        hint={
                            scheme === "http" ? t("equipment.plainHint") : t("equipment.httpsHint")
                        }
                    >
                        <ui.Select
                            id="equipment-scheme"
                            aria-label={t("equipment.scheme")}
                            value={scheme}
                            onValueChange={(value) =>
                                edited(setScheme)(value === "http" ? "http" : "https")
                            }
                            options={[
                                // i18n-ignore: a protocol's own name
                                { value: "https", label: "HTTPS" },
                                { value: "http", label: t("equipment.plainLabel") }
                            ]}
                        />
                    </Field>
                    <Field id="equipment-port" label={t("equipment.port")} error={issueOf("port")}>
                        <ui.Input
                            id="equipment-port"
                            className="font-mono"
                            inputMode="numeric"
                            placeholder={String(defaultPort(kind, scheme))}
                            value={port}
                            onChange={(event) => edited(setPort)(event.target.value)}
                        />
                    </Field>
                    {kind === "unifi" ? (
                        <Field
                            id="equipment-site"
                            label={t("equipment.site")}
                            error={issueOf("site")}
                            hint={t("equipment.siteHint")}
                        >
                            <ui.Input
                                id="equipment-site"
                                className="font-mono"
                                value={site}
                                onChange={(event) => edited(setSite)(event.target.value)}
                            />
                        </Field>
                    ) : null}
                    <Field
                        id="equipment-user"
                        label={`${t("equipment.username")} *`}
                        error={issueOf("username")}
                        hint={
                            kind === "routeros"
                                ? t("equipment.userRouterHint")
                                : t("equipment.userUnifiHint")
                        }
                    >
                        <ui.Input
                            id="equipment-user"
                            autoComplete="off"
                            value={username}
                            onChange={(event) => edited(setUsername)(event.target.value)}
                        />
                    </Field>
                    {/* The password a device already has, typed to sign in to it: nothing is
                        created here. enigma:allow-no-breach-check enigma:allow-identity-password */}
                    <Field id="equipment-password" label={`${t("equipment.password")} *`}>
                        <ui.Input
                            id="equipment-password"
                            type="password"
                            autoComplete="new-password"
                            value={password}
                            onChange={(event) => edited(setPassword)(event.target.value)}
                        />
                    </Field>
                    {fingerprint ? (
                        <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-3 sm:col-span-2">
                            <p className="text-sm font-medium">{t("equipment.trustTitle")}</p>
                            <p className="text-xs text-muted-foreground">
                                {t("equipment.trustBody", {
                                    address: `${normalizeHost(host)}:${effectivePort}`
                                })}
                            </p>
                            <code className="break-all font-mono text-xs">{fingerprint}</code>
                        </div>
                    ) : null}
                    {error ? (
                        <p role="alert" className="text-sm text-danger sm:col-span-2">
                            {error}
                        </p>
                    ) : null}
                    <button type="submit" hidden />
                </form>
                <ui.DialogFooter>
                    <ui.Button variant="ghost" size="sm" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        aria-disabled={!ready || busy}
                        onClick={() => void submit()}
                    >
                        {busy
                            ? t("equipment.checking")
                            : scheme === "https" && !fingerprint
                              ? t("equipment.readCertificate")
                              : fingerprint
                                ? t("equipment.trustAndAdd")
                                : t("equipment.add")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
