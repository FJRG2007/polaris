/**
 * Blank the things a build log is known to carry in the clear. Assignments named
 * like a credential, the userinfo in a URL, and bare addresses - the last because
 * a connection string prints the operator's own database user.
 *
 * Deliberately not a filter on anything that merely looks random: image digests
 * and layer ids are the most useful lines in a Docker log, and blanking those to
 * chase a hypothetical secret would leave a report nobody can act on.
 */
export function redactSecrets(text: string): string {
    return (
        text
            // Matched as a whole name and then tested, rather than as one pattern with
            // the interesting words buried between two open-ended runs: that shape
            // backtracks catastrophically on a long unbroken token, which a build log
            // produces routinely. The length bound keeps the worst case linear.
            .replace(/\b[A-Za-z0-9_]{1,64}\s*=\s*\S+/g, (match) => {
                const name = match.slice(0, match.indexOf("=")).trim();
                return /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH/i.test(name) ? `${name}=[redacted]` : match;
            })
            .replace(/([a-z][a-z0-9+.-]{0,32}:\/\/)[^/\s:@]{1,256}:[^/\s@]{1,256}@/gi, "$1[redacted]@")
            .replace(/\b[\w.+-]{1,64}@[\w-]{1,64}\.[\w.-]{1,64}\b/g, "[redacted]")
    );
}
