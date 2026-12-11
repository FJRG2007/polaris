"use client";

/**
 * Bank connections. Three providers: SimpleFIN Bridge (a setup token pasted
 * here), Enable Banking for European banks and PayPal. Enable Banking goes
 * through one application for the whole instance, which an administrator sets
 * up in Management > Polaris apps > Finance > Settings; until then it is
 * switched off, saying so, with a button to those settings for an
 * administrator. PayPal lets an app read only the account it belongs to, so
 * connecting PayPal asks for that account's REST app (checked with PayPal,
 * sealed on the connection, never shown again). Each connection
 * shows when it last synced, when the bank's consent ends and, when it
 * failed, what to do, with Sync now and Remove beside it. Coming back from a
 * bank (`?bank=`) says how the sign-in went.
 */

import * as act from "../actions/books";
import { hostUi } from "@polaris/app-host/client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Link2, RefreshCw, Settings2 } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { unwrap, useFinanceRead, useFinanceT } from "./i18n";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import type { BankChoiceView, BankConnectionView, BankProviderAppView } from "../model/views";
import { connectBankInput, enableBankingStartInput, paypalConnectInput, paypalPartnerStartInput } from "../model/schemas";
import { BANK_PROVIDERS, ENABLE_BANKING_COUNTRIES, FINANCE_ADMIN_SETTINGS_HREF, claimUrlFromToken, needsApp, paypalConnectKind, type BankProvider, type ProviderWithApp } from "../model/banking";
import { Badge, Button, CountryFlag, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, EmptyState, Input, Select, Textarea, useToast } from "@polaris/ui";

type Data = { connections: BankConnectionView[]; apps: BankProviderAppView[]; admin: boolean; paypalPartner: boolean };

type Opened = { kind: "simplefin" } | { kind: "enable_banking"; connectionId: string | null } | { kind: "paypal"; connectionId: string | null };

/** What coming back from a bank means, by the `?bank=` the callback sent. */
const RETURNS = ["connected", "cancelled", "expired", "noAccounts", "appMissing", "appRejected", "paypalNoConsent", "paypalPartnerRejected", "forbidden", "failed"] as const;

