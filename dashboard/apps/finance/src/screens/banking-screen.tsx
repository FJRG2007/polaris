"use client";

/**
 * Bank connections. Three providers: SimpleFIN Bridge (a setup token pasted
 * here), Enable Banking for European banks and PayPal. The last two go through
 * an application the shelf sets up once on this screen - its credentials are
 * checked with the provider, sealed on the server and never shown again -
 * and stay switched off, saying what they need, until it is. Each connection
 * shows when it last synced, when the bank's consent ends and, when it
 * failed, what to do, with Sync now and Remove beside it. Coming back from a
 * bank (`?bank=`) says how the sign-in went.
 */

import * as act from "../actions/books";
import { hostUi } from "@polaris/app-host/client";
import { useCallback, useEffect, useState } from "react";
import { Link2, RefreshCw, Settings2 } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { unwrap, useFinanceRead, useFinanceT } from "./i18n";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import type { BankChoiceView, BankConnectionView, BankProviderAppView } from "../model/views";
import { connectBankInput, enableBankingStartInput, paypalConnectInput, providerAppInput } from "../model/schemas";
import { BANK_PROVIDERS, ENABLE_BANKING_COUNTRIES, claimUrlFromToken, needsApp, type BankProvider, type ProviderWithApp } from "../model/banking";
import { Badge, Button, CopyButton, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, EmptyState, Input, Select, Textarea, useToast } from "@polaris/ui";

type Data = { connections: BankConnectionView[]; apps: BankProviderAppView[]; redirectUrl: string };

type Opened = { kind: "simplefin" } | { kind: "enable_banking"; connectionId: string | null } | { kind: "paypal" } | { kind: "app"; provider: ProviderWithApp };

