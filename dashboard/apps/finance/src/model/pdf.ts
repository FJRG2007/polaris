/**
 * A printable report as a PDF, with no library: A4 pages of lines in the
 * standard Helvetica (text) and Courier (amounts, right-aligned), which every
 * reader has, so nothing is embedded. Text is written in WinAnsi, which holds
 * Western European letters and the euro sign; a character outside it prints
 * as "?". Long text is cut to the line with an ellipsis. Pages break on their
 * own and are numbered. Client-safe.
 */

export interface PdfLine {
    readonly text: string;
    /** Right-aligned at the right margin, in a fixed-width face. */
    readonly amount?: string;
    readonly size?: number;
    readonly bold?: boolean;
    /** Muted grey, for hints and footers. */
    readonly muted?: boolean;
    /** Extra space above, in points. */
    readonly gap?: number;
}

const PAGE = { width: 595, height: 842, margin: 50 } as const;
const BODY = 10;

/** WinAnsi code points above Latin-1's that a report is likely to use. */
const WIN_ANSI: Record<string, number> = { "€": 0x80, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97 };

/** `text` as WinAnsi bytes. */
export function winAnsi(text: string): number[] {
    const out: number[] = [];
    for (const char of text.normalize("NFC")) {
        const code = char.codePointAt(0)!;
        if (WIN_ANSI[char] !== undefined) out.push(WIN_ANSI[char]!);
        else if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) out.push(code);
        else if (code === 0x202f || code === 0x2009) out.push(0x20);
        else out.push(0x3f);
    }
    return out;
}

/** A PDF literal string of WinAnsi bytes, escaped so it is plain ASCII. */
export function pdfString(text: string): string {
    let out = "(";
    for (const byte of winAnsi(text)) {
        if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out += `\\${String.fromCharCode(byte)}`;
        else if (byte < 0x20 || byte > 0x7e) out += `\\${byte.toString(8).padStart(3, "0")}`;
        else out += String.fromCharCode(byte);
    }
    return `${out})`;
}

/** Helvetica's average advance is about half the size; Courier's is exactly 0.6. */
const textWidth = (text: string, size: number, bold: boolean) => [...text].length * size * (bold ? 0.56 : 0.52);
const monoWidth = (text: string, size: number) => [...text].length * size * 0.6;

function fit(text: string, size: number, bold: boolean, room: number): string {
    if (textWidth(text, size, bold) <= room) return text;
    const chars = [...text];
    while (chars.length > 1 && textWidth(`${chars.join("")}…`, size, bold) > room) chars.pop();
    return `${chars.join("").trimEnd()}…`;
}

/** The pages' content streams: each a list of drawing operators. */
export function layout(lines: readonly PdfLine[], footer: (page: number, pages: number) => string): string[] {
    const usable = PAGE.width - PAGE.margin * 2;
    const pages: string[][] = [[]];
    let y = PAGE.height - PAGE.margin;
    for (const line of lines) {
        const size = line.size ?? BODY;
        const lead = size * 1.45 + (line.gap ?? 0);
        if (y - lead < PAGE.margin + 20) {
            pages.push([]);
            y = PAGE.height - PAGE.margin;
        }
        y -= lead;
        const ops = pages.at(-1)!;
        const grey = line.muted ? "0.45 g" : "0 g";
        const amountRoom = line.amount ? monoWidth(line.amount, size) + 12 : 0;
        const text = fit(line.text, size, Boolean(line.bold), usable - amountRoom);
        ops.push(`BT ${grey} /${line.bold ? "F2" : "F1"} ${size} Tf ${PAGE.margin} ${y.toFixed(1)} Td ${pdfString(text)} Tj ET`);
        if (line.amount) ops.push(`BT ${grey} /F3 ${size} Tf ${(PAGE.width - PAGE.margin - monoWidth(line.amount, size)).toFixed(1)} ${y.toFixed(1)} Td ${pdfString(line.amount)} Tj ET`);
    }
    return pages.map((ops, index) => [...ops, `BT 0.45 g /F1 8 Tf ${PAGE.margin} ${PAGE.margin - 10} Td ${pdfString(footer(index + 1, pages.length))} Tj ET`].join("\n"));
}

/** The whole document. Every byte is ASCII, so string length is byte length. */
export function buildPdf(lines: readonly PdfLine[], options: { title: string; footer: (page: number, pages: number) => string }): Uint8Array {
    const streams = layout(lines, options.footer);
    const objects: string[] = [];
    const fontIds = [3, 4, 5];
    const firstPage = 6;
    const kids = streams.map((_, index) => `${firstPage + index * 2} 0 R`).join(" ");
    objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${streams.length} >>`;
    objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
    objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
    objects[5] = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>";
    streams.forEach((stream, index) => {
        const id = firstPage + index * 2;
        objects[id] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F1 ${fontIds[0]} 0 R /F2 ${fontIds[1]} 0 R /F3 ${fontIds[2]} 0 R >> >> /Contents ${id + 1} 0 R >>`;
        objects[id + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    });
    const info = objects.length;
    objects[info] = `<< /Title ${pdfString(options.title)} /Producer (Polaris Finance) >>`;
    let body = "%PDF-1.4\n";
    const offsets: number[] = [];
    for (let id = 1; id < objects.length; id++) {
        offsets[id] = body.length;
        body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
    }
    const xref = body.length;
    body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    for (let id = 1; id < objects.length; id++) body += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
    body += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const bytes = new Uint8Array(body.length);
    for (let index = 0; index < body.length; index++) bytes[index] = body.charCodeAt(index);
    return bytes;
}
