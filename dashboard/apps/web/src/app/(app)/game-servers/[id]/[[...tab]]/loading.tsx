/**
 * Nothing, on purpose: the frame in the layout draws the screen the moment the
 * address changes, so no part of it waits on this route. Its presence is what
 * lets Next prefetch the route down to here, so a click changes the address -
 * and the screen the panel draws from it - without waiting on the server.
 */

export default function Loading() {
    return null;
}
