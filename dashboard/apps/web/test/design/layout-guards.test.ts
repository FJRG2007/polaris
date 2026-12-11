/**
 * Two layout defects that are invisible in review and obvious on screen.
 *
 * Badges stacked one per line. A table's name column takes the leftover width
 * (`w-full max-w-0`), and the browser then gives every other column only its
 * min-content width. For a badge cell drawn as a plain `flex flex-wrap` row that
 * is the widest single badge, so "admin / limited / 2FA" became three lines a row
 * beside a column that was mostly empty. `TagList` from `@polaris/ui` makes the
 * whole row the column's floor; a badge cell uses it.
 *
 * Sections with no space between them. The shell's `<main>` is a plain block, so
 * a page that returns `<><PageHeader/><A/><B/></>` puts A and B edge to edge.
 * After its header, a page holds one block - a spaced column when it has several.
 *
 * Wrapping rows that never wrap. A notice drawn as `flex flex-wrap` with its text
 * as `flex-1` beside its buttons: a line breaks on each item's flex basis, and
 * `flex-1` is a zero basis, so the text always "fits" and the buttons never move
 * to a line of their own. On a phone the text became a column one or two words
 * wide (a chat banner measured 289px tall at 360px). The text takes a real basis -
 * `flex-[1_1_16rem]` - and the buttons go to the end of the line they land on.
 */

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { join, relative, resolve } from "node:path";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

const DASHBOARD = resolve(import.meta.dirname, "../../../..");
const ROOTS = [
    join(DASHBOARD, "packages/ui/src"),
    ...readdirSync(join(DASHBOARD, "apps"))
        .map((app) => join(DASHBOARD, "apps", app, "src"))
        .filter((dir) => existsSync(dir))
];

function* sources(dir: string): Generator<string> {
    for (const name of readdirSync(dir)) {
        if (name === "node_modules") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) yield* sources(path);
        else if (name.endsWith(".tsx")) yield path;
    }
}

const where = (file: string, text: string, index: number) =>
    `${relative(DASHBOARD, file).split("\\").join("/")}:${text.slice(0, index).split("\n").length}`;

/** A cell holding two or more badges (or a mapped one) in a hand-rolled wrapping row. */
function badgeRowsWithoutTagList(file: string, text: string): string[] {
    const found: string[] = [];
    for (const open of text.matchAll(/<td\b[^>]*>/g)) {
        // The name column is the greedy one: badges there sit beside the name.
        if (/\bw-full\b/.test(open[0]) && /\bmax-w-0\b/.test(open[0])) continue;
        const end = text.indexOf("</td>", open.index);
        if (end < 0) continue;
        const cell = text.slice(open.index, end);
        const badges = cell.match(/<Badge\b/g)?.length ?? 0;
        const mapped = /\.map\([^)]*\)\s*=>\s*\(?\s*<Badge\b/.test(cell);
        if ((badges >= 2 || mapped) && /\bflex-wrap\b/.test(cell) && !cell.includes("<TagList")) {
            found.push(where(file, text, open.index));
        }
    }
    return found;
}

/** Renders nothing in the flow: a portal, a provider, or a component that returns null. */
const OUT_OF_FLOW = /Dialog|Sheet|Drawer|Toaster|Modal|Provider|Keeper|Watcher|SeenOnVisit|Script/;

function tagOf(node: ts.Node): string | null {
    if (ts.isJsxElement(node)) return node.openingElement.tagName.getText();
    if (ts.isJsxSelfClosingElement(node)) return node.tagName.getText();
    return null;
}

function blocksIn(fragment: ts.JsxFragment): string[] {
    const blocks: string[] = [];
    for (const child of fragment.children) {
        if (ts.isJsxText(child)) continue;
        let tag: string | null = null;
        if (ts.isJsxExpression(child)) {
            if (!child.expression) continue;
            tag = child.expression.getText().match(/<([A-Za-z][\w.]*)/)?.[1] ?? null;
        } else tag = tagOf(child);
        if (tag && !OUT_OF_FLOW.test(tag)) blocks.push(tag);
    }
    return blocks;
}

