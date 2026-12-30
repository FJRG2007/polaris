/**
 * Games as the dashboard sees it: nothing runs in the background. Its screens
 * live under `/games`, and a game's page is a bundle asset loaded only when
 * somebody opens it, so an instance where nobody plays pays nothing for it.
 */

import type { AppHostTypes } from "@polaris/app-host";

type AppExtension = AppHostTypes["AppExtension"];

export const arcadeExtension: AppExtension = {
    id: "arcade",
    // The number behind its progress badge, counted when somebody's badges are.
    badgeValues: async (userId) => (await import("./badge-values")).arcadeBadgeValues(userId),
    // A game put on a Polaris TV: what it is, and the match the TV hosts.
    tvGames: {
        async find(gameId) {
            const { findGame } = await import("../games/registry");
            const game = findGame(gameId);
            // A live game is shown on a TV as a party game is: with a room of its own
            return game && { party: Boolean(game.party || game.live) };
        },
        async hosts(gameId, code, token, userId) {
            const [{ hostsMatch }, { findGame }] = await Promise.all([
                import("./party/match-store"),
                import("../games/registry")
            ]);
            const game = findGame(gameId);
            if (game?.live) {
                const { hostsRoom } = await import("./live/rooms");
                return hostsRoom(code, token, userId) === game.live;
            }
            return Boolean(game?.party) && hostsMatch(code, token, userId) === game!.party;
        },
        async end(code, token) {
            // Rooms and matches keep their own codes and tokens: only the holder answers
            const rooms = await import("./live/rooms");
            if (!rooms.leaveRoom(code, token))
                (await import("./party/match-store")).closeMatch(code, token);
        }
    },
    // Read by the invite card in a chat, so it says when the match has ended.
    async partyMatch(code, locale) {
        const [{ liveMatch }, { PARTY_GAMES }, { arcadeCatalogs }] = await Promise.all([
            import("./party/match-store"),
            import("../games/party/definitions"),
            import("../../messages")
        ]);
        const room = (await import("./live/rooms")).liveRoom(code);
        if (room) {
            const { LIVE_GAMES } = await import("../games/live/definitions");
            const found = LIVE_GAMES.find((each) => each.live === room.kind)!;
            return {
                game: arcadeCatalogs.translator(locale, "arcade")(`games.${found.id}.name` as never),
                ownerId: room.ownerId,
                guests: false,
                permissions: ["arcade.open", "arcade.calls"],
                path: `/games/${found.id}?room=${code}`
            };
        }
        const match = liveMatch(code);
        const game = match && PARTY_GAMES.find((each) => each.party === match.kind);
        if (!match || !game) return null;
        const t = arcadeCatalogs.translator(locale, "arcade");
        return {
            game: t(`games.${game.id}.name` as never),
            ownerId: match.ownerId,
            guests: match.guests,
            permissions: ["arcade.open", "arcade.calls"],
            path: `/play/${code}`
        };
    },
    // The games a call can play together, named for the reader. Loaded when a
    // call asks, so nothing of the registry or the messages rides along with
    // the extension. A party game is played as one match the whole call sits
    // in (`callPartySeat`); the quiz waits for a quiz to be picked, so it is not
    // offered here yet. The trivia wheel brings its own questions and is.
    async callActivities(locale) {
        const [{ GAMES, gameFrameSrc }, { arcadeCatalogs }] = await Promise.all([
            import("../games/registry"),
            import("../../messages")
        ]);
        const t = arcadeCatalogs.translator(locale, "arcade");
        return GAMES.filter((game) => game.multiplayer && !game.live && game.party !== "quiz").map((game) => ({
            id: game.id,
            name: t(`games.${game.id}.name` as never),
            summary: t(`games.${game.id}.summary` as never),
            src: gameFrameSrc(game),
            party: Boolean(game.party),
            ...(game.rooms ? { rooms: game.rooms } : {})
        }));
    },
    // The reader's seat in the match this call plays this party game in,
    // asked by the dashboard once it has checked the reader is in the call.
    async callPartySeat(key, gameId, person) {
        const [{ callSeat }, { findGame }] = await Promise.all([
            import("./party/call-matches"),
            import("../games/registry")
        ]);
        const kind = findGame(gameId)?.party;
        if (!kind || kind === "quiz") return { refused: "busy" };
        return callSeat(key, kind, person);
    }
};
