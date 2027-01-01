/** Signing in Polaris for VS Code (/account/vscode): the device approval in the
 *  editor's words, finding only an editor's requests. */

import { cn, settingType } from "@polaris/ui";
import { requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { CliApproveView } from "../cli/cli-approve-view";

export const dynamic = "force-dynamic";

export default async function VsCodeSignInPage() {
    const user = await requireUser();
    const t = await getTranslations("account");
    return (
        <div className="mx-auto flex w-full max-w-md flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {t("vscode.page.title")}
                </h1>
                <p className={cn(settingType.body, "text-muted-foreground")}>{t("vscode.page.intro")}</p>
            </div>
            <CliApproveView
                kind="vscode"
                account={t("cli.signedInAs", { name: user.name || user.email })}
            />
        </div>
    );
}
