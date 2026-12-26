/**
 * `/play` and `/play/<code>`: where a phone joins a party game. Open to people
 * with no account, so it draws nothing about this Polaris and reads nothing;
 * the join route decides who may sit down.
 */

import { notFound } from "next/navigation";
import { JoinScreen } from "../../../screens/party/join";

export const dynamic = "force-dynamic";

export default async function PlayPage({
    params
}: {
    params: Promise<Record<string, string | string[]>>;
}) {
    const raw = (await params).path;
    const path = Array.isArray(raw) ? raw : raw ? [raw] : [];
    if (path.length > 1) notFound();
    return <JoinScreen code={path[0]?.slice(0, 16) ?? ""} />;
}
