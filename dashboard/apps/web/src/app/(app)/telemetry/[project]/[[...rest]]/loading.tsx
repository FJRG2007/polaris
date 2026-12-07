/**
 * Nothing, on purpose: the project's layout draws the section the moment the
 * address changes, so there is no part of the screen waiting on this page.
 *
 * Its presence is what matters. Next prefetches a dynamic route only down to
 * the first loading boundary under the shared layout; with none, the prefetch
 * carries no tree and a click waits on the server before the address - and so
 * the section the layout draws from it - can change. With this one the click
 * moves at once.
 */

export default function Loading() {
    return null;
}
