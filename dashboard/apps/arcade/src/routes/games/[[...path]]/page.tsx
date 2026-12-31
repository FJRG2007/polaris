/**
 * Games: `/games` is the library and `/games/<id>` one game, full screen.
 * Whoever lacks `arcade.open` is refused here, the same way the server refuses
 * every other app page somebody was not given.
 */

import { host } from "@polaris/app-host";
import { notFound } from "next/navigation";
import { findGame } from "../../../games/registry";
import { GamesScreen } from "../../../screens/library";
import { GamePlayer } from "../../../screens/game-player";
import { PartyHub } from "../../../screens/party/hub";
import { codeSchema } from "../../../lib/party/schema";
import { ControllersScreen } from "../../../screens/controllers-screen";
import { PhonePadScreen } from "../../../screens/phone-pad-screen";
import { JoinScreen } from "../../../screens/party/join";
import { LiveScreen } from "../../../screens/live/screen";
import { roomCodeSchema } from "../../../lib/live/schema";
import { GuestSettings } from "../../../screens/guest-settings";

export const dynamic = "force-dynamic";

export default async function GamesPage({
    params,
    searchParams
}: {
    params: Promise<Record<string, string | string[]>>;
    searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
    await host.session.requirePermission("arcade.open");
    const raw = (await params).path;
    const path = Array.isArray(raw) ? raw : raw ? [raw] : [];
    if (path.length > 1) notFound();
    const [id] = path;
    // A phone used as a controller for a game open elsewhere (phone-pad-screen.tsx)
    if (id === "pad") return <PhonePadScreen />;
    if (id === "controllers") return <ControllersScreen />;
    // Drawn inside Management > Polaris apps > Games > Settings, for whoever changes instance settings
    if (id === "admin") {
        const user = await host.session.requireUser();
        if (!user.isAdmin && !(await host.session.sessionCan(user, "settings.manage"))) notFound();
        return <GuestSettings />;
    }
    // A seat taken on `/play` by somebody signed in, continued inside the dashboard
    if (id === "match") {
        const code = codeSchema.safeParse((await searchParams)?.match);
        return <JoinScreen code={code.success ? code.data : ""} />;
    }
    const game = id === undefined ? null : findGame(id);
    if (id !== undefined && !game) notFound();
    // Rooms are offered only to whoever may play with others, the same check
    // every room action asks again.
    const user = await host.session.requireUser();
    const together = await host.session.sessionCan(user, "arcade.calls");
    if (game?.party) {
        // `?match=<code>`: the match this tab opened, kept across a reload
        const match = codeSchema.safeParse((await searchParams)?.match);
        const code = match.success ? match.data : null;
        return <PartyHub kind={game.party} together={together} match={code} />;
    }
    if (game?.live) {
        // `?room=<code>`: an invite, or the room this tab was in before a reload
        const room = roomCodeSchema.safeParse((await searchParams)?.room);
        return (
            <LiveScreen
                key={game.id}
                gameId={game.id}
                together={together}
                room={room.success ? room.data : null}
            />
        );
    }
    // `?screen=tv`: a television's page, the game alone with the pairing QR first
    const tv = (await searchParams)?.screen === "tv";
    if (id !== undefined) return <GamePlayer gameId={id} together={together} tv={tv} />;
    return <GamesScreen together={together} />;
}
