"use client";

/** The image or video model for one thing: only those the person can use, each
 *  with its price. */

import { Check, ChevronDown } from "lucide-react";
import * as catalog from "@/lib/polar/media/catalog";
import { usePrice } from "@/components/polar/media/media-api";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger
} from "@polaris/ui";

export function ModelPick({
    models,
    kind,
    edit = false,
    value,
    fallback,
    onChange,
    label
}: {
    models: readonly catalog.MediaModel[];
    kind: catalog.MediaKind;
    edit?: boolean;
    /** The pick for this one; null follows the default. */
    value: string | null;
    fallback?: string | null;
    onChange: (model: string) => void;
    label: string;
}) {
    const t = useTranslations("polar");
    const price = usePrice();
    const usable = catalog.usableMediaModels(
        { kind, edit },
        { has: (provider) => models.some((model) => model.provider === provider) }
    );
    const chosen = catalog.pickMediaModel(usable, value, fallback);
    const priced = (model: catalog.MediaModel) =>
        model.price === null
            ? null
            : t(kind === "video" ? "media.perSecond" : "media.perImage", {
                  price: price(model.price)
              });
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={!chosen}>
                <Button
                    variant="ghost"
                    size="sm"
                    aria-label={label}
                    title={chosen ? `${label}: ${chosen.name}` : label}
                    className="min-w-0"
                >
                    <span className="truncate">{chosen?.name ?? t("media.noModel")}</span>
                    <ChevronDown />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="start"
                className="max-h-[min(18rem,var(--radix-dropdown-menu-content-available-height))] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain"
            >
                {usable.map((model) => (
                    <DropdownMenuItem
                        key={catalog.mediaModelId(model)}
                        onSelect={() => onChange(catalog.mediaModelId(model))}
                    >
                        <Check className={model === chosen ? undefined : "invisible"} />
                        <span className="min-w-0 flex-1">
                            <span className="block truncate" title={model.name}>
                                {model.name}
                            </span>
                            <span className="block truncate text-xs text-muted-foreground">
                                {priced(model)}
                            </span>
                        </span>
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
