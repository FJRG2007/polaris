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
            return game && { party: Boolean(game.party) };
        },
        async hosts(gameId, code, token, userId) {
            const [{ hostsMatch }, { findGame }] = await Promise.all([
                import("./party/match-store"),
                import("../games/registry")
            ]);
            const kind = findGame(gameId)?.party;
            return Boolean(kind) && hostsMatch(code, token, userId) === kind;
        },
        async end(code, token) {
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
    // the extension.
    async callActivities(locale) {
        const [{ GAMES, gameFrameSrc }, { arcadeCatalogs }] = await Promise.all([
            import("../games/registry"),
            import("../../messages")
        ]);
        const t = arcadeCatalogs.translator(locale, "arcade");
        // A party game is not a framed page, so a call cannot run it
        return GAMES.filter((game) => game.multiplayer && !game.party).map((game) => ({
            id: game.id,
            name: t(`games.${game.id}.name` as never),
            src: gameFrameSrc(game),
            ...(game.rooms ? { rooms: game.rooms } : {})
        }));
    }
};
