/**
 * Adding a watch (/account/watch): the code it shows, or one press in the phone
 * app beside it, and the watches already added, each with Remove.
 */

import { watchesOf } from "@/lib/polar/wrist/devices";
import { WatchList } from "./watch-list";
import { requireUser } from "@/lib/session";
import { cn, settingType } from "@polaris/ui";
import { getTranslations } from "@/lib/i18n/request";
import { publicAppUrl } from "@/lib/domain-service";
import { CliApproveView } from "../cli/cli-approve-view";

export const dynamic = "force-dynamic";

export default async function WatchPage() {
    const user = await requireUser();
    const t = await getTranslations("account");
    const [watches, address] = await Promise.all([watchesOf(user.id), publicAppUrl().catch(() => null)]);
    return (
        <div className="mx-auto flex w-full max-w-md flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t("watch.page.title")}</h1>
                <p className={cn(settingType.body, "text-muted-foreground")}>{t("watch.page.intro")}</p>
                {address ? (
                    <p className={cn(settingType.body, "mt-1 break-all text-muted-foreground")}>
                        {t("watch.page.address", { address })}
                    </p>
                ) : null}
            </div>
            <CliApproveView kind="watch" account={t("cli.signedInAs", { name: user.name || user.email })} />
            <WatchList initial={watches} />
        </div>
    );
}
