"use client";

/**
 * Adding a piece of network equipment. The make comes first, picked from the
 * makes Polaris has a driver for (`lib/router/equipment/providers.ts`) the way
 * Places picks one: found by typing, with a way back to the list. Then two
 * steps over HTTPS: the device's certificate is read and shown first, and only
 * once the operator trusts it are the credentials sent - to that certificate
 * and no other, from then on.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Field } from "../router-field";
import { AlreadyListed, listedRowId, useRevealListed } from "@/components/already-listed";
import { useEffect, useMemo, useState } from "react";
import { NetworkDiscovery } from "./network-discovery";
import { findListed } from "@/lib/list-entry";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { EquipmentSummary } from "@/lib/router/equipment/schema";
import {
    EQUIPMENT_PROVIDERS,
    providerOf,
    type EquipmentProvider
} from "@/lib/router/equipment/providers";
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

/** A make's own mark, on a white tile so a dark one reads in either theme. */
export function ProviderLogo({ provider }: { provider: EquipmentProvider }) {
    return (
        <span
            aria-hidden="true"
            className="flex size-6 w-8 shrink-0 items-center justify-center rounded-md bg-white ring-1 ring-border"
        >
            <img src={provider.logo} alt="" className="size-4 shrink-0 object-contain" />
        </span>
    );
}

/** Whether a field still holds what some make filled in, so picking another may replace it. */
const untouched = (value: string, key: "suggestedName" | "suggestedUsername") =>
    value.trim() === "" || EQUIPMENT_PROVIDERS.some((one) => one[key] === value);

