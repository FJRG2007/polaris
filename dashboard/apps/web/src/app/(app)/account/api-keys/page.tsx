/**
 * API keys page (/account/api-keys): the personal access tokens a user issues to
 * themselves so a script can act on their behalf without their password. The
 * scope checkboxes are built from what this user actually holds, so a key can
 * never be created with more reach than its owner.
 */

import { cn, settingType } from "@polaris/ui";
import { getTranslations } from "@/lib/i18n/request";
import { listApiKeys } from "@polaris/auth";
import { requireUser } from "@/lib/session";
import { ApiKeysView } from "./api-keys-view";
import { PolarKeyAccess } from "./polar-access";
import { workingApiUrl } from "@/lib/api-host-status";
import { polarKeyAccess } from "@/lib/polar/gateway/account-view";
import { isClientKey } from "@/lib/vault/client-key";
import { isDeviceSessionKind } from "@/lib/device-sessions/kinds";

export const dynamic = "force-dynamic";

export default async function ApiKeysPage() {
    const user = await requireUser();
    const t = await getTranslations("account");
    // Only the keys. What a key may carry is decided on the page that mints or
    // changes one, which is where the scopes and the address groups are read.
    // Not the ones a connected app was given. They are issued by approving a
    // client rather than by anybody filling in this screen's form, and a row here
    // that appeared on its own is a credential nobody can explain later - which is
    // the kind people leave alone rather than manage. Assistants connected over
    // MCP have their own screen, Account > AI assistants. Nor what a device's
    // app signed in with (the command line, a Stream Deck, a TV, the browser
    // extension): those are sessions, listed and signed out under Account >
    // Sessions.
    // Nor a VPN device key: it adds a device to the VPN and is made, listed and
    // revoked in the VPN, under Add a device (`/vpn/add`).
    const [all, polar] = await Promise.all([listApiKeys(user.id), polarKeyAccess(user.id)]);
    const keys = all.filter(
        (key) => !isClientKey(key.description) && !isDeviceSessionKind(key.kind)
    );

    return (
        // Wider than the rest of the account screens, because this one is a
        // table: nine columns squeezed into a reading column is nine columns
        // nobody can compare.
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {t("apiKeys.page.title")}
                </h1>
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t("apiKeys.page.intro")}
                </p>
            </div>
            <ApiKeysView keys={keys} />
            {polar ? (
                <PolarKeyAccess
                    initial={polar.view}
                    models={polar.models}
                    apiHost={await workingApiUrl()}
                    readOnly={Boolean(user.viewingAs)}
                />
            ) : null}
        </div>
    );
}
