/**
 * The dishes of one category as a guest reads them: name, description, price,
 * picture, allergens, and a sold-out mark. Drawn by the guest menu, and kept
 * apart from it so a page that lets the guest order draws the same list with
 * its own button on each dish (`action`).
 *
 * Every word comes from the caller, in the guest's language.
 */

import type { ReactNode } from "react";
import { cn } from "@polaris/ui";
import { ALLERGEN_ICON } from "./allergen-icons";
import type { Allergen } from "../model/allergens";
import { localized, type MenuLanguage } from "../model/menu-translations";
import type { PublicMenuProduct } from "../model/public-menu";

export interface MenuListWords {
    readonly soldOut: string;
    readonly allergens: string;
    readonly allergen: (key: Allergen) => string;
}

export function MenuProductList(props: {
    products: readonly PublicMenuProduct[];
    language: MenuLanguage | null;
    money: (cents: number) => string;
    words: MenuListWords;
    /** What a dish offers beyond reading it (an Add button, once guests can order). */
    action?: (product: PublicMenuProduct) => ReactNode;
}) {
    return (
        <ul className="flex min-w-0 flex-col divide-y rounded-lg border bg-background">
            {props.products.map((p) => {
                const text = localized(p, p.translations, props.language);
                return (
                    <li key={p.id} data-product={p.id} data-sold-out={p.soldOut || undefined} className="flex min-w-0 gap-3 p-3">
                        <div className={cn("flex min-w-0 flex-1 flex-col gap-1", p.soldOut && "opacity-60")}>
                            <div className="flex min-w-0 items-baseline gap-2">
                                <h3 className="min-w-0 flex-1 font-medium break-words">{text.name}</h3>
                                {p.soldOut ? (
                                    <span className="shrink-0 rounded bg-destructive/10 px-1.5 text-xs font-semibold text-destructive">{props.words.soldOut}</span>
                                ) : (
                                    <span className="shrink-0 font-semibold tabular-nums">{props.money(p.price)}</span>
                                )}
                            </div>
                            {text.description ? <p className="text-sm break-words text-muted-foreground">{text.description}</p> : null}
                            {p.allergens.length > 0 ? (
                                <ul className="flex min-w-0 flex-wrap gap-1 pt-0.5" aria-label={props.words.allergens}>
                                    {p.allergens.map((a) => {
                                        const Icon = ALLERGEN_ICON[a];
                                        return (
                                            <li key={a} data-allergen={a} className="flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                                                <Icon aria-hidden className="size-3.5 shrink-0" />
                                                {props.words.allergen(a)}
                                            </li>
                                        );
                                    })}
                                </ul>
                            ) : null}
                            {props.action ? <div className="pt-1">{props.action(p)}</div> : null}
                        </div>
                        {p.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                                src={p.imageUrl}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                referrerPolicy="no-referrer"
                                className={cn("size-20 shrink-0 rounded-md bg-muted object-cover", p.soldOut && "opacity-60 saturate-0")}
                            />
                        ) : null}
                    </li>
                );
            })}
        </ul>
    );
}
