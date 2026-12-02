import { keyedTurns } from "../turns";

/**
 * One exchange with a server's RCON at a time.
 *
 * The game answers every RCON connection out of one shared buffer: it is emptied
 * before a command runs and read after it, on the connection's own thread, so two
 * commands in flight at once can each come back with the other's answer. Polaris
 * talks to a server from several places at the same moment - the side panel, the
 * players list, an event - and a ground check that read "Test passed" meant for
 * somebody else's command, or a position that was another entity's, turned every
 * place an event looked at into one it could not use. So every command Polaris
 * sends to a server waits for the one before it.
 */
/** Two minutes: far past any one command's own bound (fifteen seconds, thirty for
 *  a batch), so it only ever ends a turn whose work is not coming back. */
export const inRconTurn = keyedTurns(2 * 60_000);
