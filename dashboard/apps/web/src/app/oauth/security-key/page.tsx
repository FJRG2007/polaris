/**
 * The security-key step (/oauth/security-key). Shown when this Polaris requires
 * the account to sign in with a passkey or a security key and the current session
 * was opened some other way - a password, an emailed link, a connected account.
 *
 * It stands between a valid session and the dashboard, which makes the requirement
 * retroactive: a session opened before an administrator turned it on meets it at
 * its next request. The way through is a new sign-in with a key; an account with
 * none registers one here first, since Account > Security is behind this step.
 *
 * Resolves the session directly rather than through requireUser, which would send
 * the person back here forever.
 */

import { prisma } from "@polaris/db";
import { redirect } from "next/navigation";
import { resolveSession } from "@/lib/session";
import { returnTarget, withReturn } from "@/lib/safe-redirect";
import { passkeyHostReader } from "@/lib/passkey-directory";
import { SecurityKeyView } from "./security-key-view";
import { Messages } from "@/components/i18n/messages";
import { owesPhishingResistantSignIn } from "@/lib/instance-security";

export const dynamic = "force-dynamic";

export default async function SecurityKeyPage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const back = returnTarget((await searchParams).redirect);
    const session = await resolveSession();
    if (!session) redirect(withReturn("/oauth/login", back));
    // Nothing owed is also how a finished sign-in leaves this page.
    if (!(await owesPhishingResistantSignIn(session.id, session.sessionId))) redirect(back);

    const keys = await prisma.passkey.findMany({
        where: { userId: session.id },
        select: { credentialID: true, transports: true, name: true, disabledAt: true, rpId: true },
        orderBy: { createdAt: "asc" }
    });
    // A turned-off key cannot sign in, so it is not offered; its name still
    // counts against a new one's.
    const usable = keys.filter((key) => !key.disabledAt);
    const hostOf = passkeyHostReader();
    return (
        // Account > Security's words, for the refusals a registration can answer with.
        <Messages namespaces={["accountSecurity"]}>
            <SecurityKeyView
                account={session.email}
                name={session.name}
                keys={usable.map((key) => ({
                    id: key.credentialID,
                    transports: key.transports ? key.transports.split(",") : [],
                    rpId: hostOf(key.rpId)
                }))}
                names={keys.map((key) => key.name ?? "")}
            />
        </Messages>
    );
}
