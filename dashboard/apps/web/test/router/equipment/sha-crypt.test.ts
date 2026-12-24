/**
 * SHA-512 crypt against the test vectors published with its specification
 * (https://www.akkadia.org/drepper/SHA-crypt.txt).
 */

import { describe, expect, it } from "vitest";
import { newSalt, sha512Crypt } from "@/lib/router/equipment/sha-crypt";

const VECTORS: readonly [string, string, number, string][] = [
    [
        "Hello world!",
        "saltstring",
        5000,
        "$6$saltstring$svn8UoSVapNtMuq1ukKS4tPQd8iKwSMHWjl/O817G3uBnIFNjnQJuesI68u4OTLiBFdcbYEdFCoEOfaS35inz1"
    ],
    [
        "Hello world!",
        "saltstringsaltstring",
        10000,
        "$6$rounds=10000$saltstringsaltst$OW1/O6BYHV6BcXZu8QVeXbDWra3Oeqh0sbHbbMCVNSnCM/UrjmM0Dp8vOuZeHBy/YTBmSK6H9qs/y3RnOaw5v."
    ],
    [
        "we have a short salt string but not a short password",
        "short",
        77777,
        "$6$rounds=77777$short$WuQyW2YR.hBNpjjRhpYD/ifIw05xdfeEyQoMxIXbkvr0gge1a1x3yRULJ5CCaUeOxFmtlcGZelFl5CxtgfiAc0"
    ],
    [
        "a short string",
        "asaltof16chars..",
        123456,
        "$6$rounds=123456$asaltof16chars..$BtCwjqMJGx5hrJhZywWvt0RLE8uZ4oPwcelCjmw2kSYu.Ec6ycULevoBK25fs2xXgMNrCzIMVcgEJAstJeonj1"
    ],
    [
        "the minimum number is still observed",
        "roundstoolow",
        10,
        "$6$rounds=1000$roundstoolow$kUMsbe306n21p9R.FRkW3IGn.S9NPN0x50YhH1xhLsPuWGsUSklZt58jaTfF4ZEQpyUNGc0dqbpBYYBaHHrsX."
    ]
];

describe("sha512Crypt", () => {
    it.each(VECTORS)("matches the published vector for %j", (password, salt, rounds, expected) => {
        expect(sha512Crypt(password, salt, rounds)).toBe(expected);
    });

    it("makes a 16-character salt from the crypt alphabet, different each time", () => {
        const salt = newSalt();
        expect(salt).toMatch(/^[./0-9A-Za-z]{16}$/);
        expect(newSalt()).not.toBe(salt);
    });
});
