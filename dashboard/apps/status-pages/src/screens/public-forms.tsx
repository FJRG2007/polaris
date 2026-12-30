/**
 * What a visitor can do on a public page: type its password, subscribe, and
 * answer a link from a mail. Plain forms that post to the app's public address,
 * so they work before any script runs.
 */

import { Button, Input } from "@polaris/ui";
import type { StatusKey } from "../../messages";
import type { StatusTranslator } from "../lib/i18n";

const NOTICES: Readonly<Record<string, StatusKey>> = {
    check: "public.noticeCheck",
    email: "public.noticeEmail",
    limited: "public.noticeLimited",
    confirmed: "public.noticeConfirmed",
    unsubscribed: "public.noticeUnsubscribed",
    gone: "public.noticeGone",
    wrong: "public.noticeWrong"
};

const action = (name: string) => `/api/status-page/${name}`;

/** What the last form came to, when the address says so. */
export function Notice({ notice, t }: { notice: string | undefined; t: StatusTranslator }) {
    const key = notice && Object.hasOwn(NOTICES, notice) ? NOTICES[notice] : undefined;
    return key ? (
        <p role="status" className="rounded-lg border border-border bg-card px-4 py-3 text-sm">
            {t(key)}
        </p>
    ) : null;
}

/** The button behind a link from a mail: nothing changes until it is pressed. */
export function TokenPrompt({
    kind,
    token,
    t
}: {
    kind: "confirm" | "unsubscribe";
    token: string;
    t: StatusTranslator;
}) {
    return (
        <form
            method="post"
            action={action(kind)}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3"
        >
            <input type="hidden" name="token" value={token} />
            <p className="min-w-0 text-sm">
                {t(kind === "confirm" ? "public.confirmAsk" : "public.unsubscribeAsk")}
            </p>
            <Button type="submit" size="sm">
                {t(kind === "confirm" ? "public.confirm" : "public.unsubscribe")}
            </Button>
        </form>
    );
}

export function SubscribeForm({ slug, t }: { slug: string; t: StatusTranslator }) {
    return (
        <form method="post" action={action("subscribe")} className="space-y-2">
            <input type="hidden" name="slug" value={slug} />
            <label htmlFor="status-email" className="block text-sm font-semibold">
                {t("public.subscribeTitle")}
            </label>
            <div className="flex flex-wrap gap-2">
                <Input
                    id="status-email"
                    name="email"
                    type="email"
                    required
                    maxLength={254}
                    autoComplete="email"
                    placeholder={t("public.email")}
                    className="min-w-0 flex-1"
                />
                <Button type="submit">{t("public.subscribe")}</Button>
            </div>
        </form>
    );
}

export function PasswordForm({
    slug,
    notice,
    t
}: {
    slug: string;
    notice: string | undefined;
    t: StatusTranslator;
}) {
    return (
        <div className="mx-auto w-full max-w-sm space-y-4 px-4 py-16">
            <h1 className="text-lg font-semibold">{t("public.lockedTitle")}</h1>
            <Notice notice={notice} t={t} />
            <form method="post" action={action("unlock")} className="space-y-3">
                <input type="hidden" name="slug" value={slug} />
                <label htmlFor="status-password" className="block text-xs font-medium">
                    {t("public.password")}
                </label>
                <Input
                    id="status-password"
                    name="password"
                    type="password"
                    required
                    maxLength={200}
                    autoComplete="current-password"
                />
                <Button type="submit" className="w-full">
                    {t("public.unlock")}
                </Button>
            </form>
        </div>
    );
}
