"use client";
/**
 * The allergies a check's guests declared, as one red band wherever the check
 * is drawn (the order panel, the kitchen ticket), and the warning on a dish
 * that contains one of them. Color and an icon, never color alone; each
 * allergen also carries its own picture (`allergen-icons`), beside the words
 * that name it.
 */
import { TOUCH } from "./touch";
import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import { useHospitalityT } from "./i18n";
import { allergenList, type Allergen } from "../model/allergens";
import { AllergenBadge, AllergenPicker } from "./allergen-icons";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, cn } from "@polaris/ui";

export function useAllergenNames(): (keys: readonly Allergen[]) => string {
    const t = useHospitalityT();
    return (keys) => keys.map((key) => t(`allergens.${key}`)).join(", ");
}

/** The allergens' pictures, for a line whose words already name them. */
function Pictures(props: { allergens: readonly Allergen[] }) {
    const t = useHospitalityT();
    return (
        <span className="flex min-w-0 max-w-full flex-wrap gap-0.5" aria-hidden>
            {props.allergens.map((a) => (
                <AllergenBadge key={a} allergen={a} name={t(`allergens.${a}`)} compact decorative />
            ))}
        </span>
    );
}

export function AllergyBanner(props: { allergies: readonly Allergen[]; className?: string; children?: React.ReactNode }) {
    const t = useHospitalityT();
    const names = useAllergenNames();
    if (props.allergies.length === 0) return null;
    const text = t("allergy.banner", { list: names(props.allergies) });
    return (
        <div role="alert" className={cn("flex min-w-0 flex-wrap items-center gap-2 bg-red-600 px-2 py-1.5 font-semibold text-white", props.className)}>
            <TriangleAlert className="size-5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-[1_1_8rem] break-words">{text}</span>
            <Pictures allergens={props.allergies} />
            {props.children}
        </div>
    );
}

/** On a dish: what it contains that the guests cannot eat. */
export function ClashMark(props: { clash: readonly Allergen[] }) {
    const t = useHospitalityT();
    const names = useAllergenNames();
    if (props.clash.length === 0) return null;
    const text = t("allergy.contains", { list: names(props.clash) });
    return (
        <span className="flex min-w-0 flex-wrap items-center gap-1 text-xs font-semibold text-red-700 dark:text-red-400 2xl:text-base">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{text}</span>
            <Pictures allergens={props.clash} />
        </span>
    );
}

/** Choosing what the guests cannot eat; Save stays off until the list differs from the check's. */
export function AllergiesDialog(props: { allergies: readonly Allergen[]; onSave: (next: Allergen[]) => void; onClose: () => void }) {
    const t = useHospitalityT();
    const [chosen, setChosen] = useState<Allergen[]>([...props.allergies]);
    const next = allergenList(chosen);
    const same = next.join(",") === allergenList(props.allergies).join(",");
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("allergy.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <p className="text-sm text-muted-foreground">{t("allergy.hint")}</p>
                    <AllergenPicker value={chosen} onChange={setChosen} name={(a) => t(`allergens.${a}`)} label={t("allergy.title")} />
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button className={TOUCH} variant="outline" onClick={props.onClose}>
                            {t("allergy.cancel")}
                        </Button>
                        <Button className={TOUCH} disabled={same} onClick={() => props.onSave(next)}>
                            {t("allergy.save")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
