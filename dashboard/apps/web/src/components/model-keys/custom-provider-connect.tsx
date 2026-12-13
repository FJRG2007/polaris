"use client";

/**
 * Add connection's Custom choice: a provider Polaris does not know, added by
 * its address, then a key for it in the same go.
 *
 * Mounted inside the hub only for somebody who may add providers to the
 * deployment - the same administrator check `addCustomProviderAction` makes -
 * so nobody is offered a choice the server would refuse. The save shows at
 * once: the dialog closes and the key dialog opens on the new provider once
 * it is stored; a refusal reopens the form with what was typed and why.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CustomProviderDialog } from "./custom-provider-dialog";
import { useConnectionHub, useHubFlow, type ConnectionOption } from "./connection-hub";
import {
    EMPTY_PROVIDER_FORM,
    normalizeProviderUrl,
    type CustomProviderForm
} from "@/lib/integrations/custom-provider-schema";
import { addCustomProviderAction } from "@/app/(app)/admin/apps/[appId]/settings/_polar/providers/actions";

/** The one option this flow registers. */
export const CUSTOM_SLUG = "custom";

export function CustomProviderConnect() {
    const t = useTranslations("components");
    const router = useRouter();
    const hub = useConnectionHub();
    const [open, setOpen] = useState(false);
    const [form, setForm] = useState<CustomProviderForm>(EMPTY_PROVIDER_FORM);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [taken, setTaken] = useState<ReadonlySet<string>>(new Set());
    const options: readonly ConnectionOption[] = [
        { method: "custom", slug: CUSTOM_SLUG, name: t("modelKeys.connect.custom.title"), vendor: "" }
    ];
    useHubFlow(
        "custom",
        (typed) => {
            setRefusal(null);
            setForm({ ...EMPTY_PROVIDER_FORM, baseUrl: typed ? normalizeProviderUrl(typed) : "" });
            setOpen(true);
        },
        options
    );

    const save = (values: CustomProviderForm) => {
        setOpen(false);
        setRefusal(null);
        void (async () => {
            const result = await runAction(() => addCustomProviderAction(values), setRefusal);
            if (result?.ok) {
                setForm(EMPTY_PROVIDER_FORM);
                setTaken((now) => new Set([...now, result.provider.slug]));
                router.refresh();
                hub?.open("key", result.provider.slug, result.row);
                return;
            }
            if (result) setRefusal(t(`customProvider.refused.${result.reason}`));
            setOpen(true);
        })();
    };

    return open ? (
        <CustomProviderDialog
            form={form}
            onChange={setForm}
            refusal={refusal}
            taken={taken}
            startOnForm={refusal !== null}
            onClose={() => setOpen(false)}
            onSave={save}
        />
    ) : null;
}
