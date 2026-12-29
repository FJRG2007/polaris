// Skyline Roam's player: the engine's controller on the city's map and vehicles.
import { PlayerController } from '../../../engine/shooter/player/controllers.js';
import { NEW_YORK_WORLD } from './world.js';

class ThirdPersonControllerManager extends PlayerController {
  constructor(scene, colliders = []) {
    super(scene, colliders, NEW_YORK_WORLD);
  }
}

export { ThirdPersonControllerManager };
