import { z } from "zod";

/** The most messages one re-read takes: the most a screen holds at once. */
export const MAX_REREAD = 200;

/** One re-read of messages already on screen, as the screen asks for it. Shared
 *  by the action and the route in front of it, so the two read it alike. */
export const rereadSchema = z.object({
    channelId: z.string().min(1).max(64),
    messageIds: z.array(z.string().min(1).max(64)).max(MAX_REREAD),
    proof: z.string().max(200).nullish()
});
