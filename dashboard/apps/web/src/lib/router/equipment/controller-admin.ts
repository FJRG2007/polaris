/**
 * Polaris's own administrator on the controller it runs. Polaris owns the
 * controller's database, so when the account cannot sign in - somebody finished
 * the application's setup wizard by hand, or the account was deleted or its
 * password changed - the account is written into the database directly: an
 * `admin` document with a SHA-512 crypt hash in `x_shadow`, and one `privilege`
 * document per site granting the admin role. The shapes are the ones the
 * community recovery guides write:
 * https://gist.github.com/AmazingTurtle/e8a68a0cbe501bae15343aacbf42a1d8
 * https://gist.github.com/hmphu/d06a9389f3e362a6dac67c7110fdd534
 *
 * Only the administrator named `username` is ever written; any other account is
 * left as it is. The database root password is read by the shell inside the
 * database container from its own environment, so it never travels in a command;
 * the script is one fixed argument and the values in it are JSON literals.
 * Server-only.
 */

import { newSalt, sha512Crypt } from "./sha-crypt";
import { DATABASE_NAME, DATABASE_SERVICE } from "./controller";

/** What the script prints once the account and its privileges are in place. */
export const ADMIN_DONE = "POLARIS_ADMIN_DONE";
/** What it prints when the database holds no site yet, so there is nothing to grant. */
export const ADMIN_NO_SITE = "POLARIS_ADMIN_NO_SITE";

/** Runs a command in a container: the host daemon's `runIn`, swapped in tests. */
export type RunIn = (
    container: string,
    argv: readonly string[]
) => Promise<{ readonly code: number; readonly output: string }>;

/** The mongosh script: creates or repairs the one administrator, idempotently. */
export function adminScript(input: {
    readonly username: string;
    readonly email: string;
    readonly hash: string;
}): string {
    return [
        `const name = ${JSON.stringify(input.username)};`,
        `const sites = db.site.find({}, { _id: 1 }).toArray();`,
        `if (sites.length === 0) { print(${JSON.stringify(ADMIN_NO_SITE)}); quit(0); }`,
        "const found = db.admin.findOne({ name: name });",
        "let id;",
        "if (found) {",
        `    db.admin.updateOne({ _id: found._id }, { $set: { x_shadow: ${JSON.stringify(input.hash)} } });`,
        "    id = found._id;",
        "} else {",
        "    id = db.admin.insertOne({",
        "        name: name,",
        `        email: ${JSON.stringify(input.email)},`,
        `        x_shadow: ${JSON.stringify(input.hash)},`,
        "        last_site_name: \"default\",",
        "        time_created: NumberLong(Math.floor(Date.now() / 1000))",
        "    }).insertedId;",
        "}",
        "for (const site of sites) {",
        "    db.privilege.updateOne(",
        "        { admin_id: id.toString(), site_id: site._id.toString() },",
        "        { $set: { role: \"admin\", permissions: [] } },",
        "        { upsert: true }",
        "    );",
        "}",
        `print(${JSON.stringify(ADMIN_DONE)});`,
        ""
    ].join("\n");
}

/** The argument vector: no shell sees the script, and the password is only the
 *  container's own environment variable. */
export function adminCommand(script: string): string[] {
    return [
        "sh",
        "-c",
        `exec mongosh --quiet --norc -u root -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin ${DATABASE_NAME} --eval "$1"`,
        "sh",
        script
    ];
}

/**
 * Makes sure the administrator `username` exists with `password` and the admin
 * role on every site. False when it could not be done (no daemon, no database
 * yet, no site yet); never throws.
 */
export async function ensureServiceAdmin(
    input: { readonly username: string; readonly password: string; readonly email: string },
    run: RunIn
): Promise<boolean> {
    try {
        const script = adminScript({
            username: input.username,
            email: input.email,
            hash: sha512Crypt(input.password, newSalt())
        });
        const result = await run(DATABASE_SERVICE, adminCommand(script));
        return result.code === 0 && result.output.includes(ADMIN_DONE);
    } catch (error) {
        console.error("polaris: the UniFi controller's own administrator could not be written:", error);
        return false;
    }
}
