/**
 * One picture per EU allergen, always drawn next to its name: the picture is
 * for finding it at a glance, the word is what is read (and what a screen
 * reader says), so the icons are hidden from assistive technology.
 */

import { Bean, Droplet, Egg, Fish, Flower2, LeafyGreen, Milk, Nut, Shell, Snail, Sprout, TreeDeciduous, Wheat, Wine, type LucideIcon } from "lucide-react";
import type { Allergen } from "../model/allergens";

export const ALLERGEN_ICON: Readonly<Record<Allergen, LucideIcon>> = {
    gluten: Wheat,
    crustaceans: Shell,
    eggs: Egg,
    fish: Fish,
    peanuts: Nut,
    soy: Bean,
    milk: Milk,
    nuts: TreeDeciduous,
    celery: LeafyGreen,
    mustard: Droplet,
    sesame: Sprout,
    sulphites: Wine,
    lupin: Flower2,
    molluscs: Snail
};
