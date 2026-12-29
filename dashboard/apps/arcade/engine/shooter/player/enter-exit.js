// E gets into the vehicle within reach, F gets out of whatever is being driven.
import { vehicleInReach } from './player-rules.js';

/**
 * @param {string} code                the canonical code pressed (keybindings.js)
 * @param {KeyboardEvent} e
 * @param {object} controller          the player controller
 * @param {boolean} blocked            a map or another screen owns the keys
 * @param {(mode: string, board?: boolean) => void} select  changes the player's mode
 * @returns {boolean} whether the press was used up; an E that was not goes on to the turn signal
 */
export function enterOrExit(code, e, controller, blocked, select) {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || blocked) return code === 'KeyF';
  const onFoot = controller.activeMode === 'person';
  if (code === 'KeyF') {
    if (!onFoot) select('person');
    return true;
  }
  if (code !== 'KeyE' || !onFoot) return false;
  const vehicle = vehicleInReach(controller.entities);
  if (vehicle) select(vehicle, true);
  return Boolean(vehicle);
}
