import { SiteForm } from "../site-form";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function NewSitePage() {
    await requirePermission("deploy.manage");
    const t = await getTranslations("firewall");
    return (
        <div className="flex w-full flex-col gap-5">
            <div className="flex flex-col gap-1">
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {t("sites.new.title")}
                </h1>
                <p className="max-w-2xl text-sm text-muted-foreground">{t("sites.new.hint")}</p>
            </div>
            <SiteForm />
        </div>
    );
}
