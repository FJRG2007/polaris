/**
 * Sessions page (/account/sessions): every device currently signed in, the
 * sign-ins waiting on a decision when approval is required, and the browsers
 * allowed to skip the second-factor challenge. This is where a user notices -
 * and ends - access they did not expect.
 *
 * The remembered browsers belong here rather than on the security page beside
 * the setting that grants them: a pass is access, it outlives the session that
 * created it, and somebody hunting for a device they no longer have looks where
 * the devices are.
 */

import { cn, settingType } from "@polaris/ui";
import { countTrustedDevices, getUserSecurity } from "@polaris/auth";
import { requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { SessionsView } from "./sessions-view";
import { EndedSessionsCard } from "./ended-sessions-card";
import { RECENT_SESSION_DAYS } from "@/lib/session-history";
import { SessionDetailProvider } from "@/components/session-detail";
import { listSignInRequests } from "@/lib/device-approval";
import { SignInRequestsCard } from "./sign-in-requests-card";
import { DeviceAccountsCard } from "@/components/device-accounts";
import { listVaultClients } from "@/lib/vault/devices";
import { listDeviceSessions } from "@/lib/device-sessions/sessions";
import { blockedDevicesPage } from "@/lib/account-lists/blocked-devices";
import {
    BLOCKED_DEVICE_FILTER_ALL,
    blockedDeviceListSchema,
    SESSION_DEVICE_FILTER_ALL,
    sessionDeviceListSchema,
    TRUSTED_DEVICE_FILTER_ALL,
    trustedDeviceListSchema
} from "@/lib/account-lists/filters";
import { listExtensionSessions } from "@/lib/extension/sessions";
import { describeHeldTrustedDevice, listUserSessions } from "@/lib/session-directory";
import { trustedDevicesPage } from "@/lib/account-lists/trusted-devices";
import { sessionDeviceCountries, sessionDevicesPage } from "@/lib/account-lists/session-devices";
import { prisma } from "@polaris/db";
import { SealedDevicesCard } from "./sealed-devices-card";
import { CompromisedDeviceCard, type CompromiseCandidate } from "./compromised-device-card";
import { deviceMembers, groupByDevice } from "@/lib/device-sessions/device-groups";
import { identifySealedDevices } from "@/lib/chat/e2ee/sealed-device-names";

export const dynamic = "force-dynamic";

export default async function SessionsPage() {
    const user = await requireUser();
    const t = await getTranslations("accountSecurity");
    // The apps as well as the browsers. A client is a different credential from a
    // session and was listed only under the vault, so somebody who connected the
    // extension and came here to check found no trace of it.
    const [
        devices,
        listedSessions,
        trusted,
        extensions,
        clients,
        terminals,
        security,
        blockedDevices,
        sealedDevices,
        trustedTotal
    ] = await Promise.all([
        // The signed-in devices' first page, which also records the account's
        // devices - placing sessions from before devices were recorded. A
        // failure leaves the list to ask again after the first paint.
        sessionDevicesPage(
            user,
            sessionDeviceListSchema.parse({ query: "", filter: SESSION_DEVICE_FILTER_ALL }),
            null
        ).catch((error: unknown) => {
            console.error("polaris: sessions by device not read:", error);
            return undefined;
        }),
        listUserSessions(user.id, user.sessionId),
        // The remembered devices' first page, once this browser's own pass has
        // been offered the description its request carries.
        describeHeldTrustedDevice(user.id).then(() =>
            trustedDevicesPage(
                user.id,
                trustedDeviceListSchema.parse({ query: "", filter: TRUSTED_DEVICE_FILTER_ALL }),
                null
            )
        ),
        // The browser extensions, which are connections rather than vault
        // clients: they are listed and ended here like any other device.
        listExtensionSessions(user.id),
        listVaultClients(user.id).catch(() => []),
        // The command-line sign-ins, each an API key listed here as a session.
        listDeviceSessions(user.id),
        // So approving a sign-in checks the PIN on its last digit.
        getUserSecurity(user.id),
        // The devices this account refused, each with its Unblock: the first
        // page, the card reads the rest as it is scrolled.
        blockedDevicesPage(
            user.id,
            blockedDeviceListSchema.parse({ query: "", filter: BLOCKED_DEVICE_FILTER_ALL }),
            null
        ),
        // The devices in its encrypted chats, each with its Remove. Bounded: an
        // account with more than this has a problem the first page already shows.
        prisma.mlsDevice
            .findMany({
                where: { userId: user.id },
                select: {
                    device: true,
                    createdAt: true,
                    lastSeenAt: true,
                    // What names the row: the session it came with, or what it said it was.
                    sessionId: true,
                    userAgent: true,
                    userAgentBrands: true,
                    userAgentPlatform: true
                },
                orderBy: { lastSeenAt: "desc" },
                take: 100
            })
            .catch(() => []),
        countTrustedDevices(user.id)
    ]);
    const pinLength = security.pinLength;

    // The first page placed sessions on devices after they were read above.
    const placedOn = new Map(
        (devices?.items ?? []).flatMap((device) =>
            device.sessions.map((session) => [session.id, device.id] as const)
        )
    );
    const sessions = listedSessions.map((session) => {
        const deviceId = placedOn.get(session.id);
        return deviceId ? { ...session, deviceId } : session;
    });

    // Read after the first page, which is what records the devices it reads.
    const countries = devices ? await sessionDeviceCountries(user.id).catch(() => []) : [];

    // One browser, one row. A vault client let in under a connection is that
    // connection's own row above - same browser, same address, same press to end
    // it - so listing it again would have somebody counting two devices where
    // they have one, and reaching for the wrong one to cut off.
    const apps = clients.filter((client) => client.connection === null);

    // What "Lost or compromised device" can name: every device group but the one
    // in hand, then every other browser session no group holds.
    const groups = groupByDevice(
        deviceMembers({ sessions, deviceSessions: terminals, extensions })
    );
    const grouped = new Set(groups.flatMap((group) => group.memberIds));
    const candidates: CompromiseCandidate[] = [
        ...groups
            .filter((group) => !group.here)
            .map((group) => ({
                id: `group:${group.key}`,
                target: { key: group.key },
                label: group.name ?? t("sessions.compromised.unnamed"),
                os: group.os,
                lastSeenAt: group.lastSeenAt
            })),
        ...sessions
            .filter(
                (session) =>
                    !session.current && session.approval !== "pending" && !grouped.has(session.id)
            )
            .map((session) => ({
                id: `session:${session.id}`,
                target: { sessionId: session.id },
                label:
                    [session.browser, session.os].filter(Boolean).join(" - ") ||
                    t("sessions.compromised.unnamed"),
                os: null,
                lastSeenAt: session.lastSeenAt
            }))
    ];

    // Each encrypted-chat device named by the sign-in it came with, as the list above names it.
    const sealedNames = identifySealedDevices(sealedDevices, sessions);

    // Wider than the rest of the account pages: this one is a table, and the
    // address and domain columns are the point of it. Held to the same width as
    // the security page so the two read as one place.
    return (
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {t("sessions.page.title")}
                </h1>
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t("sessions.page.intro")}
                </p>
            </div>
            {/* First, because it answers the question somebody with two accounts
                comes here with: which of them is this browser signed in to. */}
            <DeviceAccountsCard />
            <SignInRequestsCard
                initial={user.viewingAs ? [] : await listSignInRequests(user.id)}
                pinLength={pinLength}
                hasPin={security.hasPin}
            />
            <SessionDetailProvider>
                <SessionsView
                    sessions={sessions}
                    trusted={trusted}
                    trustedTotal={trustedTotal}
                    extensions={extensions}
                    clients={apps}
                    deviceSessions={terminals}
                    pinLength={pinLength}
                    blockedDevices={blockedDevices}
                    devices={devices}
                    countries={countries}
                />
                <EndedSessionsCard days={RECENT_SESSION_DAYS} />
            </SessionDetailProvider>
            <CompromisedDeviceCard userId={user.id} candidates={candidates} />
            {sealedDevices.length > 0 ? (
                <SealedDevicesCard
                    userId={user.id}
                    devices={sealedDevices.map((row) => ({
                        device: row.device,
                        createdAt: row.createdAt.toISOString(),
                        lastSeenAt: row.lastSeenAt.toISOString(),
                        identity: sealedNames.get(row.device) ?? null
                    }))}
                />
            ) : null}
        </div>
    );
}
