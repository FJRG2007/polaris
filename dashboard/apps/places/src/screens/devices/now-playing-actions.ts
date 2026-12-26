"use server";

/** What plays on a television, read and controlled by whoever may operate it. */

import { host } from "@polaris/app-host";
import { placesT } from "../../lib/i18n";
import { guard } from "../../lib/action-guard";
import * as nowPlaying from "../../lib/now-playing";
import * as kinds from "../../lib/now-playing-kinds";
import { NearbyRefusal, reportedLocation, type NearbyRefused } from "../../lib/nearby";
import { requireHomeInstall } from "../../lib/access";

const { requireUser } = host.session;

/** `error` keeps what the screen last knew; `playing: null` takes the card away. */
export async function nowPlayingAction(
    input: unknown
): Promise<{ playing?: kinds.NowPlaying | null; error?: string }> {
    const user = await requireUser();
    const install = await requireHomeInstall();
    const parsed = kinds.nowPlayingQuerySchema.safeParse(input);
    if (!parsed.success) return { playing: null };
    const { deviceId, artworkId } = parsed.data;
    const result = await guard(() =>
        nowPlaying.readNowPlaying(user, install.id, deviceId, artworkId)
    );
    return result.error ? { error: result.error } : { playing: result.value ?? null };
}

export async function nowPlayingCommandAction(
    deviceId: unknown,
    command: unknown,
    /** Where the browser says it is, for a grant fenced to the place. */
    where?: unknown
): Promise<{ error?: string; nearby?: NearbyRefused }> {
    const user = await requireUser();
    const install = await requireHomeInstall();
    const id = kinds.nowPlayingQuerySchema.shape.deviceId.safeParse(deviceId);
    const parsed = kinds.nowPlayingCommandSchema.safeParse(command);
    const t = await placesT();
    if (!id.success || !parsed.success) return { error: t("refusals.failed") };
    let near: NearbyRefused | undefined;
    const result = await guard(async () => {
        try {
            return await nowPlaying.commandNowPlaying(
                user,
                install.id,
                id.data,
                parsed.data,
                reportedLocation(where)
            );
        } catch (caught) {
            if (caught instanceof NearbyRefusal) near = caught.verdict;
            throw caught;
        }
    });
    if (result.error) return { error: result.error, ...(near ? { nearby: near } : {}) };
    return result.value ? {} : { error: t("devicePanel.tv.nowPlaying.gone") };
}
