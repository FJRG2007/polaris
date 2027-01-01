/**
 * Finding where a name is defined and used, by text: a search of the checkout,
 * and the lines that look like a definition picked out of it. Not a language
 * server, and the screen says so.
 */

export interface Place {
    path: string;
    line: number;
}

const KEYWORDS =
    "function\\*?|class|interface|type|enum|const|let|var|def|fn|func|struct|trait|impl|module|namespace|macro_rules!";

/** Whether `text` looks like the line that introduces `word`. */
export function definesWord(text: string, word: string): boolean {
    const name = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const end = "(?![\\w$])";
    return [
        // `function name`, `class name`, `const name`, and Go's `func (r T) name`.
        `(?:^|[^\\w$.])(?:${KEYWORDS})\\s+(?:\\([^)]*\\)\\s*)?${name}${end}`,
        // A method or a function written without a keyword, opening its body.
        `^\\s*(?:(?:public|private|protected|static|async|override|get|set|export)\\s+)*${name}\\s*(?:<[^>]*>)?\\([^)]*\\)\\s*(?::[^={]+)?\\{`,
        // A shell or Makefile definition.
        `^${name}\\s*(?:\\(\\)|:=)`
    ].some((pattern) => new RegExp(pattern).test(text));
}

export interface Trail {
    back: Place[];
    forward: Place[];
}

const MOST = 50;

/** Leaving `from` for somewhere else: what is ahead is forgotten. */
export function jumped(trail: Trail, from: Place): Trail {
    return { back: [...trail.back, from].slice(-MOST), forward: [] };
}

/** One step back or on, leaving `from` to come back to; null at the end. */
export function stepped(
    trail: Trail,
    from: Place,
    to: "back" | "forward"
): { trail: Trail; place: Place } | null {
    const other = to === "back" ? "forward" : "back";
    const place = trail[to].at(-1);
    if (!place) return null;
    return {
        place,
        trail: { ...trail, [to]: trail[to].slice(0, -1), [other]: [...trail[other], from] }
    };
}
