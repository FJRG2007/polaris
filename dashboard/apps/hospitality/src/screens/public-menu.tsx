"use client";

/**
 * The guest menu on the phone: the venue's categories with their pictures,
 * each one's dishes (`menu-product-list`), a language switch among the ones
 * the menu is in, and an allergy filter that hides every dish declaring what
 * the guest cannot eat. It asks again every few seconds while it is shown (and
 * at once when the phone shows it again), so a dish marked sold out at the bar
 * is marked here too.
 *
 * The page's own words come from the server in the reader's language; the
 * dishes switch language here, with no reload.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Languages, ListFilter, X } from "lucide-react";
import { Button, Select, cn } from "@polaris/ui";
import { ALLERGEN_KEYS, type Allergen } from "../model/allergens";
import { localized, type MenuLanguage } from "../model/menu-translations";
import { withoutAllergens, type PublicMenu as Menu, type PublicMenuProduct } from "../model/public-menu";
import { ALLERGEN_ICON } from "./allergen-icons";
import { MenuProductList, type MenuListWords } from "./menu-product-list";

/** How often an open menu asks what is on: a sold-out dish is marked within this. */
export const MENU_POLL_MS = 20_000;

/** A menu left open for hours stops asking. */
const POLL_FOR_MS = 6 * 3_600_000;

export interface PublicMenuWords {
    readonly language: string;
    readonly original: string;
    readonly categories: string;
    readonly allergies: string;
    readonly allergiesTitle: string;
    /** "Hiding N allergens" for every N from 0 to 14, by N: the plural is the catalog's, not this page's. */
    readonly hidden: readonly string[];
    readonly showAll: string;
    readonly soldOut: string;
    readonly allergens: string;
    readonly empty: string;
    readonly emptyFiltered: string;
    readonly allergenNote: string;
    readonly allergenNames: Readonly<Record<Allergen, string>>;
}

const AVOID_KEY = "hospitality:menu:avoid";

function readAvoid(): Allergen[] {
    try {
        const raw = JSON.parse(localStorage.getItem(AVOID_KEY) ?? "[]") as unknown;
        return Array.isArray(raw) ? ALLERGEN_KEYS.filter((a) => raw.includes(a)) : [];
    } catch {
        return [];
    }
}

function writeAvoid(avoid: readonly Allergen[]): void {
    try {
        localStorage.setItem(AVOID_KEY, JSON.stringify(avoid));
    } catch {
        // Storage blocked: the filter holds while the page is open.
    }
}

/** A language's own name ("Français"), from the browser; the code when it cannot tell. */
function endonym(code: MenuLanguage): string {
    try {
        const name = new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
        return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
    } catch {
        return code;
    }
}

