/**
 * One incident, at its own address. Public: only what `publicIncidents` lets out.
 */

import { host } from "@polaris/app-host";
import { notFound } from "next/navigation";
import { statusT } from "../../../../../lib/i18n";
import { SLUG_PATTERN } from "../../../../../model/schemas";
import { publicIncidents } from "../../../../../lib/public";
import { HistoryView } from "../../../../../screens/history-view";

export const dynamic = "force-dynamic";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function StatusIncidentPage({
    params
}: {
    params: Promise<Record<string, string | string[]>>;
}) {
    const { slug, id } = await params;
    if (typeof slug !== "string" || !SLUG_PATTERN.test(slug)) notFound();
    if (typeof id !== "string" || !ID.test(id)) notFound();
    const history = await publicIncidents(slug, { only: id });
    if (!history) notFound();
    const [t, locale] = await Promise.all([statusT(), host.i18nRequest.getLocale()]);
    return <HistoryView history={history} base={`/status/${slug}`} t={t} locale={locale} />;
}