export function BankingScreen(_props: { manager: boolean }) {
    const t = useFinanceT();
    const toast = useToast();
    const router = useRouter();
    const params = useSearchParams();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [opened, setOpened] = useState<Opened | null>(null);
    const [syncing, setSyncing] = useState<string | null>(null);
    const read = useCallback(async () => {
        const answer = await unwrap(() => act.listConnectionsAction(), t("errors.readFailed"));
        return { connections: answer.connections, apps: answer.apps, admin: answer.admin, paypalPartner: answer.paypalPartner };
    }, [t]);
    const data = useFinanceRead<Data>("banking", read);

    // Back from the bank: say how it went once, then drop it from the address.
    const returned = params.get("bank");
    useEffect(() => {
        if (!returned) return;
        const known = (RETURNS as readonly string[]).includes(returned) ? (returned as (typeof RETURNS)[number]) : "failed";
        toast.show({ title: t(`banking.return.${known}`) });
        router.replace("/finance/banking");
        if (known === "connected") data.refresh();
    }, [returned]);

    const appOf = (provider: ProviderWithApp) => data.data?.apps.find((one) => one.provider === provider);
    const ready = (provider: BankProvider) => !needsApp(provider) || Boolean(appOf(provider)?.configured);
    const hasPayPal = Boolean(data.data?.connections.some((one) => one.provider === "paypal"));

    const sync = async (connection: BankConnectionView) => {
        if (syncing) return;
        setSyncing(connection.id);
        try {
            const answer = await unwrap(() => act.syncBankAction({ id: connection.id }), t("errors.saveFailed"));
            toast.show({ title: t("import.done", { added: answer.added }) });
        } catch (caught) {
            toast.show({ title: t("banking.syncFailedTitle"), body: (caught as Error).message });
        } finally {
            setSyncing(null);
            data.refresh();
        }
    };

    const remove = async (connection: BankConnectionView) => {
        const ok = await confirm({ title: t("banking.removeTitle"), description: t("banking.removeBody"), confirmLabel: t("actions.remove"), danger: true });
        if (!ok || !data.data) return;
        const before = data.data;
        data.replace({ ...before, connections: before.connections.filter((one) => one.id !== connection.id) });
        try {
            await unwrap(() => act.removeBankAction({ id: connection.id }), t("errors.saveFailed"));
        } catch (caught) {
            data.replace(before);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const reconnect = (connection: BankConnectionView) => {
        if (connection.provider === "enable_banking") setOpened({ kind: "enable_banking", connectionId: connection.id });
        else if (connection.provider === "paypal") setOpened({ kind: "paypal", connectionId: connection.id });
        else setOpened({ kind: "simplefin" });
    };

    const connectWith = (provider: BankProvider) => {
        // Switched off: an administrator is taken to where it is switched on; nobody else is offered it.
        if (!ready(provider)) {
            if (data.data?.admin) router.push(FINANCE_ADMIN_SETTINGS_HREF);
            return;
        }
        if (provider === "enable_banking") setOpened({ kind: "enable_banking", connectionId: null });
        else if (provider === "paypal") setOpened({ kind: "paypal", connectionId: null });
        else setOpened({ kind: "simplefin" });
    };
    /** Why a provider is off, in the reader's terms: only an administrator can switch it on. */
    const offReason = data.data?.admin ? t("banking.adminSetUp") : t("banking.adminMissing");

    return (
        <section className="flex flex-col gap-4">
            {confirmNode}
            <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-[1_1_16rem] text-sm text-muted-foreground">{t("banking.intro")}</p>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button aria-disabled={!data.data}>
                            <Link2 className="size-4 shrink-0" aria-hidden />
                            {t("banking.connect")}
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-72">
                        {BANK_PROVIDERS.map((provider) => {
                            const blocked = (provider === "paypal" && hasPayPal) || (!ready(provider) && !data.data?.admin);
                            return (
                                <DropdownMenuItem key={provider} disabled={blocked} onSelect={() => connectWith(provider)}>
                                    <span className="flex min-w-0 flex-col">
                                        <span className="truncate">{t(`banking.provider.${provider}.name`)}</span>
                                        {needsApp(provider) && !ready(provider) ? (
                                            <span className="text-xs text-muted-foreground">{offReason}</span>
                                        ) : blocked ? (
                                            <span className="text-xs text-muted-foreground">{t("banking.paypalExists")}</span>
                                        ) : null}
                                    </span>
                                </DropdownMenuItem>
                            );
                        })}
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            {data.data === null ? (
                data.error ? <ReadFailed message={data.error} retry={data.refresh} /> : <RowsSkeleton rows={2} />
            ) : data.data.connections.length === 0 ? (
                <EmptyState icon={<Link2 className="size-6" />} title={t("banking.emptyTitle")} description={t("banking.emptyBody")} />
            ) : (
                <ul className="flex flex-col divide-y rounded-lg border">
                    {data.data.connections.map((connection) => (
                        <li key={connection.id} className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
                            <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                                <span className="flex min-w-0 items-center gap-2">
                                    <span className="truncate text-sm font-medium" title={connection.label}>{connection.label}</span>
                                    <Badge variant={connection.status === "active" ? "success" : "warning"}>{t(`banking.status.${connection.status}`)}</Badge>
                                </span>
                                <span className="truncate text-xs text-muted-foreground" title={connection.lastError || undefined}>
                                    {connection.lastError ||
                                        (connection.lastSyncAt ? t("banking.lastSync", { when: format.dateTime(connection.lastSyncAt), accounts: connection.accounts }) : t("banking.neverSynced"))}
                                </span>
                                {connection.validUntil ? <span className="truncate text-xs text-muted-foreground">{t("banking.validUntil", { when: format.date(connection.validUntil) })}</span> : null}
                            </div>
                            {connection.status === "reconnect" ? (
                                <Button className="ms-auto" size="sm" variant="outline" onClick={() => reconnect(connection)}>
                                    {t("banking.reconnect")}
                                </Button>
                            ) : (
                                <Button size="sm" variant="outline" onClick={() => void sync(connection)} aria-disabled={syncing !== null}>
                                    <RefreshCw className={`size-4 shrink-0 ${syncing === connection.id ? "animate-spin" : ""}`} aria-hidden />
                                    {t("banking.sync")}
                                </Button>
                            )}
                            <Button size="sm" variant="ghost" onClick={() => void remove(connection)} aria-label={t("actions.removeNamed", { name: connection.label })}>
                                {t("actions.remove")}
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            <div className="flex flex-col gap-2">
                <h2 className="text-sm font-semibold">{t("banking.providers")}</h2>
                <ul className="flex flex-col divide-y rounded-lg border text-sm">
                    {BANK_PROVIDERS.map((provider) => {
                        const app = needsApp(provider) ? appOf(provider) : undefined;
                        const on = data.data ? ready(provider) : false;
                        return (
                            <li key={provider} className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
                                <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                                    <span className="font-medium">{t(`banking.provider.${provider}.name`)}</span>
                                    <span className="text-xs text-muted-foreground">
                                        {needsApp(provider)
                                            ? app?.configured
                                                ? t("banking.adminReady")
                                                : offReason
                                            : provider === "paypal" && data.data?.paypalPartner
                                              ? t("banking.paypal.partnerHint")
                                              : t(`banking.provider.${provider}.needs`)}
                                    </span>
                                </div>
                                {data.data === null ? null : (
                                    <Badge variant={on ? "success" : "neutral"}>{on ? t("banking.available") : t("banking.notSetUp")}</Badge>
                                )}
                                {needsApp(provider) && data.data?.admin ? (
                                    <Button className="ms-auto" size="sm" variant="outline" asChild>
                                        <Link href={FINANCE_ADMIN_SETTINGS_HREF}>
                                            <Settings2 className="size-4 shrink-0" aria-hidden />
                                            {app?.configured ? t("banking.app.change") : t("banking.app.setUp")}
                                        </Link>
                                    </Button>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            </div>
            {opened?.kind === "simplefin" ? <SimpleFinDialog onClose={() => setOpened(null)} onDone={data.refresh} /> : null}
            {opened?.kind === "enable_banking" ? <EnableBankingDialog connectionId={opened.connectionId} onClose={() => setOpened(null)} /> : null}
            {opened?.kind === "paypal" && data.data ? (
                // Partner mode set up by the administrator: PayPal's consent page; otherwise the person's own app.
                paypalConnectKind(data.data.paypalPartner) === "partner" ? (
                    <PayPalPartnerDialog connectionId={opened.connectionId} onClose={() => setOpened(null)} />
                ) : (
                    <PayPalDialog connectionId={opened.connectionId} onClose={() => setOpened(null)} onDone={data.refresh} />
                )
            ) : null}
        </section>
    );
}

function SimpleFinDialog(props: { onClose: () => void; onDone: () => void }) {
    const t = useFinanceT();
    const toast = useToast();
    const [token, setToken] = useState("");
    const [label, setLabel] = useState("");
    const parsed = connectBankInput.safeParse({ token, label });
    const readable = parsed.success && claimUrlFromToken(parsed.data.token) !== null;
    return (
        <FormDialog
            title={t("banking.connectTitle")}
            submitLabel={t("banking.connect")}
            ready={readable}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                const answer = await unwrap(() => act.connectBankAction(parsed.data), t("errors.saveFailed"));
                toast.show({ title: t("banking.connected"), body: t("import.done", { added: answer.added }) });
                props.onDone();
            }}
        >
            <p className="text-sm text-muted-foreground">{t("banking.tokenHint")}</p>
            <Field label={t("banking.token")} required error={token.trim() && !readable ? t("banking.badToken") : null}>
                <Textarea value={token} onChange={(event) => setToken(event.target.value)} rows={4} autoFocus spellCheck={false} autoComplete="off" />
            </Field>
            <Field label={t("banking.label")}>
                <Input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder="SimpleFIN" />
            </Field>
        </FormDialog>
    );
}

/** Picks the person's bank and sends them to it; they come back to the callback, then here. */
function EnableBankingDialog(props: { connectionId: string | null; onClose: () => void }) {
    const t = useFinanceT();
    const locale = hostUi.i18nProvider.useLocale();
    const region = locale.split("-")[1]?.toUpperCase() ?? "";
    const [country, setCountry] = useState<string>((ENABLE_BANKING_COUNTRIES as readonly string[]).includes(region) ? region : "ES");
    const [bankName, setBankName] = useState("");
    const [label, setLabel] = useState("");
    const readBanks = useCallback(async () => (await unwrap(() => act.listBanksAction({ country }), t("errors.readFailed"))).banks, [country, t]);
    const banks = useFinanceRead<BankChoiceView[]>(`banks:${country}`, readBanks);
    const names = new Intl.DisplayNames([locale], { type: "region" });
    const parsed = enableBankingStartInput.safeParse({ country, bankName, label, connectionId: props.connectionId });
    const known = Boolean(banks.data?.some((bank) => bank.name === bankName));
    return (
        <FormDialog
            title={props.connectionId ? t("banking.enableBanking.renewTitle") : t("banking.enableBanking.title")}
            submitLabel={t("banking.enableBanking.go")}
            ready={parsed.success && known}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                const answer = await unwrap(() => act.startEnableBankingAction(parsed.data), t("errors.saveFailed"));
                window.location.assign(answer.url);
                // The page is leaving for the bank; the dialog stays as it is until it does.
                await new Promise(() => undefined);
            }}
        >
            <p className="text-sm text-muted-foreground">{t("banking.enableBanking.hint")}</p>
            <Field label={t("banking.enableBanking.country")} required>
                <Select
                    value={country}
                    onValueChange={(value) => {
                        setCountry(value);
                        setBankName("");
                    }}
                    options={ENABLE_BANKING_COUNTRIES.map((code) => ({ value: code, label: names.of(code) ?? code, icon: <CountryFlag code={code} /> })).sort((a, b) => a.label.localeCompare(b.label, locale))}
                />
            </Field>
            <Field label={t("banking.enableBanking.bank")} required>
                {banks.data === null ? (
                    banks.error ? <p className="text-sm text-danger">{banks.error}</p> : <RowsSkeleton rows={1} />
                ) : banks.data.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("banking.enableBanking.noBanks")}</p>
                ) : (
                    <Select value={bankName} onValueChange={setBankName} placeholder={t("banking.enableBanking.pickBank")} options={banks.data.map((bank) => ({ value: bank.name, label: bank.name }))} />
                )}
            </Field>
            {props.connectionId ? null : (
                <Field label={t("banking.label")}>
                    <Input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder={bankName || undefined} />
                </Field>
            )}
        </FormDialog>
    );
}

/**
 * Connects a PayPal account by the REST app that belongs to it, or gives a
 * connection new credentials. The secret is checked with PayPal and never
 * shown back.
 */
function PayPalDialog(props: { connectionId: string | null; onClose: () => void; onDone: () => void; }) {
    const t = useFinanceT();
    const toast = useToast();
    const [label, setLabel] = useState("");
    const [clientId, setClientId] = useState("");
    const [secret, setSecret] = useState("");
    const [environment, setEnvironment] = useState<"live" | "sandbox">("live");
    const parsed = paypalConnectInput.safeParse({ label, clientId, secret, environment, connectionId: props.connectionId });
    const bad = (path: "clientId" | "secret", value: string) => (value.trim() && !parsed.success && parsed.error.issues.some((issue) => issue.path[0] === path) ? t(`banking.app.invalid.${path}`) : null);
    return (
        <FormDialog
            title={props.connectionId ? t("banking.paypal.renewTitle") : t("banking.paypal.title")}
            submitLabel={props.connectionId ? t("banking.app.save") : t("banking.connect")}
            ready={parsed.success}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                const answer = await unwrap(() => act.connectPayPalAction(parsed.data), t("errors.saveFailed"));
                toast.show({ title: t("banking.connected"), body: t("import.done", { added: answer.added }) });
                props.onDone();
            }}
        >
            <p className="text-sm text-muted-foreground">{t("banking.paypal.hint")}</p>
            <Field label={t("banking.app.clientId")} required error={bad("clientId", clientId)}>
                <Input value={clientId} onChange={(event) => setClientId(event.target.value)} maxLength={200} autoFocus spellCheck={false} autoComplete="off" />
            </Field>
            <Field label={t("banking.app.secret")} required error={bad("secret", secret)}>
                <Input type="password" value={secret} onChange={(event) => setSecret(event.target.value)} maxLength={200} spellCheck={false} autoComplete="off" />
            </Field>
            <Field label={t("banking.app.environment")}>
                <Select
                    value={environment}
                    onValueChange={(value) => setEnvironment(value as "live" | "sandbox")}
                    options={[
                        { value: "live", label: t("banking.app.live") },
                        { value: "sandbox", label: t("banking.app.sandbox") }
                    ]}
                />
            </Field>
            {props.connectionId ? null : (
                <Field label={t("banking.label")}>
                    <Input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder="PayPal" />
                </Field>
            )}
        </FormDialog>
    );
}

/**
 * PayPal in partner mode: the person goes to PayPal, signs in and allows the
 * instance to read their transactions and balance, then comes back to the
 * callback, then here. Nothing to paste.
 */
function PayPalPartnerDialog(props: { connectionId: string | null; onClose: () => void }) {
    const t = useFinanceT();
    const [label, setLabel] = useState("");
    const parsed = paypalPartnerStartInput.safeParse({ label, connectionId: props.connectionId });
    return (
        <FormDialog
            title={props.connectionId ? t("banking.paypal.partnerRenewTitle") : t("banking.paypal.partnerTitle")}
            submitLabel={t("banking.paypal.go")}
            ready={parsed.success}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                const answer = await unwrap(() => act.startPayPalPartnerAction(parsed.data), t("errors.saveFailed"));
                window.location.assign(answer.url);
                // The page is leaving for PayPal; the dialog stays as it is until it does.
                await new Promise(() => undefined);
            }}
        >
            <p className="text-sm text-muted-foreground">{t("banking.paypal.partnerHint")}</p>
            {props.connectionId ? null : (
                <Field label={t("banking.label")}>
                    <Input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder="PayPal" autoFocus />
                </Field>
            )}
        </FormDialog>
    );
}