function unspacedPageSections(file: string, text: string): string[] {
    if (!text.includes("<PageHeader")) return [];
    const found: string[] = [];
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node) => {
        if (ts.isJsxFragment(node)) {
            const blocks = blocksIn(node);
            if (blocks[0] === "PageHeader" && blocks.length > 2) {
                found.push(`${where(file, text, node.getStart())} ${blocks.join(", ")}`);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

const classTokens = (value: string) => value.split(/\s+/).filter(Boolean);

/** Every literal class string reachable from a className attribute (plain, template or a cn() call). */
function classNameOf(node: ts.JsxOpeningLikeElement): string | null {
    for (const prop of node.attributes.properties) {
        if (!ts.isJsxAttribute(prop) || prop.name.getText() !== "className" || !prop.initializer) continue;
        const parts: string[] = [];
        const collect = (n: ts.Node) => {
            if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) parts.push(n.text);
            else if (ts.isTemplateExpression(n)) {
                parts.push(n.head.text);
                for (const span of n.templateSpans) {
                    collect(span.expression);
                    parts.push(span.literal.text);
                }
            } else ts.forEachChild(n, collect);
        };
        collect(prop.initializer);
        return parts.join(" ");
    }
    return null;
}

const opening = (node: ts.Node) =>
    ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;

/** The elements a row lays out: its JSX children, looking through `{cond && <X/>}` and `{a ? <X/> : <Y/>}`. */
function itemsOf(element: ts.JsxElement): ts.JsxOpeningLikeElement[] {
    const items: ts.JsxOpeningLikeElement[] = [];
    const take = (n: ts.Node) => {
        const open = opening(n);
        if (open) {
            items.push(open);
            return;
        }
        if (ts.isJsxFragment(n)) n.children.forEach(take);
        else if (ts.isJsxExpression(n) || ts.isParenthesizedExpression(n)) n.expression && take(n.expression);
        else if (ts.isBinaryExpression(n)) take(n.right);
        else if (ts.isConditionalExpression(n)) {
            take(n.whenTrue);
            take(n.whenFalse);
        }
    };
    element.children.forEach(take);
    return items;
}

/** A field squeezed beside its button stays one line tall; only text grows into a column. */
const FIELD = /^(input|textarea|select)$|(Input|Select|Textarea|Picker|Combobox|Field)$/;
const ACTION = /^(Button|button|CopyButton|a|Link)$/;

/** True when the item's own flex basis is zero and no min-width or basis gives it a floor. */
function zeroBasis(classes: string[]): boolean {
    if (!classes.includes("flex-1")) return false;
    return !classes.some((c) => /^basis-/.test(c) || /^min-w-(?!0$)/.test(c) || c === "w-full");
}

function holds(node: ts.Node, tags: RegExp): boolean {
    let found = false;
    const visit = (n: ts.Node) => {
        if (found) return;
        const open = opening(n);
        if (open && tags.test(open.tagName.getText())) found = true;
        else ts.forEachChild(n, visit);
    };
    visit(node);
    return found;
}

const elementOf = (item: ts.JsxOpeningLikeElement) => (ts.isJsxOpeningElement(item) ? item.parent : item);

/** Where each wrapping row with a zero-basis text item beside an action starts. */
function squeezedRows(file: string, source: string): number[] {
    const rows: number[] = [];
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const acts = (item: ts.JsxOpeningLikeElement) =>
        ACTION.test(item.tagName.getText()) || holds(elementOf(item), ACTION);
    const visit = (node: ts.Node) => {
        if (ts.isJsxElement(node)) {
            const classes = classTokens(classNameOf(node.openingElement) ?? "");
            if (classes.includes("flex") && classes.includes("flex-wrap") && !classes.includes("flex-col")) {
                const items = itemsOf(node);
                // A self-closing `flex-1` is a spacer pushing the rest to the end, not text.
                const text = items.find((item): item is ts.JsxOpeningElement => {
                    const tag = item.tagName.getText();
                    if (!ts.isJsxOpeningElement(item) || ACTION.test(tag) || holds(item.parent, FIELD)) return false;
                    return zeroBasis(classTokens(classNameOf(item) ?? ""));
                });
                if (text && items.some((item) => item !== text && acts(item))) rows.push(node.getStart());
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(tree);
    return rows;
}

describe("layout guards", () => {
    const files = ROOTS.flatMap((root) => [...sources(root)]).map((file) => ({
        file,
        text: readFileSync(file, "utf8")
    }));

    it("draws every badge cell of a table with TagList", () => {
        expect(files.flatMap(({ file, text }) => badgeRowsWithoutTagList(file, text))).toEqual([]);
    });

    it("spaces the sections a page stacks under its header", () => {
        expect(files.flatMap(({ file, text }) => unspacedPageSections(file, text))).toEqual([]);
    });

    it("gives the text of a wrapping row with buttons a real flex basis", () => {
        expect(
            files.flatMap(({ file, text }) => squeezedRows(file, text).map((at) => where(file, text, at)))
        ).toEqual([]);
    });

    it("catches what it is for", () => {
        const cell = `<tr><td className="px-3"><div className="flex flex-wrap gap-1"><Badge>a</Badge><Badge>b</Badge></div></td></tr>`;
        expect(badgeRowsWithoutTagList("x.tsx", cell)).toHaveLength(1);
        expect(
            badgeRowsWithoutTagList(
                "x.tsx",
                cell.replace(/div className="[^"]*"/, "TagList").replace("</div>", "</TagList>")
            )
        ).toEqual([]);
        const page = `export default function P() { return (<><PageHeader title="t" /><A /><B /></>); }`;
        expect(unspacedPageSections("x.tsx", page)).toHaveLength(1);
        expect(
            unspacedPageSections("x.tsx", page.replace("<A /><B />", "<div><A /><B /></div>"))
        ).toEqual([]);
        const notice = `const N = () => (<div className="flex flex-wrap items-center gap-2"><p className="min-w-0 flex-1 text-xs">t</p><div className="flex gap-2"><Button>a</Button></div></div>);`;
        expect(squeezedRows("x.tsx", notice)).toHaveLength(1);
        expect(squeezedRows("x.tsx", notice.replace("flex-1", "flex-[1_1_16rem]"))).toEqual([]);
        expect(squeezedRows("x.tsx", notice.replace("min-w-0 flex-1", "min-w-48 flex-1"))).toEqual([]);
        // A spacer pushing the buttons to the end, and a field beside its button, are not text.
        expect(squeezedRows("x.tsx", notice.replace(/<p[^]*<\/p>/, `<span className="flex-1" />`))).toEqual([]);
        expect(squeezedRows("x.tsx", notice.replace(">t</p>", "><Input /></p>"))).toEqual([]);
    });
});
