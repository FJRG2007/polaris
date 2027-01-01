/**
 * A file's bytes as text with its headings marked, for `chunk.ts`. PDF through
 * the reader Documents uses, Office packages through JSZip, workbooks through
 * SheetJS. Server-only.
 */

import JSZip from "jszip";
import * as XLSX from "xlsx";
import { pdfTextLayer } from "@/lib/documents/pages";
import { decodeEntities, readableText } from "@/lib/polar/web";

/** The most text one file gives. */
export const FILE_TEXT_MOST = 2_000_000;

const PLAIN = new Set(
    (
        "txt md markdown mdx json yaml yml toml ini conf xml svg log tex rst sql sh ps1 py js jsx ts tsx " +
        "mjs cjs java kt c h cpp hpp cs go rs rb php swift scala lua r dart vue svelte css scss less " +
        "env.example dockerfile makefile gradle proto graphql"
    ).split(" ")
);

export function extensionOf(name: string): string {
    const base = name.toLowerCase().split("/").pop() ?? "";
    const dot = base.lastIndexOf(".");
    return dot > 0 ? base.slice(dot + 1) : base;
}

export function readable(name: string): boolean {
    const extension = extensionOf(name);
    return PLAIN.has(extension) || ["pdf", "docx", "xlsx", "xls", "ods", "pptx", "csv", "tsv", "html", "htm"].includes(extension);
}

function xmlText(xml: string, run: RegExp): string {
    return decodeEntities([...xml.matchAll(run)].map((match) => match[1] ?? "").join(""));
}

async function docx(bytes: Uint8Array): Promise<string> {
    const zip = await JSZip.loadAsync(bytes);
    const xml = (await zip.file("word/document.xml")?.async("string")) ?? "";
    return xml
        .split("</w:p>")
        .map((paragraph) => {
            const text = xmlText(paragraph, /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g).trim();
            const level = /<w:pStyle w:val="(?:Heading|Ttulo|Titulo)(\d)"/.exec(paragraph)?.[1];
            return text && level ? `${"#".repeat(Math.min(Number(level), 6))} ${text}` : text;
        })
        .filter(Boolean)
        .join("\n\n");
}

async function pptx(bytes: Uint8Array): Promise<string> {
    const zip = await JSZip.loadAsync(bytes);
    const number = (path: string) => Number(/slide(\d+)\.xml$/.exec(path)?.[1] ?? 0);
    const slides = Object.keys(zip.files)
        .filter((path) => /^ppt\/slides\/slide\d+\.xml$/.test(path))
        .sort((a, b) => number(a) - number(b));
    const out: string[] = [];
    for (const path of slides) {
        const xml = await zip.files[path]!.async("string");
        const text = xml
            .split("</a:p>")
            .map((paragraph) => xmlText(paragraph, /<a:t>([^<]*)<\/a:t>/g).trim())
            .filter(Boolean)
            .join("\n");
        if (text) out.push(`# ${number(path)}\n\n${text}`);
    }
    return out.join("\n\n");
}

/** Rows as "column: value", one paragraph a row. */
export function rowsText(columns: readonly string[], rows: readonly (readonly unknown[])[]): string {
    return rows
        .map((row) =>
            columns
                .map((column, index) => {
                    const value = row[index];
                    if (value === null || value === undefined || value === "") return "";
                    const text = typeof value === "object" ? JSON.stringify(value) : String(value);
                    return `${column}: ${text.slice(0, 2000)}`;
                })
                .filter(Boolean)
                .join("\n")
        )
        .filter(Boolean)
        .join("\n\n");
}

function workbook(bytes: Uint8Array, text: boolean): string {
    const book = text
        ? XLSX.read(new TextDecoder().decode(bytes), { type: "string", raw: true })
        : XLSX.read(bytes, { type: "array" });
    return book.SheetNames.map((name) => {
        const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name]!, { header: 1, blankrows: false });
        const [head = [], ...body] = rows;
        const content = rowsText(head.map((cell) => String(cell ?? "")), body);
        return content && book.SheetNames.length > 1 ? ["# " + name, content].join("\n\n") : content;
    })
        .filter(Boolean)
        .join("\n\n");
}

/** The file's text, or null for a kind that cannot be read here. */
export async function fileText(name: string, bytes: Uint8Array): Promise<string | null> {
    if (!readable(name)) return null;
    const extension = extensionOf(name);
    let text: string;
    if (extension === "pdf") text = await pdfTextLayer(bytes);
    else if (extension === "docx") text = await docx(bytes);
    else if (extension === "pptx") text = await pptx(bytes);
    else if (["xlsx", "xls", "ods"].includes(extension)) text = workbook(bytes, false);
    else if (extension === "csv" || extension === "tsv") text = workbook(bytes, true);
    else if (extension === "html" || extension === "htm") text = readableText(new TextDecoder().decode(bytes)).text;
    else text = new TextDecoder().decode(bytes);
    return text.replace(/\u0000/g, "").trim().slice(0, FILE_TEXT_MOST);
}
