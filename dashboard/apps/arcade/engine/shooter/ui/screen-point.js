// Where a world point falls on the screen.

/**
 * The screen point (px) of `point`, or null when it is behind `camera`. Judged in view space, which reads the same
 * whichever way the renderer's depth buffer runs. `scratch` is a Vector3 to work in.
 */
function screenPoint(point, camera, width, height, scratch) {
  const at = scratch.set(point.x, point.y, point.z).applyMatrix4(camera.matrixWorldInverse);
  if (at.z >= 0) return null;
  at.applyMatrix4(camera.projectionMatrix);
  return { x: (at.x + 1) * 0.5 * width, y: (1 - at.y) * 0.5 * height };
}

export { screenPoint };
