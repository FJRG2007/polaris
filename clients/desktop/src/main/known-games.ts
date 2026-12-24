/**
 * Games this app recognizes by the program that runs them.
 *
 * Matched against the bare name of each running program, lowercased, the way
 * the dashboard keys a game (`gameKeyOf`): the folder a game is installed in
 * differs from one computer to the next, the program's own name does not.
 *
 * The list itself lives in `@polaris/core/game-identity`, which the dashboard
 * reads too: the server folds every program of a game into one key and one
 * name with it, so this app and the server can never disagree about which game
 * a program is. Anything missing is one press away: the settings page adds any
 * running program as a game of its own.
 */

export { KNOWN_GAMES, type KnownGame } from "@polaris/core/game-identity";
