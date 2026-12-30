"use client";

/** A page's Slack app and the Analytics project measuring its visits. */

import { unwrap, useStatusT } from "./i18n";
import { useEffect, useState } from "react";
import { hostUi } from "@polaris/app-host/client";
import { Button, CopyButton, Input, Select } from "@polaris/ui";
import { analyticsSitesAction, saveAnalyticsAction, saveSlackAction } from "../actions/manage";

export function ConnectionsSection({
    page,
    onChanged
}: {
    page: { id: string; slug: string; slack: boolean; analyticsKey: string };
    onChanged: () => void;
}) {
    const t = useStatusT();
    const appUrl = hostUi.appUrl.useAppUrl();
    const [signingSecret, setSigningSecret] = useState("");
    const [botToken, setBotToken] = useState("");
    const [sites, setSites] = useState<readonly { key: string; name: string }[]>([]);
    const [error, setError] = useState<string | null>(null);
    const command = `${appUrl}/api/status-pages/slack/${page.slug}`;

    useEffect(() => {
        unwrap(() => analyticsSitesAction(), t("errors.generic"))
            .then((answer) => setSites(answer.sites))
            .catch(() => setSites([]));
    }, [t]);

    async function act(call: () => Promise<{ ok: boolean }>) {
        setError(null);
        try {
            await unwrap(call, t("errors.generic"));
            setSigningSecret("");
            setBotToken("");
            onChanged();
        } catch (caught) {
            setError((caught as Error).message);
        }
    }

    const ready = signingSecret.trim() && botToken.trim().startsWith("xoxb-");
    return (
        <section className="mt-10 flex flex-col gap-3">
            <div>
                <p className="text-sm font-medium">{t("slack.heading")}</p>
                <p className="text-xs text-muted-foreground">{t("slack.hint")}</p>
            </div>
            <div className="flex min-w-0 items-center gap-2">
                <code className="min-w-0 flex-1 truncate text-xs" title={command}>
                    {command}
                </code>
                <CopyButton value={command} />
            </div>
            {page.slack ? (
                <Button
                    variant="outline"
                    className="self-start"
                    onClick={() =>
                        void act(() =>
                            saveSlackAction({ pageId: page.id, signingSecret: "", botToken: "" })
                        )
                    }
                >
                    {t("slack.disconnect")}
                </Button>
            ) : (
                <form
                    className="flex flex-wrap gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!ready) return;
                        void act(() =>
                            saveSlackAction({ pageId: page.id, signingSecret, botToken })
                        );
                    }}
                >
                    <Input
                        type="password"
                        autoComplete="off"
                        className="min-w-0 flex-1 basis-48"
                        value={signingSecret}
                        maxLength={200}
                        aria-label={t("slack.signingSecret")}
                        placeholder={t("slack.signingSecret")}
                        onChange={(event) => setSigningSecret(event.target.value)}
                    />
                    <Input
                        type="password"
                        autoComplete="off"
                        className="min-w-0 flex-1 basis-48"
                        value={botToken}
                        maxLength={300}
                        aria-label={t("slack.botToken")}
                        placeholder="xoxb-"
                        onChange={(event) => setBotToken(event.target.value)}
                    />
                    <Button type="submit" variant="outline" disabled={!ready}>
                        {t("slack.connect")}
                    </Button>
                </form>
            )}
            {sites.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm">{t("slack.analytics")}</p>
                    <div className="w-56">
                        <Select
                            aria-label={t("slack.analytics")}
                            value={page.analyticsKey || "*"}
                            onValueChange={(key) =>
                                void act(() =>
                                    saveAnalyticsAction({
                                        pageId: page.id,
                                        key: key === "*" ? "" : key
                                    })
                                )
                            }
                            options={[
                                { value: "*", label: t("slack.notMeasured") },
                                ...sites.map((site) => ({ value: site.key, label: site.name }))
                            ]}
                        />
                    </div>
                </div>
            ) : null}
            {error ? <p className="text-xs text-danger">{error}</p> : null}
        </section>
    );
}
