/**
 * Notes read out of a memory file another setup kept (a Markdown or text file):
 * one note per heading, or the whole file as one where it has none. The text is
 * data the person reads before it is saved; each note is still held to the
 * note rules, and one that looks like a secret is refused on save. Pure.
 */

import { NOTE_BODY_MAX, NOTE_NAME_MAX, NOTES_MAX } from "./shared";

export const IMPORT_FILE_MAX_BYTES = 256 * 1024;

export interface ImportedNote {
    readonly name: string;
    readonly body: string;
}

const HEADING = /^#{1,3}\s+(.+?)\s*#*$/;

export function notesFromFile(fileName: string, text: string): ImportedNote[] {
    const fallback = fileName.replace(/\.[^.]*$/, "") || "notes";
    const sections: { name: string; lines: string[] }[] = [{ name: fallback, lines: [] }];
    let fenced = false;
    for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
        if (line.startsWith("```")) fenced = !fenced;
        const heading = fenced ? null : HEADING.exec(line);
        if (heading) sections.push({ name: heading[1]!, lines: [] });
        else sections.at(-1)!.lines.push(line);
    }
    const notes = new Map<string, string>();
    for (const section of sections) {
        const body = section.lines.join("\n").trim();
        if (!body) continue;
        const name = section.name.slice(0, NOTE_NAME_MAX).trim() || fallback;
        const joined = notes.has(name) ? `${notes.get(name)}\n\n${body}` : body;
        notes.set(name, joined.slice(0, NOTE_BODY_MAX));
    }
    return [...notes].slice(0, NOTES_MAX).map(([name, body]) => ({ name, body }));
}
