// The engine put together: what a new shooter calls with its world, theme and mode. A game with more of its own
// around it (traffic, a map screen, a menu) builds the same three parts itself, as Skyline Roam's main.js does.
import { CameraSystem } from './camera/cameras.js';
import { Shooter } from './combat/shooter.js';
import { isTypingInField } from './dom.js';
import { canonical } from './input/keybindings.js';
import { PlayerController } from './player/controllers.js';
import { handleInteractKey, interact, interaction } from './vehicles/interaction.js';
import { VehiclePrompt } from './vehicles/prompt.js';

/**
 * @param {object} options
 * @param {import('three').Scene} options.scene
 * @param {HTMLCanvasElement} options.canvas
 * @param {object} options.world      defineWorld()
 * @param {object} options.theme      defineTheme()
 * @param {object} options.mode       a game mode (modes/)
 * @param {object[]} [options.colliders]  axis-aligned boxes { minX, maxX, minY, maxY, minZ, maxZ }
 * @param {object} [options.scenic]   the map's fixed camera views
 * @param {() => boolean} [options.soundOn]
 * @param {(point: object, surface: string) => void} [options.onImpact]
 * @param {(shot: { weapon: string, from: object, to: object }) => void} [options.onShot] the player's rounds, to send
 */
export function createShooterGame({ scene, canvas, world, theme, mode, colliders = [], scenic = null, soundOn = () => true, onImpact = null, onShot = null }) {
  const controller = new PlayerController(scene, colliders, world, theme.characters.player);
  const cameraSystem = new CameraSystem(canvas, controller, scenic);
  scene.add(cameraSystem.camera);
  const shooter = new Shooter({
    scene, cameraSystem, controllerManager: controller, colliders, canvas, damage: { value: 0 }, soundOn, theme, mode
  });
  shooter.onShot = onShot;
  shooter.onImpact = onImpact;
  const hasVehicles = Object.keys(world.vehicles).length > 0;
  const refused = (action) => { if (action?.blocked) prompt.refuse(action.blocked); };
  const prompt = hasVehicles ? new VehiclePrompt(() => refused(interact(controller))) : null;
  if (hasVehicles) {
    window.addEventListener('keydown', (e) => {
      if (!isTypingInField(e)) handleInteractKey(canonical(e.code), e, controller, false, refused);
    });
  }
  return {
    controller,
    cameraSystem,
    shooter,
    /** One frame: move, frame the view, then shoot along it. */
    update(dt, elapsed) {
      controller.update(dt, elapsed);
      cameraSystem.update(dt, elapsed);
      shooter.update(dt);
      prompt?.update(dt, interaction(controller));
    },
    /** What other players are sent about this one: the networking hook of a game with rooms. */
    snapshot() {
      const body = controller.getActiveEntity();
      return {
        mode: controller.activeMode,
        x: body.position.x, y: body.position.y, z: body.position.z, heading: body.heading,
        weapon: shooter.current, health: shooter.health
      };
    }
  };
}
