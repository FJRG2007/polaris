/** Incidents on their own: the whole history a page at a time, or one of them. */

import { Incident } from "./status-view";
import type { PublicHistory } from "../lib/public";
import type { StatusTranslator } from "../lib/i18n";

export function HistoryView({
    history,
    base,
    t,
    locale,
    timeZone
}: {
    timeZone?: string;
    history: PublicHistory;
    base: string;
    t: StatusTranslator;
    locale: string;
}) {
    return (
            <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-8 sm:px-6">
                <a href={base} className="text-sm underline">
                    {t("subscribe.back")}
                </a>
                <h1 className="break-words text-2xl font-semibold tracking-tight">
                    {history.title}
                </h1>
                {history.incidents.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("incident.none")}</p>
                ) : (
                    history.incidents.map((incident) => (
                        <Incident
                            key={incident.id}
                            incident={incident}
                            t={t}
                            locale={locale}
                            base={base}
                            timeZone={timeZone}
                        />
                    ))
                )}
                {history.older ? (
                    <a
                        href={`${base}/history?before=${history.older}`}
                        className="inline-block text-sm underline"
                    >
                        {t("public.older")}
                    </a>
                ) : null}
            </div>
    );
}
