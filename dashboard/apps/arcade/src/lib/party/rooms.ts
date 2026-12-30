/** A match's conversation, held by the dashboard's chat. */

import { host } from "@polaris/app-host";
import type { MatchRooms } from "./match-store";

export const matchRooms: MatchRooms = {
    open: (code, userIds) => host.chatMatchRooms.openMatchRoom(`Arcade ${code}`, userIds),
    add: (channelId, userId) => host.chatMatchRooms.addToMatchRoom(channelId, userId),
    remove: (channelId, userId) => host.chatMatchRooms.removeFromMatchRoom(channelId, userId),
    close: (channelId) => host.chatMatchRooms.closeMatchRoom(channelId)
};
