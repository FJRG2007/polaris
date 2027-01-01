/**
 * Settings of the engine Polaris looks after without anybody asking.
 *
 * Two things a mail server was set up with did not work: port 587 was published
 * and never listened on, and what was changed after its first start (a relay, the
 * notices of incoming mail) was stored without the engine using it. New servers get
 * both during setup; `repairMailServers` puts the ones already running right, once
 * each, without stopping their mail.
 */

import { reached } from "./steps";
import * as core from "@polaris/core";
import { adminCredentials } from "./access";
import { endpointFor, type MailEndpoint } from "./transport";
import { call, type StalwartCredentials } from "./stalwart";
import { prisma, type MailServer } from "@polaris/db";
import { emailChannelConfig, updateEmailChannel } from "@/lib/mail-service";

/** Raised by one whenever running servers have something new to be put right. */
const REVISION = 1;
/** The port Polaris sends its own mail through: open from the engine's first start. */
export const OWN_SENDING_PORT = 465;

/** Make the engine use what it was just given. */
export async function applySettings(
    endpoint: MailEndpoint,
    credentials: StalwartCredentials
): Promise<void> {
    core.createdId(await call(endpoint, credentials, [core.reloadSettingsCall()]), "reload", "reload");
}

/** Have the engine listen on 587 from its next start, unless it already does. */
export async function ensureSubmissionPort(
    endpoint: MailEndpoint,
    credentials: StalwartCredentials
): Promise<void> {
    const listeners = core.listOfAnswer<{ bind?: unknown }>(
        await call(endpoint, credentials, core.listenerListCalls()),
        "listeners"
    );
    const listens = listeners.some((listener) =>
        core.fromSet(listener.bind).some((bind) => bind.endsWith(`:${core.SUBMISSION_PORT}`))
    );
    if (listens) return;
    core.createdId(
        await call(endpoint, credentials, [core.submissionListenerCreateCall()]),
        "listener",
        "submission"
    );
}

/** Move Polaris's own sending off 587, which this server may not have open yet. */
async function moveOwnSending(server: MailServer): Promise<void> {
    if (!server.channelId) return;
    const [config, channel] = await Promise.all([
        emailChannelConfig(server.channelId),
        prisma.channel.findUnique({ where: { id: server.channelId }, select: { name: true } })
    ]);
    if (!channel || config?.provider !== "smtp") return;
    const { settings } = config;
    // Only the one setup made: somebody who pointed it elsewhere meant to.
    if (settings.host !== server.hostname || settings.port !== core.SUBMISSION_PORT) return;
    await updateEmailChannel(server.channelId, {
        provider: "smtp",
        name: channel.name,
        settings: { ...settings, port: OWN_SENDING_PORT }
    });
}

export async function repairMailServers(): Promise<number> {
    const servers = await prisma.mailServer.findMany({
        where: { status: "ready", settingsRevision: { lt: REVISION } }
    });
    let repaired = 0;
    for (const server of servers) {
        if (!server.applicationId || !reached(server.step, "admin")) continue;
        try {
            const endpoint = await endpointFor(server.applicationId);
            const credentials = adminCredentials(server);
            await ensureSubmissionPort(endpoint, credentials);
            await applySettings(endpoint, credentials);
            await moveOwnSending(server);
            await prisma.mailServer.update({
                where: { id: server.id },
                data: { settingsRevision: REVISION }
            });
            repaired += 1;
        } catch (caught) {
            // Tried again on the next pass; the server goes on as it was.
            console.error("polaris: could not bring a mail server's settings up to date:", caught);
        }
    }
    return repaired;
}
