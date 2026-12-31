// What the player can do about vehicles right now, and doing it: get into the one within reach, or out of the one
// being driven. The prompt on screen and the keys both ask here, so they never disagree.

const VERB = { car: 'drive', bike: 'ride', heli: 'fly' };

/**
 * @param {import('../player/controllers.js').PlayerController} controller
 * @returns {null | { type: 'enter', verb: 'drive'|'ride'|'fly'|'take', target: object } |
 *   { type: 'exit', blocked: null|'fast'|'airborne' }}
 */
export function interaction(controller) {
  if (controller.boarding?.active) return null;
  if (controller.activeMode !== 'person') return { type: 'exit', blocked: controller.exitBlocked() };
  const target = controller.fleet.find(controller.entities.person.position);
  if (!target) return null;
  return { type: 'enter', verb: target.traffic ? 'take' : VERB[target.kind], target };
}

/**
 * Does it. Returns what was done or refused (an exit with `blocked`), or null when there was nothing to do.
 * @param {import('../player/controllers.js').PlayerController} controller
 */
export function interact(controller) {
  const action = interaction(controller);
  if (!action) return null;
  if (action.type === 'exit') {
    if (!action.blocked) controller.setMode('person', { follow: true, board: true });
    return action;
  }
  const { target } = action;
  if (target.traffic) controller.driverFlees(target.traffic);
  controller.fleet.take(target);
  controller.setMode(target.mode, { follow: true, board: true });
  return action;
}

/**
 * A key press: E (the bound interact key) both ways, F (the bound exit key) out only.
 * @param {string} code  the canonical code (keybindings.js)
 * @param {boolean} blocked  a map or another screen owns the keys
 * @param {(action: object) => void} [done]
 * @returns {boolean} whether the press was about vehicles
 */
export function handleInteractKey(code, e, controller, blocked, done = () => {}) {
  if (code !== 'KeyE' && code !== 'KeyF') return false;
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || blocked) return true;
  if (code === 'KeyF' && controller.activeMode === 'person') return true;
  const action = interact(controller);
  if (action) done(action);
  return true;
}