export function AddEquipmentDialog({
    existing,
    siteId = null,
    initialHost = "",
    onClose,
    onAdded,
    onManageNatively = onClose,
    onRunController = null
}: {
    /** What is already on the list, so the same device is named before the server is asked. */
    existing: readonly EquipmentSummary[];
    /** The site chosen on screen: what is added goes there. Null: the first site. */
    siteId?: string | null;
    /** An address offered from elsewhere (a gateway on the sites list). */
    initialHost?: string;
    onClose: () => void;
    onAdded: (item: EquipmentSummary) => void;
    /** An access point no controller holds: go to where Polaris manages one itself. */
    onManageNatively?: (address?: string) => void;
    /** Start the controller Polaris can run, when it can. */
    onRunController?: (() => void) | null;
}) {
    const t = useTranslations("router");
    /** No make until one is picked: the list is the first step. */
    const [kind, setKind] = useState<EquipmentKind | null>(null);
    const [query, setQuery] = useState("");
    const [name, setName] = useState("");
    const [host, setHost] = useState(initialHost);
    const [scheme, setScheme] = useState<Scheme>("https");
    const [port, setPort] = useState("");
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [site, setSite] = useState("default");
    const [fingerprint, setFingerprint] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** The router this server goes out through, offered for a router's address. */
    const [gateway, setGateway] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        void actions
            .hostGatewayAction()
            .then((answer) => live && answer.error === undefined && setGateway(answer.gateway))
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, []);

    const shown = useMemo(() => {
        const words = ui.foldSearch(query).split(/\s+/).filter(Boolean);
        return EQUIPMENT_PROVIDERS.filter((provider) => {
            const text = ui.foldSearch(
                [
                    provider.brand,
                    provider.product,
                    t(`equipment.roleNames.${provider.role}`),
                    ...provider.keywords
                ].join(" ")
            );
            return words.every((word) => text.includes(word));
        });
    }, [query, t]);
    const entries = useMemo<ui.CatalogEntry[]>(
        () =>
            shown.map((provider) => ({
                key: provider.kind,
                logo: <ProviderLogo provider={provider} />,
                title: provider.brand,
                lines: [`${provider.product} - ${t(`equipment.roleNames.${provider.role}`)}`]
            })),
        [shown, t]
    );

    const portNumber = port.trim() === "" ? null : Number(port.replace(/\D/g, ""));
    const input = {
        kind: kind ?? EQUIPMENT_PROVIDERS[0]!.kind,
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
    const effectivePort = portNumber ?? defaultPort(input.kind, scheme);
    // The server refuses the same host and port too (`addEquipment`); this says so as it is typed.
    const listed = findListed(
        existing.filter((one) => one.port === effectivePort),
        host,
        (one) => one.host,
        normalizeHost
    );
    const ready = kind !== null && parsed.success && !listed;
    const { reveal, onCloseAutoFocus } = useRevealListed();

    function edited<T>(set: (value: T) => void) {
        return (value: T) => {
            set(value);
            setFingerprint(null);
            setError(null);
        };
    }

    function pick(key: string) {
        const provider = EQUIPMENT_PROVIDERS.find((one) => one.kind === key);
        if (!provider) return;
        setKind(provider.kind);
        if (untouched(name, "suggestedName")) setName(provider.suggestedName);
        if (untouched(username, "suggestedUsername")) setUsername(provider.suggestedUsername);
        setFingerprint(null);
        setError(null);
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
            const answer = await actions.addEquipmentAction({ ...input, siteId });
            if (answer.error !== undefined) setError(answer.error);
            else onAdded(answer.item);
        } catch {
            setError(t("errors.generic"));
        } finally {
            setBusy(false);
        }
    }

    const provider = kind === null ? null : providerOf(kind);
    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent onCloseAutoFocus={onCloseAutoFocus}>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("equipment.addTitle")}</ui.DialogTitle>
                    {provider ? (
                        <ui.DialogDescription>
                            {t(`equipment.providerCopy.${provider.kind}.body`)}
                        </ui.DialogDescription>
                    ) : null}
                </ui.DialogHeader>
                {provider === null ? (
                    <div className="flex min-w-0 flex-col gap-2">
                        <ui.SearchField
                            autoFocus
                            value={query}
                            placeholder={t("equipment.search")}
                            aria-label={t("equipment.search")}
                            onChange={(event) => setQuery(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key !== "Enter" || !shown[0]) return;
                                event.preventDefault();
                                pick(shown[0].kind);
                            }}
                        />
                        <ui.CatalogList
                            label={t("equipment.make")}
                            className="max-h-[min(24rem,55vh)]"
                            entries={entries}
                            onPick={pick}
                            empty={t("equipment.noMatch", { query: query.trim() })}
                        />
                    </div>
                ) : (
                    <form
                        className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void submit();
                        }}
                    >
                        <div className="min-w-0 sm:col-span-2">
                            <ui.CatalogPicked
                                logo={<ProviderLogo provider={provider} />}
                                title={provider.brand}
                                lines={[
                                    `${provider.product} - ${t(`equipment.roleNames.${provider.role}`)}`
                                ]}
                                action={
                                    <ui.Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => {
                                            setKind(null);
                                            setFingerprint(null);
                                            setError(null);
                                        }}
                                    >
                                        {t("equipment.change")}
                                    </ui.Button>
                                }
                            />
                        </div>
                        {provider.kind === "unifi" ? (
                            <div className="min-w-0 sm:col-span-2">
                                <NetworkDiscovery
                                    isListed={(address, at) =>
                                        findListed(
                                            existing.filter((one) => one.port === at),
                                            address,
                                            (one) => one.host,
                                            normalizeHost
                                        ) !== null
                                    }
                                    onPick={(picked) => {
                                        edited(setHost)(picked.host);
                                        setScheme("https");
                                        setPort(String(picked.port));
                                    }}
                                    onManageNatively={onManageNatively}
                                    onRunController={onRunController}
                                />
                            </div>
                        ) : gateway && normalizeHost(host) !== gateway ? (
                            <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted-foreground sm:col-span-2">
                                {t("equipment.discovery.gatewayHint")}
                                <span className="font-mono">{gateway}</span>
                                <ui.Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    aria-label={t("equipment.discovery.useAddress", {
                                        address: gateway
                                    })}
                                    onClick={() => edited(setHost)(gateway)}
                                >
                                    {t("equipment.discovery.use")}
                                </ui.Button>
                            </p>
                        ) : null}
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
                            error={
                                listed ? (
                                    <AlreadyListed
                                        name={listed.name}
                                        message={t("equipment.errors.listed", {
                                            name: listed.name
                                        })}
                                        onShow={() => {
                                            reveal(listedRowId("equipment", listed.id));
                                            onClose();
                                        }}
                                    />
                                ) : (
                                    issueOf("host")
                                )
                            }
                            hint={t(`equipment.providerCopy.${provider.kind}.hostHint`)}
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
                                scheme === "http"
                                    ? t("equipment.plainHint")
                                    : t("equipment.httpsHint")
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
                        <Field
                            id="equipment-port"
                            label={t("equipment.port")}
                            error={issueOf("port")}
                        >
                            <ui.Input
                                id="equipment-port"
                                className="font-mono"
                                inputMode="numeric"
                                placeholder={String(defaultPort(provider.kind, scheme))}
                                value={port}
                                onChange={(event) => edited(setPort)(event.target.value)}
                            />
                        </Field>
                        {provider.sites ? (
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
                            hint={t(`equipment.providerCopy.${provider.kind}.userHint`)}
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
                        <Field
                            id="equipment-password"
                            label={kind === "routeros" ? t("equipment.password") : `${t("equipment.password")} *`}
                            hint={kind === "routeros" ? t("equipment.passwordOptionalHint") : undefined}
                        >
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
                )}
                <ui.DialogFooter>
                    <ui.Button variant="ghost" size="sm" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    {provider ? (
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
                    ) : null}
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
