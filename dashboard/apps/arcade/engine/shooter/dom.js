/** Whether a key event is being typed into a form field, so the game leaves it alone. */
export function isTypingInField(e) {
  return e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT');
}
