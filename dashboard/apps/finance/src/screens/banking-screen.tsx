"use client";

/**
 * Bank connections. With none, the screen says what a connection needs and
 * offers the one Finance can make today: a SimpleFIN Bridge setup token,
 * pasted here, claimed and sealed on the server. Providers Finance cannot
 * reach yet are listed as such instead of asking for a credential it would
 * not use. Each connection shows when it last synced and, when it failed,
 * what to do, with Sync now and Remove beside it.
 */

import { useCallback, useState } from "react";
import { Link2, RefreshCw } from "lucide-react";
import { hostUi } from "@polaris/app-host/client";
import { connectBankInput } from "../model/schemas";
import type { BankConnectionView } from "../model/views";
import { unwrap, useFinanceRead, useFinanceT } from "./i18n";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { Badge, Button, EmptyState, Input, Textarea, useToast } from "@polaris/ui";
import { BANK_PROVIDERS, PROVIDER_AVAILABLE, claimUrlFromToken } from "../model/banking";
import { connectBankAction, listConnectionsAction, removeBankAction, syncBankAction } from "../actions/books";

export function BankingScreen(_props: { manager: boolean }) {
    const t = useFinanceT();
    const toast = useToast();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [connecting, setConnecting] = useState(false);
    const [syncing, setSyncing] = useState<string | null>(null);
    const read = useCallback(async () => (await unwrap(() => listConnectionsAction(), t("errors.readFailed"))).connections, [t]);
    const connections = useFinanceRead<BankConnectionView[]>("banking", read);

    const sync = async (connection: BankConnectionView) => {
        if (syncing) return;
        setSyncing(connection.id);
        try {
            const answer = await unwrap(() => syncBankAction({ id: connection.id }), t("errors.saveFailed"));
            toast.show({ title: t("import.done", { added: answer.added }) });
        } catch (caught) {
            toast.show({ title: t("banking.syncFailedTitle"), body: (caught as Error).message });
        } finally {
            setSyncing(null);
            connections.refresh();
        }
    };

    const remove = async (connection: BankConnectionView) => {
        const ok = await confirm({ title: t("banking.removeTitle"), description: t("banking.removeBody"), confirmLabel: t("actions.remove"), danger: true });
        if (!ok || !connections.data) return;
        const before = connections.data;
        connections.replace(before.filter((one) => one.id !== connection.id));
        try {
            await unwrap(() => removeBankAction({ id: connection.id }), t("errors.saveFailed"));
        } catch (caught) {
            connections.replace(before);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    return (
        <section className="flex flex-col gap-4">
            {confirmNode}
            <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-sm text-muted-foreground">{t("banking.intro")}</p>
                <Button onClick={() => setConnecting(true)}>
                    <Link2 className="size-4 shrink-0" aria-hidden />
                    {t("banking.connect")}
                </Button>
            </div>
            {connections.data === null ? (
                connections.error ? <ReadFailed message={connections.error} retry={connections.refresh} /> : <RowsSkeleton rows={2} />
            ) : connections.data.length === 0 ? (
                <EmptyState icon={<Link2 className="size-6" />} title={t("banking.emptyTitle")} description={t("banking.emptyBody")} />
            ) : (
                <ul className="flex flex-col divide-y rounded-lg border">
                    {connections.data.map((connection) => (
                        <li key={connection.id} className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
                            <div className="flex min-w-0 flex-1 flex-col">
                                <span className="flex min-w-0 items-center gap-2">
                                    <span className="truncate text-sm font-medium" title={connection.label}>{connection.label}</span>
                                    <Badge variant={connection.status === "active" ? "success" : "warning"}>{t(`banking.status.${connection.status}`)}</Badge>
                                </span>
                                <span className="truncate text-xs text-muted-foreground">
                                    {connection.lastError ||
                                        (connection.lastSyncAt ? t("banking.lastSync", { when: format.dateTime(connection.lastSyncAt), accounts: connection.accounts }) : t("banking.neverSynced"))}
                                </span>
                            </div>
                            {connection.status === "reconnect" ? (
                                <Button size="sm" variant="outline" onClick={() => setConnecting(true)}>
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
                    {BANK_PROVIDERS.map((provider) => (
                        <li key={provider} className="flex min-w-0 items-center gap-3 px-3 py-2.5">
                            <div className="flex min-w-0 flex-1 flex-col">
                                <span className="font-medium">{t(`banking.provider.${provider}.name`)}</span>
                                <span className="text-xs text-muted-foreground">{t(`banking.provider.${provider}.needs`)}</span>
                            </div>
                            <Badge variant={PROVIDER_AVAILABLE[provider] ? "success" : "neutral"}>{PROVIDER_AVAILABLE[provider] ? t("banking.available") : t("banking.notYet")}</Badge>
                        </li>
                    ))}
                </ul>
            </div>
            {connecting ? <ConnectDialog onClose={() => setConnecting(false)} onDone={() => connections.refresh()} /> : null}
        </section>
    );
}

function ConnectDialog(props: { onClose: () => void; onDone: () => void }) {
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
                const answer = await unwrap(() => connectBankAction(parsed.data), t("errors.saveFailed"));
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
