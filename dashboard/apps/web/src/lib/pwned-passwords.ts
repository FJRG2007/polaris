/** Whether a password is already public. The check itself is shared with the edge guard,
 *  which asks the same question about sign-ins to a protected site. */
export {
    breachCountFrom,
    passwordBreachCount,
    passwordIsBreached,
    pwnedRange
} from "@polaris/core";
