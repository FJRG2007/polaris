import { messageText } from "../../../../screens/game-words";
import { NextResponse } from "next/server";
import { gameWords } from "../../../../screens/game-words";
import { listGameServerFacts } from "../../../../lib/games-service";
import { openShelf } from "../../../../lib/shelf";
import { host } from "@polaris/app-host";

const { requirePermissionAny } = host.session;
const { reachableInstallIds } = host.appsInstallAccess;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Every game server this person runs or was given access to, and what Polaris
 *  already knows about it: where it runs, where a player connects, whether it is
 *  meant to be up. Read from records rather than from containers, so the page
 *  fills its table in one hop and only the player counts wait on the servers
 *  themselves. */
export async function GET(): Promise<Response> {
    const user = await requirePermissionAny("games.read");
    try {
        const [granted, shelf] = await Promise.all([reachableInstallIds(user, "games.read"), openShelf(user)]);
        return NextResponse.json({ servers: await listGameServerFacts(user.id, granted, undefined, shelf) });
    } catch (caught) {
        return NextResponse.json(
            { error: caught instanceof Error ? await messageText(caught.message) : (await gameWords("games"))("errors.couldNotReadYourGame") },
            { status: 400 }
        );
    }
}
