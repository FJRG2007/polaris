/** Why an access rule could not be written. Worded for the reader where it is
 *  shown: see `sharingRefusal`. */
export type DriveGrantProblem =
    "noAction" | "noPrincipal" | "principalGone" | "noteTooLong" | "alreadyYours";

export class DriveGrantRefused extends Error {
    constructor(readonly problem: DriveGrantProblem) {
        super(`drive grant refused: ${problem}`);
        this.name = "DriveGrantRefused";
    }
}
