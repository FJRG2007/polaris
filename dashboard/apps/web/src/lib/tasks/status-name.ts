/** How two status names in a space are compared: the same words, whatever the
 *  case or the spaces around them. The dialog and the server both refuse a
 *  second status by this key, so they cannot disagree about what a duplicate is. */
export function statusNameKey(name: string): string {
    return name.trim().toLocaleLowerCase();
}