/** What coming back from a bank means, by the `?bank=` the callback sent. */
const RETURNS = ["connected", "cancelled", "expired", "noAccounts", "appMissing", "appRejected", "forbidden", "failed"] as const;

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
        return { connections: answer.connections, apps: answer.apps, redirectUrl: answer.redirectUrl };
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

    const removeApp = async (provider: ProviderWithApp) => {
        const ok = await confirm({ title: t("banking.app.removeTitle", { provider: t(`banking.provider.${provider}.name`) }), description: t("banking.app.removeBody"), confirmLabel: t("actions.remove"), danger: true });
        if (!ok || !data.data) return;
        const before = data.data;
        data.replace({ ...before, apps: before.apps.map((one) => (one.provider === provider ? { ...one, configured: false, publicId: "", updatedAt: null } : one)) });
        try {
            await unwrap(() => act.removeProviderAppAction({ provider }), t("errors.saveFailed"));
        } catch (caught) {
            data.replace(before);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const reconnect = (connection: BankConnectionView) => {
        if (connection.provider === "enable_banking") setOpened({ kind: "enable_banking", connectionId: connection.id });
        else if (connection.provider === "paypal") setOpened({ kind: "app", provider: "paypal" });
        else setOpened({ kind: "simplefin" });
    };

    const connectWith = (provider: BankProvider) => {
        if (!ready(provider) && needsApp(provider)) setOpened({ kind: "app", provider });
        else if (provider === "enable_banking") setOpened({ kind: "enable_banking", connectionId: null });
        else setOpened({ kind: provider === "paypal" ? "paypal" : "simplefin" });
    };

    return (
        <section className="flex flex-col gap-4">
            {confirmNode}
            <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-sm text-muted-foreground">{t("banking.intro")}</p>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button aria-disabled={!data.data}>
                            <Link2 className="size-4 shrink-0" aria-hidden />
                            {t("banking.connect")}
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-72">
                        {BANK_PROVIDERS.map((provider) => {
                            const blocked = provider === "paypal" && hasPayPal;
                            return (
                                <DropdownMenuItem key={provider} disabled={blocked} onSelect={() => connectWith(provider)}>
                                    <span className="flex min-w-0 flex-col">
                                        <span className="truncate">{t(`banking.provider.${provider}.name`)}</span>
                                        {blocked ? (
                                            <span className="text-xs text-muted-foreground">{t("banking.paypalExists")}</span>
                                        ) : !ready(provider) ? (
                                            <span className="text-xs text-muted-foreground">{t("banking.setUpFirst")}</span>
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
                            <div className="flex min-w-0 flex-1 flex-col">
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
                                <Button size="sm" variant="outline" onClick={() => reconnect(connection)}>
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
                                <div className="flex min-w-0 flex-1 flex-col">
                                    <span className="font-medium">{t(`banking.provider.${provider}.name`)}</span>
                                    <span className="text-xs text-muted-foreground">
                                        {app?.configured ? t("banking.app.configured", { id: app.publicId, when: app.updatedAt ? format.date(app.updatedAt) : "-" }) : t(`banking.provider.${provider}.needs`)}
                                    </span>
                                </div>
                                {data.data === null ? null : (
                                    <Badge variant={on ? "success" : "neutral"}>{on ? t("banking.available") : t("banking.notSetUp")}</Badge>
                                )}
                                {needsApp(provider) && data.data ? (
                                    <div className="flex shrink-0 gap-1">
                                        <Button size="sm" variant="outline" onClick={() => setOpened({ kind: "app", provider })}>
                                            <Settings2 className="size-4 shrink-0" aria-hidden />
                                            {app?.configured ? t("banking.app.change") : t("banking.app.setUp")}
                                        </Button>
                                        {app?.configured ? (
                                            <Button size="sm" variant="ghost" onClick={() => void removeApp(provider)} aria-label={t("actions.removeNamed", { name: t(`banking.provider.${provider}.name`) })}>
                                                {t("actions.remove")}
                                            </Button>
                                        ) : null}
                                    </div>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            </div>
            {opened?.kind === "simplefin" ? <SimpleFinDialog onClose={() => setOpened(null)} onDone={data.refresh} /> : null}
            {opened?.kind === "enable_banking" ? <EnableBankingDialog connectionId={opened.connectionId} onClose={() => setOpened(null)} /> : null}
            {opened?.kind === "paypal" ? <PayPalDialog onClose={() => setOpened(null)} onDone={data.refresh} /> : null}
            {opened?.kind === "app" && data.data ? (
                <ProviderAppDialog provider={opened.provider} app={appOf(opened.provider) ?? null} redirectUrl={data.data.redirectUrl} onClose={() => setOpened(null)} onDone={data.refresh} />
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

/**
 * Sets up (or replaces) a provider application. The secret is never shown
 * back: changing the application means pasting all of it again.
 */
function ProviderAppDialog(props: { provider: ProviderWithApp; app: BankProviderAppView | null; redirectUrl: string; onClose: () => void; onDone: () => void }) {
    const t = useFinanceT();
    const toast = useToast();
    const [publicId, setPublicId] = useState("");
    const [secret, setSecret] = useState("");
    const [environment, setEnvironment] = useState<"live" | "sandbox">(props.app?.environment ?? "live");
    const enableBanking = props.provider === "enable_banking";
    const parsed = providerAppInput.safeParse(enableBanking ? { provider: "enable_banking", applicationId: publicId, privateKey: secret } : { provider: "paypal", clientId: publicId, secret, environment });
    const bad = (path: string, value: string) => (value.trim() && !parsed.success && parsed.error.issues.some((issue) => issue.path[0] === path) ? t(`banking.app.invalid.${path as "applicationId"}`) : null);
    return (
        <FormDialog
            title={t(props.app?.configured ? "banking.app.changeTitle" : "banking.app.setUpTitle", { provider: t(`banking.provider.${props.provider}.name`) })}
            submitLabel={t("banking.app.save")}
            ready={parsed.success}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                await unwrap(() => act.saveProviderAppAction(parsed.data), t("errors.saveFailed"));
                toast.show({ title: t("banking.app.saved", { provider: t(`banking.provider.${props.provider}.name`) }) });
                props.onDone();
            }}
        >
            <p className="text-sm text-muted-foreground">{t(`banking.app.${props.provider}.hint`)}</p>
            {enableBanking ? (
                <div className="flex min-w-0 flex-col gap-1 text-sm">
                    <span className="font-medium">{t("banking.app.redirectUrl")}</span>
                    <div className="flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5">
                        <code className="min-w-0 flex-1 truncate text-xs" title={props.redirectUrl}>{props.redirectUrl}</code>
                        <CopyButton value={props.redirectUrl} />
                    </div>
                    <span className="text-xs text-muted-foreground">{t("banking.app.redirectHint")}</span>
                </div>
            ) : null}
            <Field label={t(enableBanking ? "banking.app.applicationId" : "banking.app.clientId")} required error={bad(enableBanking ? "applicationId" : "clientId", publicId)}>
                <Input value={publicId} onChange={(event) => setPublicId(event.target.value)} maxLength={200} autoFocus spellCheck={false} autoComplete="off" placeholder={props.app?.publicId || undefined} />
            </Field>
            <Field label={t(enableBanking ? "banking.app.privateKey" : "banking.app.secret")} required error={bad(enableBanking ? "privateKey" : "secret", secret)}>
                {enableBanking ? (
                    <Textarea value={secret} onChange={(event) => setSecret(event.target.value)} rows={6} spellCheck={false} autoComplete="off" className="font-mono text-xs" />
                ) : (
                    <Input type="password" value={secret} onChange={(event) => setSecret(event.target.value)} maxLength={200} spellCheck={false} autoComplete="off" />
                )}
            </Field>
            {enableBanking ? null : (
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
            )}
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
                    options={ENABLE_BANKING_COUNTRIES.map((code) => ({ value: code, label: names.of(code) ?? code })).sort((a, b) => a.label.localeCompare(b.label, locale))}
                />
            </Field>
            <Field label={t("banking.enableBanking.bank")} required>
                {banks.data === null ? (
                    banks.error ? <p className="text-sm text-destructive">{banks.error}</p> : <RowsSkeleton rows={1} />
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

function PayPalDialog(props: { onClose: () => void; onDone: () => void }) {
    const t = useFinanceT();
    const toast = useToast();
    const [label, setLabel] = useState("");
    const parsed = paypalConnectInput.safeParse({ label });
    return (
        <FormDialog
            title={t("banking.paypal.title")}
            submitLabel={t("banking.connect")}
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
            <Field label={t("banking.label")}>
                <Input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder="PayPal" autoFocus />
            </Field>
        </FormDialog>
    );
}
