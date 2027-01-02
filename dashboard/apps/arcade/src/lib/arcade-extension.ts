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
        // A word somebody dares others with, sent by the same card
        const { challengeOf } = await import("./daily/word");
        const challenge = await challengeOf(code);
        if (challenge) {
            const { arcadeCatalogs } = await import("../../messages");
            return {
                game: arcadeCatalogs.translator(locale, "arcade")("daily.challengeTitle" as never),
                ownerId: challenge.fromUserId,
                guests: false,
                permissions: ["arcade.open"],
                path: `/games/five-keys?challenge=${code}`
            };
        }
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
    // in, and a live game as one room, both through `callPartySeat` - which is
    // what `party` says of an offer. The quiz asks the built-in questions.
    async callActivities(locale) {
        const [{ GAMES, gameFrameSrc }, { arcadeCatalogs }] = await Promise.all([
            import("../games/registry"),
            import("../../messages")
        ]);
        const t = arcadeCatalogs.translator(locale, "arcade");
        return GAMES.filter((game) => game.multiplayer).map((game) => ({
            id: game.id,
            name: t(`games.${game.id}.name` as never),
            summary: t(`games.${game.id}.summary` as never),
            src: gameFrameSrc(game),
            party: Boolean(game.party || game.live),
            ...(game.rooms ? { rooms: game.rooms } : {})
        }));
    },
    // The reader's seat in the match or room this call plays this game in,
    // asked by the dashboard once it has checked the reader is in the call.
    async callPartySeat(key, gameId, person) {
        const { findGame } = await import("../games/registry");
        const game = findGame(gameId);
        if (game?.live) {
            const { callLiveSeat } = await import("./live/call-rooms");
            return callLiveSeat(key, game.live, person);
        }
        if (!game?.party) return { refused: "busy" };
        const { callSeat } = await import("./party/call-matches");
        if (game.party !== "quiz") return callSeat(key, game.party, person);
        // A quiz needs questions before it can open: a short one of every category
        const [{ readyQuiz }, { CATEGORIES }, { arcadeCatalogs }] = await Promise.all([
            import("./party/trivia/bank/ready-made"),
            import("./party/trivia/options"),
            import("../../messages")
        ]);
        const title = arcadeCatalogs.translator((person.locale ?? "en-US") as never, "arcade")(
            `games.${game.id}.name` as never
        );
        return callSeat(key, game.party, person, () =>
            readyQuiz(person.locale, { categories: [...CATEGORIES], count: 10, title })
        );
    }
};
