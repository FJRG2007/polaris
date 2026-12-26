/**
 * The page an invite link opens: who is asking to help, the desktop app for this
 * computer, and a button that opens it with the code filled in. Public: the
 * person being helped need not have an account.
 *
 * The code is after `#`, so it never reaches this server; everything that needs
 * it is drawn in the browser.
 */

import { headers } from "next/headers";
import { loadEnv } from "@polaris/config";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";
import { InviteCard, type InviteDownload } from "./invite-card";
import { supportInviteRoute } from "@/lib/apps/app-integrations";
import { desktopDownload, pickFileAcross } from "@/lib/app-releases";
import { INVITE_INSTALLERS, inviteOs } from "@/lib/remote-support/invite-page";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
    const t = await getTranslations("publicPages");
    return { title: t("help.title"), robots: { index: false, follow: false } };
}

export default async function InvitePage() {
    const os = inviteOs((await headers()).get("user-agent") ?? "");
    // Unawaited: the page is drawn at once and the buttons fill in when GitHub answers.
    const downloads: Promise<InviteDownload[]> = desktopDownload(loadEnv().POLARIS_REPO)
        .then((found) =>
            os === "other" || !found
                ? []
                : INVITE_INSTALLERS[os].flatMap(({ key, has }) => {
                      const hit = pickFileAcross(found, has);
                      return hit ? [{ key, url: hit.file.url }] : [];
                  })
        )
        .catch(() => []);
    return (
        <Messages namespaces={["publicPages"]}>
            <InviteCard
                downloads={downloads}
                os={os}
                releases={`https://github.com/${loadEnv().POLARIS_REPO}/releases`}
                route={supportInviteRoute()}
            />
        </Messages>
    );
}
