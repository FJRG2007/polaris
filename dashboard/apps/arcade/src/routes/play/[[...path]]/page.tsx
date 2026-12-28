/**
 * `/play` and `/play/<code>`: where a phone joins a party game. Open to people
 * with no account, so it draws nothing about this Polaris and reads nothing;
 * the join route decides who may sit down.
 */

import { notFound } from "next/navigation";
import { TvGameScreen } from "../../../screens/tv-game";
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
    // A Polaris TV's page frames this for a game sent to it; what it may use is
    // in the address's fragment, so there is nothing to read here.
    if (path[0] === "tv") return <TvGameScreen />;
    return <JoinScreen code={path[0]?.slice(0, 16) ?? ""} />;
}
