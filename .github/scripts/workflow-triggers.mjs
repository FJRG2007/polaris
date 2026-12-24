/** Reads a workflow's path filters the way GitHub does. */

/** A GitHub filter pattern as a regular expression over a whole path. */
export function patternToRegExp(pattern) {
    let out = "";
    for (let i = 0; i < pattern.length; i++) {
        const char = pattern[i];
        if (char === "*" && pattern[i + 1] === "*") {
            if (pattern[i + 2] === "/") {
                out += "(?:.*/)?";
                i += 2;
            } else {
                out += ".*";
                i += 1;
            }
        } else if (char === "*") {
            out += "[^/]*";
        } else if (char === "?") {
            out += "[^/]";
        } else if (char === "[") {
            const end = pattern.indexOf("]", i);
            out += pattern.slice(i, end + 1);
            i = end;
        } else {
            out += char.replace(/[.+^${}()|\\]/g, "\\$&");
        }
    }
    return new RegExp(`^${out}$`);
}

/** Whether a changed file starts a trigger with these `paths`. */
export function triggers(paths, file) {
    let hit = false;
    for (const raw of paths) {
        const exclude = raw.startsWith("!");
        if (patternToRegExp(exclude ? raw.slice(1) : raw).test(file)) hit = !exclude;
    }
    return hit;
}

/** The push and pull_request triggers of a workflow, with their filters. */
export function readTriggers(source) {
    const lines = source.split("\n");
    const start = lines.findIndex((line) => /^on:\s*$/.test(line));
    if (start < 0) return [];
    const found = [];
    let current = null;
    let list = null;
    for (const line of lines.slice(start + 1)) {
        if (/^\S/.test(line)) break;
        const event = /^ {2}([a-z_]+):/.exec(line);
        if (event) {
            current = { event: event[1], keys: {} };
            found.push(current);
            list = null;
            continue;
        }
        const key = /^ {4}([a-z-]+):\s*(.*)$/.exec(line);
        if (key && current) {
            const inline = /^\[(.*)\]$/.exec(key[2].trim());
            list = inline ? inline[1].split(",").map((item) => unquote(item)) : [];
            current.keys[key[1]] = list;
            continue;
        }
        const item = /^ {6}- (.+)$/.exec(line);
        if (item && list) list.push(unquote(item[1]));
    }
    return found.filter((entry) => entry.event === "push" || entry.event === "pull_request");
}

function unquote(text) {
    return text.trim().replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "");
}
