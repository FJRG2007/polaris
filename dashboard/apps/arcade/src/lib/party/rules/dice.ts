/** Six-sided dice. The source of randomness is the caller's: the server rolls
 *  with a cryptographic one, so no screen ever decides what a die shows. */

export const DIE_FACES = 6;

export function rollDice(count: number, random: () => number): number[] {
    return Array.from({ length: count }, () => 1 + Math.floor(random() * DIE_FACES));
}