export function PublicMenu(props: {
    slug: string;
    initial: Menu;
    language: MenuLanguage | null;
    locale: string;
    words: PublicMenuWords;
    /** What a dish offers beyond reading it: self-order's Add button. */
    action?: (product: PublicMenuProduct) => ReactNode;
    /** How the open page asks what is on now, when not by the menu's link (a table's ordering menu, the kiosk). */
    poll?: () => Promise<Menu | null>;
    /** Told of every menu read, and of the language the guest picks. */
    onMenu?: (menu: Menu) => void;
    onLanguage?: (language: MenuLanguage | null) => void;
    /** Drawn under the header: a table's own rounds and calls. */
    top?: ReactNode;
}) {
    const { words } = props;
    const [menu, setMenuState] = useState<Menu>(props.initial);
    const [language, setLanguageState] = useState<MenuLanguage | null>(props.language);
    const hooks = useRef({ poll: props.poll, onMenu: props.onMenu, onLanguage: props.onLanguage });
    hooks.current = { poll: props.poll, onMenu: props.onMenu, onLanguage: props.onLanguage };
    const setLanguage = (next: MenuLanguage | null) => {
        setLanguageState(next);
        hooks.current.onLanguage?.(next);
    };
    const [avoid, setAvoid] = useState<Allergen[]>([]);
    const [filtering, setFiltering] = useState(false);

    useEffect(() => setAvoid(readAvoid()), []);

    useEffect(() => {
        const started = Date.now();
        let stopped = false;
        const ask = () => {
            if (stopped || document.visibilityState !== "visible" || Date.now() - started > POLL_FOR_MS) return;
            const read = hooks.current.poll
                ? hooks.current.poll()
                : fetch(`/api/hospitality/menu?s=${encodeURIComponent(props.slug)}`, { cache: "no-store" }).then((answer) => (answer.ok ? (answer.json() as Promise<Menu>) : null));
            read.then((next) => {
                if (!next || stopped) return;
                setMenuState(next);
                hooks.current.onMenu?.(next);
            })
                .catch(() => undefined);
        };
        const timer = setInterval(ask, MENU_POLL_MS);
        document.addEventListener("visibilitychange", ask);
        return () => {
            stopped = true;
            clearInterval(timer);
            document.removeEventListener("visibilitychange", ask);
        };
    }, [props.slug]);

    const money = useMemo(() => {
        const format = new Intl.NumberFormat(language ?? props.locale, { style: "currency", currency: menu.venue.currency });
        return (cents: number) => format.format(cents / 100);
    }, [language, props.locale, menu.venue.currency]);

    const listWords: MenuListWords = useMemo(
        () => ({ soldOut: words.soldOut, allergens: words.allergens, allergen: (a: Allergen) => words.allergenNames[a] }),
        [words]
    );

    const toggle = (a: Allergen) => {
        const next = avoid.includes(a) ? avoid.filter((x) => x !== a) : ALLERGEN_KEYS.filter((k) => k === a || avoid.includes(k));
        setAvoid(next);
        writeAvoid(next);
    };
    const clear = () => {
        setAvoid([]);
        writeAvoid([]);
    };

    const shown = withoutAllergens(menu.products, avoid);
    const sections = menu.categories
        .map((c) => ({ category: c, products: shown.filter((p) => p.categoryId === c.id) }))
        .filter((s) => s.products.length > 0);
    const options = [
        ...(menu.venue.baseLanguage ? [] : [{ value: "", label: words.original }]),
        ...menu.venue.languages.map((l) => ({ value: l, label: endonym(l) }))
    ];
    // A language the menu no longer has (its translations were removed) reads as typed.
    const current = language && menu.venue.languages.includes(language) ? language : menu.venue.baseLanguage;

    return (
        <div className="flex min-w-0 flex-col gap-4" lang={current ?? undefined}>
            <header className="flex min-w-0 flex-col gap-3">
                <h1 className="text-2xl font-semibold break-words">{menu.venue.name}</h1>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {options.length > 1 ? (
                        <div className="flex min-w-0 items-center gap-1.5">
                            <Languages aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                            <Select
                                aria-label={words.language}
                                value={current ?? ""}
                                onValueChange={(value) => setLanguage((value || null) as MenuLanguage | null)}
                                options={options}
                            />
                        </div>
                    ) : null}
                    <Button variant={avoid.length > 0 ? "primary" : "outline"} className="min-h-11" aria-expanded={filtering} onClick={() => setFiltering(!filtering)}>
                        <ListFilter aria-hidden /> {words.allergies}
                    </Button>
                </div>
                {filtering ? (
                    <fieldset className="flex min-w-0 flex-col gap-2 rounded-lg border bg-background p-3">
                        <legend className="px-1 text-sm font-medium">{words.allergiesTitle}</legend>
                        <div className="flex min-w-0 flex-wrap gap-1.5">
                            {ALLERGEN_KEYS.map((a) => {
                                const on = avoid.includes(a);
                                const Icon = ALLERGEN_ICON[a];
                                return (
                                    <button
                                        key={a}
                                        type="button"
                                        aria-pressed={on}
                                        onClick={() => toggle(a)}
                                        className={cn("flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm", on ? "border-primary bg-primary/10" : "bg-background")}
                                    >
                                        <Icon aria-hidden className="size-4 shrink-0" />
                                        {words.allergenNames[a]}
                                    </button>
                                );
                            })}
                        </div>
                    </fieldset>
                ) : null}
                {avoid.length > 0 ? (
                    <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
                        <span className="min-w-0">{words.hidden[avoid.length]}</span>
                        <Button variant="ghost" size="sm" className="min-h-11" onClick={clear}>
                            <X aria-hidden /> {words.showAll}
                        </Button>
                    </p>
                ) : null}
            </header>

            {props.top}

            {sections.length > 1 ? (
                <nav aria-label={words.categories} className="-mx-4 flex min-w-0 gap-2 overflow-x-auto px-4 pb-1">
                    {sections.map(({ category }) => {
                        const name = localized(category, category.translations, current).name;
                        return (
                            <a key={category.id} href={`#c-${category.id}`} className="flex min-h-11 shrink-0 items-center gap-2 rounded-full border bg-background py-1 ps-1 pe-3 text-sm">
                                {category.imageUrl ? (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img src={category.imageUrl} alt="" referrerPolicy="no-referrer" className="size-9 shrink-0 rounded-full bg-muted object-cover" />
                                ) : (
                                    <span aria-hidden className="size-2 shrink-0" />
                                )}
                                <span className="max-w-48 truncate" title={name}>{name}</span>
                            </a>
                        );
                    })}
                </nav>
            ) : null}

            {sections.length === 0 ? (
                <p className="rounded-lg border bg-background p-6 text-center text-sm text-muted-foreground">{avoid.length > 0 ? words.emptyFiltered : words.empty}</p>
            ) : (
                sections.map(({ category, products }) => {
                    const name = localized(category, category.translations, current).name;
                    return (
                        <section key={category.id} id={`c-${category.id}`} className="flex min-w-0 scroll-mt-4 flex-col gap-2" aria-label={name}>
                            <div className="flex min-w-0 items-center gap-3">
                                {category.imageUrl ? (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img src={category.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-12 shrink-0 rounded-md bg-muted object-cover" />
                                ) : null}
                                <h2 className="min-w-0 text-lg font-semibold break-words">{name}</h2>
                            </div>
                            <MenuProductList products={products} language={current} money={money} words={listWords} action={props.action} />
                        </section>
                    );
                })
            )}

            <p className="text-xs text-muted-foreground">{words.allergenNote}</p>
        </div>
    );
}
