/**
 * Pointing a brought service's variables at where things are now.
 *
 * A name is only changed where an address goes: after `://` or the account in
 * one, before a port, in a `host=` pair, or alone in a variable named for a host.
 * `postgres://postgres:x@postgres:5432/postgres` names four different things, and
 * one of them is a server.
 */

export interface Move {
    /** The names it answered to there, for whoever is doing the reading. */
    readonly aliases: readonly string[];
    readonly host: string;
    /** Ports callers used there, and the one that answers here. */
    readonly ports?: Readonly<Record<number, number>>;
    /** Its account there and here, for a database whose account had to change. */
    readonly account?: {
        readonly password: readonly [string | null, string];
        readonly username: readonly [string | null, string];
        readonly database: readonly [string | null, string];
    };
}

const quote = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const HOST_KEY = /(^|_)(HOSTS?|HOSTNAME|SERVERS?|ADDR|ADDRESS|ENDPOINT|URL|URI|BROKERS?|UPSTREAM|BACKEND)$/i;
const DATABASE_KEY = /(^|_)(DB|DATABASE|DBNAME|DB_NAME|DATABASE_NAME)$/i;
const USER_KEY = /(^|_)(USER|USERNAME|DB_USER)$/i;

/** A name nobody would write meaning anything else: the ids platforms give. */
const distinctive = (alias: string): boolean => alias.length >= 14 && /\d/.test(alias);

/** What an address without a port means by its scheme. */
const DEFAULT_PORTS: Readonly<Record<string, number>> = { http: 80, https: 443, ws: 80, wss: 443 };

function rewireOne(key: string, value: string, move: Move): { value: string; touched: boolean } {
    let touched = false;
    let out = value;
    const portHere = (port: string | undefined): string => {
        const here = port ? move.ports?.[Number(port)] : undefined;
        return port ? `:${here ?? port}` : "";
    };
    for (const alias of [...move.aliases].sort((a, b) => b.length - a.length)) {
        const name = quote(alias);
        const end = "(?=[/?#,;\\s)\"'\\]}]|$)";
        // scheme://[account@]name[:port], and the ones after a comma in a list.
        out = out.replace(
            new RegExp(`(\\b([a-z][a-z0-9+.-]*):\\/\\/(?:[^\\s/@,]*@)?)${name}(?::(\\d+))?${end}`, "gi"),
            (_all, before: string, scheme: string, port: string | undefined) => {
                touched = true;
                const usual = DEFAULT_PORTS[scheme.toLowerCase()];
                const here = !port && usual ? move.ports?.[usual] : undefined;
                return `${before}${move.host}${here && here !== usual ? `:${here}` : portHere(port)}`;
            }
        );
        // name:port wherever it stands on its own: a list, `tcp(name:3306)`.
        out = out.replace(
            new RegExp(`(^|[\\s,;(@=\"'\\[])${name}:(\\d+)${end}`, "gi"),
            (_all, before: string, port: string) => {
                touched = true;
                return `${before}${move.host}${portHere(port)}`;
            }
        );
        out = out.replace(
            new RegExp(`(\\b(?:host|hostaddr|server|data source|address)\\s*=\\s*)${name}(?=[;,\\s\"']|$)`, "gi"),
            (_all, before: string) => {
                touched = true;
                return `${before}${move.host}`;
            }
        );
        if (out.toLowerCase() === alias.toLowerCase() && (HOST_KEY.test(key) || distinctive(alias))) {
            touched = true;
            out = move.host;
        }
    }
    return { value: out, touched };
}

/** The variables of one service, with every server in `moves` where it is now. */
export function rewire<T extends { readonly key: string; readonly value: string }>(
    variables: readonly T[],
    moves: readonly Move[]
): T[] {
    let out = [...variables];
    for (const move of moves) {
        let reaches = false;
        const pointed = out.map((variable) => {
            const { value, touched } = rewireOne(variable.key, variable.value, move);
            reaches ||= touched;
            return value === variable.value ? variable : { ...variable, value };
        });
        out = pointed;
        if (!reaches || !move.account) continue;
        const { password, username, database } = move.account;
        const here = quote(move.host);
        out = out.map((variable) => {
            let { value } = variable;
            const [oldPassword, newPassword] = password;
            // Only in a service that talks to this database, so another thing with
            // the same password there keeps its own.
            if (oldPassword && oldPassword !== newPassword) {
                if (value === oldPassword) value = newPassword;
                else
                    for (const form of new Set([encodeURIComponent(oldPassword), oldPassword]))
                        value = value.replace(
                            new RegExp(`(:)${quote(form)}(@(?:tcp\\()?${here}\\b)`, "g"),
                            (_all, before: string, after: string) => `${before}${encodeURIComponent(newPassword)}${after}`
                        );
            }
            const [oldUser, newUser] = username;
            if (oldUser && oldUser !== newUser) {
                if (value === oldUser && USER_KEY.test(variable.key)) value = newUser;
                value = value.replace(
                    new RegExp(`(:\\/\\/|^)${quote(encodeURIComponent(oldUser))}(:[^@\\s/]*@(?:tcp\\()?${here}\\b)`, "g"),
                    (_all, before: string, after: string) => `${before}${newUser}${after}`
                );
            }
            const [oldName, newName] = database;
            if (oldName && oldName !== newName) {
                if (value === oldName && DATABASE_KEY.test(variable.key)) value = newName;
                value = value.replace(
                    new RegExp(`(${here}(?::\\d+)?\\)?\\/)${quote(encodeURIComponent(oldName))}(?=[?\\s\"']|$)`, "g"),
                    (_all, before: string) => `${before}${newName}`
                );
            }
            return value === variable.value ? variable : { ...variable, value };
        });
    }
    return out;
}
