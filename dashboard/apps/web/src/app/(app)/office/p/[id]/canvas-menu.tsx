"use client";

/**
 * The right-click menu of the slide being worked on - a box's, several boxes',
 * or the empty slide's.
 *
 * A right-click chooses what it landed on first, unless that is already among
 * the chosen, so the menu always acts on what is outlined. While words are being
 * typed the click is left alone: the field's own cut, copy and paste answer it.
 */

import * as deck from "@/lib/office/deck";
import { useRef, type ReactNode } from "react";
import type { BoxChange, PatchTarget } from "./format-bar";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
    ContextMenuTrigger,
    MenuShortcut,
    ShortcutHint
} from "@polaris/ui";
import {
    AlignStartVertical,
    Bold,
    ClipboardPaste,
    Copy,
    CopyPlus,
    Group,
    Italic,
    Layers,
    Plus,
    Scissors,
    SquareDashed,
    Table2,
    TextCursorInput,
    Trash2,
    Underline,
    Ungroup
} from "lucide-react";

const ARRANGES: readonly deck.Arrange[] = ["front", "forward", "backward", "back"];
const ALIGNS: readonly deck.AlignBoxes[] = ["left", "center", "right", "top", "middle", "bottom"];
const ARRANGE_SHORTCUT = {
    front: "office.slides.bringToFront",
    forward: "office.slides.bringForward",
    backward: "office.slides.sendBackward",
    back: "office.slides.sendToBack"
} as const;
const STYLES = [
    ["bold", Bold],
    ["italic", Italic],
    ["underline", Underline]
] as const;

