"use server";

/** What plays on a television, read and controlled by whoever may operate it. */

import { host } from "@polaris/app-host";
import { placesT } from "../../lib/i18n";
import { guard } from "../../lib/action-guard";
import * as nowPlaying from "../../lib/now-playing";
import * as kinds from "../../lib/now-playing-kinds";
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
    command: unknown
): Promise<{ error?: string }> {
    const user = await requireUser();
    const install = await requireHomeInstall();
    const id = kinds.nowPlayingQuerySchema.shape.deviceId.safeParse(deviceId);
    const parsed = kinds.nowPlayingCommandSchema.safeParse(command);
    const t = await placesT();
    if (!id.success || !parsed.success) return { error: t("refusals.failed") };
    const result = await guard(() =>
        nowPlaying.commandNowPlaying(user, install.id, id.data, parsed.data)
    );
    if (result.error) return { error: result.error };
    return result.value ? {} : { error: t("devicePanel.tv.nowPlaying.gone") };
}
