/**
 * Glob patterns as regular expressions, for Glob, the search without
 * ripgrep and path-scoped rules. Pure and server-free.
 */

/** A glob as a regular expression over forward-slash relative paths. */
export function globToRegExp(glob: string): RegExp {
    let out = "";
    let depth = 0;
    for (let index = 0; index < glob.length; index++) {
        const char = glob[index]!;
        if (char === "*") {
            if (glob[index + 1] === "*") {
                const slash = glob[index + 2] === "/";
                out += slash ? "(?:.*/)?" : ".*";
                index += slash ? 2 : 1;
            } else out += "[^/]*";
        } else if (char === "?") out += "[^/]";
        else if (char === "{") {
            depth++;
            out += "(?:";
        } else if (char === "}" && depth > 0) {
            depth--;
            out += ")";
        } else if (char === "," && depth > 0) out += "|";
        else if (char === "[") {
            const close = glob.indexOf("]", index + 1);
            if (close > index) {
                const body = glob.slice(index + 1, close).replace(/^!/, "^").replace(/\\/g, "\\\\");
                out += `[${body}]`;
                index = close;
            } else out += "\\[";
        } else out += /[.+^$()|\\]/.test(char) ? `\\${char}` : char;
    }
    return new RegExp(`^${out}$`);
}
