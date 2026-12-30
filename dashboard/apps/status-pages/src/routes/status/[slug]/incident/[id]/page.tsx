/**
 * One incident, at its own address. Public: only what `publicIncidents` lets out.
 */

import { notFound } from "next/navigation";
import { Locked, Shell, visit } from "../../../../../screens/visit";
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
    const at = await visit(slug);
    if (!at) notFound();
    if (!at.open) return <Locked visit={at} />;
    if (typeof id !== "string" || !ID.test(id)) notFound();
    const history = await publicIncidents(at.slug, { only: id });
    if (!history) notFound();
    return (
        <Shell visit={at}>
            <HistoryView
                history={history}
                base={`/status/${at.slug}`}
                t={at.t}
                locale={at.locale}
                timeZone={at.look.timezone || undefined}
            />
        </Shell>
    );
}
