/**
 * A ticket printed as a page, for a printer reached through the operating
 * system rather than by its command language: the browser's print dialog
 * (any printer the till has installed, AirPrint on an iPad), or the desktop
 * app sending it to an installed printer's driver.
 *
 * The job carries the laid-out document, not bytes: the device that prints it
 * turns it into HTML (`renderPage`) sized for the roll, with the same columns
 * the thermal encoder would use, so a page ticket reads like a thermal one.
 * Cut, drawer and buzzer have no meaning on a page and are dropped; the driver
 * cuts at the end of the job when it is set to.
 */

import { z } from "zod";
import * as qr from "../qr.js";
import * as doc from "./document.js";
import * as escpos from "./escpos.js";
import * as profiles from "./profile.js";

const PAGE_BLOCKS = ["text", "row", "rule", "feed", "qr", "image"] as const;

export const pageJobSchema = z
    .object({
        kind: z.literal("page"),
        paper: z.enum(profiles.PAPER_WIDTHS),
        columns: z.number().int().min(16).max(64),
        blocks: z.array(doc.printBlockSchema).max(1000)
    })
    .strict();

export type PageJob = z.infer<typeof pageJobSchema>;

/** Printable width of each roll in millimeters: what the head reaches, not the paper. */
export const PRINT_MM: Readonly<Record<profiles.PaperWidth, number>> = { "58": 48, "76": 64, "80": 72 };

export function pageJob(document: doc.PrintDocument, profile: profiles.PrinterProfile): PageJob {
    const blocks = document.blocks.filter((block) => (PAGE_BLOCKS as readonly string[]).includes(block.type));
    return { kind: "page", paper: profile.paper, columns: profiles.columnsOf(profile), blocks };
}

export function encodePageJob(document: doc.PrintDocument, profile: profiles.PrinterProfile): Uint8Array {
    return new TextEncoder().encode(JSON.stringify(pageJob(document, profile)));
}

/** A page job read back from its bytes; null when they are not one. */
export function decodePageJob(bytes: Uint8Array): PageJob | null {
    try {
        const parsed = pageJobSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** A row-major 1-bit image as one SVG path, a rectangle per run of black dots. */
export function imageSvg(block: Extract<doc.PrintBlock, { type: "image" }>): string {
    const bytesWide = block.width / 8;
    const data = escpos.decodeBits(block.bits);
    let path = "";
    for (let y = 0; y < block.height; y++) {
        let x = 0;
        while (x < block.width) {
            const on = (x2: number) => ((data[y * bytesWide + (x2 >> 3)] ?? 0) >> (7 - (x2 & 7))) & 1;
            if (!on(x)) {
                x++;
                continue;
            }
            let end = x;
            while (end < block.width && on(end)) end++;
            path += `M${x} ${y}h${end - x}v1h${x - end}z`;
            x = end;
        }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${block.width} ${block.height}" width="${block.width / 8}mm" shape-rendering="crispEdges"><path d="${path}"/></svg>`;
}

function qrSvg(data: string): string {
    const modules = qr.encodeQr(data);
    if (!modules) return `<div>${escapeHtml(data)}</div>`;
    const { path, size } = qr.qrSvgPath(modules);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="32mm" shape-rendering="crispEdges"><path d="${path}"/></svg>`;
}

const SCALE: Record<string, string> = { tall: "scale(1,2)", wide: "scale(2,1)", large: "scale(2,2)" };

function textLines(block: escpos.TextBlock, columns: number): string {
    const style = escpos.styleOf(block);
    const classes = ["l", style.bold ? "b" : "", style.underline ? "u" : "", style.invert ? "i" : ""].filter(Boolean).join(" ");
    const scale = style.size ? SCALE[style.size] : undefined;
    // The page has every character, so the widest single-byte page only decides the layout's measure.
    return escpos
        .blockLines(block, columns, "cp1252")
        .map((line) => {
            const text = escapeHtml(line) || "&nbsp;";
            if (!scale) return `<div class="${classes}">${text}</div>`;
            const tall = style.size === "tall" || style.size === "large";
            return `<div class="${classes}"${tall ? ' style="height:2.4em"' : ""}><span style="display:inline-block;transform:${scale};transform-origin:0 0">${text}</span></div>`;
        })
        .join("");
}

/**
 * The ticket as an HTML fragment and the CSS that sizes it to the roll. Every
 * text is escaped, so nothing a ticket carries can become markup.
 */
export function renderPage(job: PageJob): { html: string; css: string } {
    const mm = PRINT_MM[job.paper];
    // A monospace character is about 0.6em wide; the font fills the printable width at this many columns.
    const fontMm = (mm / job.columns / 0.6).toFixed(3);
    const parts: string[] = [];
    for (const block of job.blocks) {
        if (block.type === "text" || block.type === "row" || block.type === "rule") parts.push(textLines(block, job.columns));
        else if (block.type === "feed") parts.push(`<div style="height:${(block.lines * 1.2).toFixed(1)}em"></div>`);
        else if (block.type === "qr") parts.push(`<div class="c">${qrSvg(block.data)}</div>`);
        else if (block.type === "image") parts.push(`<div class="${block.align === "left" ? "" : block.align === "right" ? "r" : "c"}">${imageSvg(block)}</div>`);
    }
    const css = [
        "@page{margin:0}",
        `.polaris-ticket{width:${mm}mm;margin:0 auto;padding:2mm 0 4mm;color:#000;background:#fff;font-family:"Courier New",Courier,monospace;font-size:${fontMm}mm;line-height:1.2}`,
        ".polaris-ticket .l{white-space:pre;overflow:hidden}",
        ".polaris-ticket .b{font-weight:700}",
        ".polaris-ticket .u{text-decoration:underline}",
        ".polaris-ticket .i{background:#000;color:#fff}",
        ".polaris-ticket .c{text-align:center}",
        ".polaris-ticket .r{text-align:right}",
        ".polaris-ticket svg{fill:#000}"
    ].join("");
    return { html: `<div class="polaris-ticket">${parts.join("")}</div>`, css };
}

/** A whole HTML document for the ticket, for a driver printed to without a dialog. */
export function renderPageDocument(job: PageJob, title: string): string {
    const { html, css } = renderPage(job);
    return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>html,body{margin:0;background:#fff}${css}</style></head><body>${html}</body></html>`;
}