export function SlideCanvasMenu({
    boxes,
    chosen,
    typing,
    children,
    onChoose,
    onCopy,
    onPaste,
    onDuplicate,
    onDelete,
    onEditText,
    onEditData,
    onPatch,
    onArrange,
    onAlign,
    onDistribute,
    onGroup,
    onUngroup,
    onNewSlide
}: {
    /** Every box on the slide, and those of them chosen. */
    boxes: readonly deck.Box[];
    chosen: readonly deck.Box[];
    /** Whether words are being typed into a box or a cell. */
    typing: boolean;
    children: ReactNode;
    onChoose: (ids: string[]) => void;
    onCopy: (cut: boolean) => void;
    onPaste: () => void;
    onDuplicate: () => void;
    onDelete: () => void;
    onEditText: (id: string) => void;
    onEditData: (id: string) => void;
    onPatch: (patch: BoxChange, to: PatchTarget) => void;
    onArrange: (how: deck.Arrange) => void;
    onAlign: (how: deck.AlignBoxes) => void;
    onDistribute: (axis: "x" | "y") => void;
    onGroup: () => void;
    onUngroup: () => void;
    onNewSlide: () => void;
}) {
    const t = useTranslations("office");
    const common = useTranslations("common");
    const area = useRef<HTMLDivElement | null>(null);
    /** What an option leaves to do once the menu has gone: a field or a dialog
     *  opened under an open menu would have the focus taken straight back. */
    const after = useRef<(() => void) | null>(null);
    const single = chosen.length === 1 ? chosen[0]! : null;
    const worded = chosen.find((box) => deck.holdsText(box));

    const chooseAt = (target: EventTarget): void => {
        if (!(target instanceof Element)) return;
        const hit = target.closest<HTMLElement>("[data-box], [data-line]");
        const id = hit?.dataset.box ?? hit?.dataset.line;
        if (id) {
            if (!chosen.some((box) => box.id === id)) onChoose(deck.unitOf(boxes, id));
        } else if (target.getAttribute("role") === "group") onChoose([]);
        // Anything else is a grip of what is already chosen.
    };

    return (
        <ContextMenu>
            <ContextMenuTrigger asChild disabled={typing}>
                <div
                    ref={area}
                    className="absolute inset-0"
                    onContextMenu={(event) => {
                        if (!typing) chooseAt(event.target);
                    }}
                >
                    {children}
                </div>
            </ContextMenuTrigger>
            <ContextMenuContent
                data-slide-menu
                onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    const run = after.current;
                    after.current = null;
                    if (run) return run();
                    // Back to what was acted on, so the editor's keys go on working.
                    const held = chosen[0]
                        ? area.current?.querySelector<HTMLElement>(
                              `[data-box="${CSS.escape(chosen[0].id)}"]`
                          )
                        : null;
                    (held ?? area.current?.querySelector<HTMLElement>("[role=group]"))?.focus();
                }}
            >
                {chosen.length > 0 ? (
                    <>
                        {single && deck.typable(single) ? (
                            <ContextMenuItem
                                onSelect={() => (after.current = () => onEditText(single.id))}
                            >
                                <TextCursorInput aria-hidden />
                                {t("slides.editText")}
                                <ShortcutHint id="office.slides.edit" />
                            </ContextMenuItem>
                        ) : null}
                        {single?.chart ? (
                            <ContextMenuItem
                                onSelect={() => (after.current = () => onEditData(single.id))}
                            >
                                <Table2 aria-hidden />
                                {t("slides.chart.editData")}
                            </ContextMenuItem>
                        ) : null}
                        <ContextMenuItem onSelect={() => onCopy(true)}>
                            <Scissors aria-hidden />
                            {common("selectionMenu.cut")}
                            <MenuShortcut keys="Mod+X" />
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={() => onCopy(false)}>
                            <Copy aria-hidden />
                            {common("selectionMenu.copy")}
                            <MenuShortcut keys="Mod+C" />
                        </ContextMenuItem>
                    </>
                ) : null}
                <ContextMenuItem onSelect={onPaste}>
                    <ClipboardPaste aria-hidden />
                    {common("selectionMenu.paste")}
                    <MenuShortcut keys="Mod+V" />
                </ContextMenuItem>
                {chosen.length > 0 ? (
                    <>
                        <ContextMenuItem onSelect={onDuplicate}>
                            <CopyPlus aria-hidden />
                            {t("slides.duplicateBox")}
                            <ShortcutHint id="office.slides.duplicate" />
                        </ContextMenuItem>
                        <ContextMenuSeparator />
                        {worded
                            ? STYLES.map(([style, Icon]) => (
                                  <ContextMenuItem
                                      key={style}
                                      onSelect={() => onPatch({ [style]: !worded[style] }, "words")}
                                  >
                                      <Icon aria-hidden />
                                      {t(`slides.format.${style}`)}
                                      <ShortcutHint id={`office.slides.${style}`} />
                                  </ContextMenuItem>
                              ))
                            : null}
                        <ContextMenuSub>
                            <ContextMenuSubTrigger>
                                <Layers aria-hidden />
                                {t("slides.format.arrange")}
                            </ContextMenuSubTrigger>
                            <ContextMenuSubContent>
                                {ARRANGES.map((how) => (
                                    <ContextMenuItem key={how} onSelect={() => onArrange(how)}>
                                        {t(`slides.format.arranges.${how}`)}
                                        <ShortcutHint id={ARRANGE_SHORTCUT[how]} />
                                    </ContextMenuItem>
                                ))}
                            </ContextMenuSubContent>
                        </ContextMenuSub>
                        <ContextMenuSub>
                            <ContextMenuSubTrigger>
                                <AlignStartVertical aria-hidden />
                                {t("slides.format.alignBoxes")}
                            </ContextMenuSubTrigger>
                            <ContextMenuSubContent>
                                {ALIGNS.map((how) => (
                                    <ContextMenuItem key={how} onSelect={() => onAlign(how)}>
                                        {t(`slides.format.alignBoxesTo.${how}`)}
                                    </ContextMenuItem>
                                ))}
                                {chosen.length > 2 ? (
                                    <>
                                        <ContextMenuSeparator />
                                        <ContextMenuItem onSelect={() => onDistribute("x")}>
                                            {t("slides.format.distributeAcross")}
                                        </ContextMenuItem>
                                        <ContextMenuItem onSelect={() => onDistribute("y")}>
                                            {t("slides.format.distributeDown")}
                                        </ContextMenuItem>
                                    </>
                                ) : null}
                            </ContextMenuSubContent>
                        </ContextMenuSub>
                        {deck.canGroup(chosen) ? (
                            <ContextMenuItem onSelect={onGroup}>
                                <Group aria-hidden />
                                {t("slides.format.group")}
                                <ShortcutHint id="office.slides.group" />
                            </ContextMenuItem>
                        ) : null}
                        {deck.canUngroup(chosen) ? (
                            <ContextMenuItem onSelect={onUngroup}>
                                <Ungroup aria-hidden />
                                {t("slides.format.ungroup")}
                                <ShortcutHint id="office.slides.ungroup" />
                            </ContextMenuItem>
                        ) : null}
                        <ContextMenuSeparator />
                        <ContextMenuItem variant="danger" onSelect={onDelete}>
                            <Trash2 aria-hidden />
                            {t("slides.deleteBox")}
                            <ShortcutHint id="office.slides.delete" />
                        </ContextMenuItem>
                    </>
                ) : (
                    <>
                        {boxes.length > 0 ? (
                            <ContextMenuItem onSelect={() => onChoose(boxes.map((box) => box.id))}>
                                <SquareDashed aria-hidden />
                                {common("selectionMenu.selectAll")}
                                <ShortcutHint id="office.slides.selectAll" />
                            </ContextMenuItem>
                        ) : null}
                        <ContextMenuItem onSelect={onNewSlide}>
                            <Plus aria-hidden />
                            {t("slides.newSlide")}
                            <ShortcutHint id="office.slides.newSlide" />
                        </ContextMenuItem>
                    </>
                )}
            </ContextMenuContent>
        </ContextMenu>
    );
}
