"use client";

/**
 * Finance's settings for this whole Polaris, drawn in Management > Polaris
 * apps > Finance > Settings: the Enable Banking application every shelf
 * connects its banks through. Set up once by an administrator; its private key
 * is checked with Enable Banking, sealed on the server and never shown again.
 * Until it is set up, people see that their administrator has not enabled it.
 */

import * as act from "../actions/books";
import { Settings2 } from "lucide-react";
import { useCallback, useState } from "react";
import { hostUi } from "@polaris/app-host/client";
import { providerAppInput } from "../model/schemas";
import type { ProviderWithApp } from "../model/banking";
import type { BankProviderAppView } from "../model/views";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { ShelfContext, unwrap, useFinanceRead, useFinanceT } from "./i18n";
import { Badge, Button, CopyButton, Textarea, Input, useToast } from "@polaris/ui";

type Data = { apps: BankProviderAppView[]; redirectUrl: string };

/** The instance's reads are nobody's shelf: kept under a key of their own. */
const INSTANCE = "instance";

export function BankAppsAdmin() {
    return (
        <ShelfContext.Provider value={INSTANCE}>
            <BankApps />
        </ShelfContext.Provider>
    );
}

function BankApps() {
    const t = useFinanceT();
    const toast = useToast();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [opened, setOpened] = useState<ProviderWithApp | null>(null);
    const read = useCallback(async () => {
        const answer = await unwrap(() => act.readProviderAppsAction(), t("errors.readFailed"));
        return { apps: answer.apps, redirectUrl: answer.redirectUrl };
    }, [t]);
    const data = useFinanceRead<Data>("bank-apps", read);

    const remove = async (provider: ProviderWithApp) => {
        const name = t(`banking.provider.${provider}.name`);
        const ok = await confirm({ title: t("banking.app.removeTitle", { provider: name }), description: t("banking.app.removeBody"), confirmLabel: t("actions.remove"), danger: true });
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

    return (
        <section className="flex min-w-0 flex-col gap-3">
            {confirmNode}
            <div className="flex min-w-0 flex-col gap-1">
                <h2 className="text-sm font-semibold">{t("banking.admin.title")}</h2>
                <p className="text-sm text-muted-foreground">{t("banking.admin.intro")}</p>
            </div>
            {data.data === null ? (
                data.error ? <ReadFailed message={data.error} retry={data.refresh} /> : <RowsSkeleton rows={1} />
            ) : (
                <ul className="flex flex-col divide-y rounded-lg border text-sm">
                    {data.data.apps.map((app) => {
                        const name = t(`banking.provider.${app.provider}.name`);
                        return (
                            <li key={app.provider} className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
                                <div className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate font-medium" title={name}>{name}</span>
                                    <span className="truncate text-xs text-muted-foreground" title={app.publicId || undefined}>
                                        {app.configured ? t("banking.app.configured", { id: app.publicId, when: app.updatedAt ? format.date(app.updatedAt) : "-" }) : t(`banking.provider.${app.provider}.needs`)}
                                    </span>
                                </div>
                                <Badge variant={app.configured ? "success" : "neutral"}>{app.configured ? t("banking.available") : t("banking.notSetUp")}</Badge>
                                <div className="flex shrink-0 gap-1">
                                    <Button size="sm" variant="outline" onClick={() => setOpened(app.provider)}>
                                        <Settings2 className="size-4 shrink-0" aria-hidden />
                                        {app.configured ? t("banking.app.change") : t("banking.app.setUp")}
                                    </Button>
                                    {app.configured ? (
                                        <Button size="sm" variant="ghost" onClick={() => void remove(app.provider)} aria-label={t("actions.removeNamed", { name })}>
                                            {t("actions.remove")}
                                        </Button>
                                    ) : null}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}
            {opened && data.data ? (
                <ProviderAppDialog provider={opened} app={data.data.apps.find((one) => one.provider === opened) ?? null} redirectUrl={data.data.redirectUrl} onClose={() => setOpened(null)} onDone={data.refresh} />
            ) : null}
        </section>
    );
}

/**
 * Sets up (or replaces) the instance's application. The secret is never shown
 * back: changing the application means pasting all of it again.
 */
function ProviderAppDialog(props: { provider: ProviderWithApp; app: BankProviderAppView | null; redirectUrl: string; onClose: () => void; onDone: () => void }) {
    const t = useFinanceT();
    const toast = useToast();
    const [publicId, setPublicId] = useState("");
    const [secret, setSecret] = useState("");
    const parsed = providerAppInput.safeParse({ provider: props.provider, applicationId: publicId, privateKey: secret });
    const bad = (path: "applicationId" | "privateKey", value: string) => (value.trim() && !parsed.success && parsed.error.issues.some((issue) => issue.path[0] === path) ? t(`banking.app.invalid.${path}`) : null);
    const name = t(`banking.provider.${props.provider}.name`);
    return (
        <FormDialog
            title={t(props.app?.configured ? "banking.app.changeTitle" : "banking.app.setUpTitle", { provider: name })}
            submitLabel={t("banking.app.save")}
            ready={parsed.success}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                await unwrap(() => act.saveProviderAppAction(parsed.data), t("errors.saveFailed"));
                toast.show({ title: t("banking.app.saved", { provider: name }) });
                props.onDone();
            }}
        >
            <p className="text-sm text-muted-foreground">{t("banking.app.enable_banking.hint")}</p>
            <div className="flex min-w-0 flex-col gap-1 text-sm">
                <span className="font-medium">{t("banking.app.redirectUrl")}</span>
                <div className="flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5">
                    <code className="min-w-0 flex-1 truncate text-xs" title={props.redirectUrl}>{props.redirectUrl}</code>
                    <CopyButton value={props.redirectUrl} />
                </div>
                <span className="text-xs text-muted-foreground">{t("banking.app.redirectHint")}</span>
            </div>
            <Field label={t("banking.app.applicationId")} required error={bad("applicationId", publicId)}>
                <Input value={publicId} onChange={(event) => setPublicId(event.target.value)} maxLength={200} autoFocus spellCheck={false} autoComplete="off" placeholder={props.app?.publicId || undefined} />
            </Field>
            <Field label={t("banking.app.privateKey")} required error={bad("privateKey", secret)}>
                <Textarea value={secret} onChange={(event) => setSecret(event.target.value)} rows={6} spellCheck={false} autoComplete="off" className="font-mono text-xs" />
            </Field>
        </FormDialog>
    );
}
