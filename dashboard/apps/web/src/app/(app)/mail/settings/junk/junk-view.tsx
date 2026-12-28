"use client";

/**
 * The junk filter, and what it has learned.
 *
 * The two numbers are the point of the screen. A filter that learns is one
 * people have to decide whether to trust, and the honest way to earn that is to
 * say plainly how much it has been taught and to make forgetting it one press.
 * A classifier whose state is invisible and whose training cannot be undone is
 * one people switch off the first time it is wrong.
 */

import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { AccountPicker } from "../account-picker";
import { useBusy } from "@/app/(app)/mail/use-busy";
import { refusalOf } from "@/app/(app)/mail/refusal";
import { useConfirm } from "@/components/confirm-dialog";
import type { MailAccountView } from "@/lib/mailbox/accounts";
import {
    Button,
    cn,
    EmptyState,
    settingType,
    Switch,
    useOptimisticToggle,
    useToast
} from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { forgetSpamAction, setSpamFilterAction } from "@/app/(app)/mail/actions";

interface Learning {
    junk: number;
    good: number;
    words: number;
}

export function JunkView({
    accounts,
    learning
}: {
    accounts: MailAccountView[];
    learning: Record<string, Learning>;
}) {
    const toast = useToast();
    const t = useTranslations("mailSettings");
    const [confirm, confirmDialog] = useConfirm();
    const [busy, startBusy] = useBusy();
    const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
    const [on, setOn] = useState<Record<string, boolean>>(
        Object.fromEntries(accounts.map((one) => [one.id, one.spamFilter]))
    );
    const [taught, setTaught] = useState(learning);

    const account = accounts.find((one) => one.id === accountId) ?? accounts[0];
    if (!account) {
        return (
            <EmptyState
                icon={<ShieldCheck className="size-5 shrink-0" aria-hidden />}
                title={t("blocked.noMailboxTitle")}
                description={t("junk.noMailbox")}
            />
        );
    }

    const state = taught[account.id] ?? { junk: 0, good: 0, words: 0 };
    const enabled = on[account.id] ?? account.spamFilter;

    async function forget(): Promise<void> {
        await confirm({
            title: t("junk.forgetTitle"),
            description: t("junk.forgetBody"),
            confirmLabel: t("junk.forgetConfirm"),
            pendingLabel: t("junk.forgetConfirm"),
            danger: true,
            run: forgetNow
        });
    }

    function forgetNow(): Promise<void> {
        return new Promise((done) => startBusy(async () => {
            const answer = await forgetSpamAction(account!.id);
            const said = refusalOf(answer);
            if (said) {
                toast.show({ title: said });
                return done();
            }
            if ("learning" in answer && answer.learning) {
                setTaught((held) => ({ ...held, [account!.id]: answer.learning }));
            }
            toast.show({ title: t("junk.forgotten") });
            done();
        }));
    }

    return (
        <div>
            <AccountPicker accounts={accounts} value={account.id} onChange={setAccountId} />

            <p className={cn(settingType.body, "rounded-md border border-border bg-card px-3 py-2 text-muted-foreground")}>
                {t("junk.explain")}
            </p>

            <section className="mt-4 rounded-md border border-border">
                <div className="flex items-center gap-3 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                        <p className={cn(settingType.body, "font-medium")}>{t("junk.judge")}</p>
                        <p className={settingType.hint}>{t("junk.judgeHint")}</p>
                    </div>
                    <SpamSwitch
                        key={account.id}
                        accountId={account.id}
                        enabled={enabled}
                        onSaved={(id, next) => setOn((held) => ({ ...held, [id]: next }))}
                    />
                </div>
                <p className={cn(settingType.small, "border-t border-border px-3 py-2 text-foreground-subtle")}>
                    {t("junk.offHint")}
                </p>
            </section>

            <section className="mt-4">
                <h2 className="text-[13px] font-medium">{t("junk.learned")}</h2>
                {state.junk + state.good === 0 ? (
                    <p className={cn(settingType.hint, "mt-1")}>
                        {t("junk.nothingYet")}
                    </p>
                ) : (
                    <>
                        <p className={cn(settingType.body, "mt-1")}>
                            {t("junk.counts", { junk: state.junk, good: state.good, words: state.words })}
                        </p>
                        <p className={cn(settingType.hint, "mt-1")}>
                            {t("junk.changeMind")}
                        </p>
                    </>
                )}
                {state.junk + state.good > 0 ? (
                    <Button
                        className="mt-2"
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void forget()}
                    >
                        {t("junk.forgetAll")}
                    </Button>
                ) : null}
            </section>
            {confirmDialog}
        </div>
    );
}

/** The filter switch for one mailbox: it moves at once and goes back with a toast
 *  if the server refuses. Keyed by the mailbox, so switching accounts mid-save never
 *  carries one mailbox's press onto another. */
function SpamSwitch({
    accountId,
    enabled,
    onSaved
}: {
    accountId: string;
    enabled: boolean;
    onSaved: (id: string, enabled: boolean) => void;
}) {
    const t = useTranslations("mailSettings");
    const [on, toggle] = useOptimisticToggle(
        enabled,
        (next) => setSpamFilterAction(accountId, next),
        { onSaved: (next) => onSaved(accountId, next) }
    );
    return <Switch checked={on} onChange={toggle} aria-label={t("junk.judge")} />;
}
