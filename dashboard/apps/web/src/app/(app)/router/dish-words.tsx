"use client";

/** What the Starlink dish recorded during a line outage, under that outage. */

import { formatSpan } from "@/lib/connectivity/outages";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { DishOutageLabel } from "@/lib/router/starlink/rules";

export function DishWords({ label }: { label: DishOutageLabel | undefined }) {
    const t = useTranslations("router");
    if (!label) return null;
    return (
        <span className="block min-w-0 basis-full break-words text-muted-foreground">
            {label.kind === "reboot"
                ? t("equipment.starlink.duringReboot")
                : t("equipment.starlink.duringOutage", {
                      cause: t(
                          `equipment.starlink.causes.${label.cause}` as Parameters<typeof t>[0]
                      ),
                      duration: formatSpan(label.seconds * 1000, (form, values) =>
                          t(`equipment.starlink.span.${form}`, values)
                      )
                  })}
        </span>
    );
}
