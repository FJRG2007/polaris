/**
 * A game lobby in Games, where an invitation sent from Games leads: the reader
 * stays in the app they were playing in instead of being moved into Chat.
 *
 * The same lobby `/chat/play/[sessionId]` draws, so a card already posted in a
 * conversation keeps working.
 */

import { GameLobby } from "@/app/(app)/chat/game-lobby";
import { Messages } from "@/components/i18n/messages";
import { requirePermission } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function GamesLobbyPage({
    params
}: {
    params: Promise<{ sessionId: string }>;
}) {
    await requirePermission("arcade.open");
    const { sessionId } = await params;
    return (
        <Messages namespaces={["chat", "components"]}>
            <GameLobby sessionId={sessionId} />
        </Messages>
    );
}
