"use client";

/**
 * A category's icon (model/schemas CATEGORY_ICONS), drawn wherever the
 * category is: the menu's chips and headings, the order screen's buttons.
 * One table, so a name stored on a category always draws the same picture.
 */

import {
    Baby,
    Beef,
    Beer,
    CakeSlice,
    Coffee,
    Croissant,
    CupSoda,
    EggFried,
    Fish,
    GlassWater,
    IceCreamCone,
    Martini,
    Pizza,
    Salad,
    Sandwich,
    Soup,
    Utensils,
    Wine,
    type LucideIcon
} from "lucide-react";
import type { CategoryIcon as IconName } from "../model/schemas";

export const CATEGORY_ICON: Readonly<Record<IconName, LucideIcon>> = {
    utensils: Utensils,
    coffee: Coffee,
    "cup-soda": CupSoda,
    beer: Beer,
    wine: Wine,
    martini: Martini,
    "glass-water": GlassWater,
    croissant: Croissant,
    sandwich: Sandwich,
    salad: Salad,
    soup: Soup,
    pizza: Pizza,
    beef: Beef,
    fish: Fish,
    "egg-fried": EggFried,
    "cake-slice": CakeSlice,
    "ice-cream-cone": IceCreamCone,
    baby: Baby
};

export function CategoryIcon({ name, className }: { name: IconName | undefined; className?: string }) {
    const Icon = CATEGORY_ICON[name ?? "utensils"] ?? Utensils;
    return <Icon aria-hidden className={className ?? "size-4 shrink-0"} />;
}
