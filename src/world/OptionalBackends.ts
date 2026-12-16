/**
 * Optional alternate backends, loaded only by callers that explicitly request them.
 * The game continues to use Three.js + Rapier by default; Babylon and Jolt are
 * independent experiments, not duplicate engines loaded into the main render loop.
 */
export async function createBabylonWebGpuEngine(canvas: HTMLCanvasElement) {
  const { WebGPUEngine } = await import('@babylonjs/core/Engines/webgpuEngine.js');
  if (!(await WebGPUEngine.IsSupportedAsync)) {
    throw new Error('Babylon WebGPU is not supported by this browser/device.');
  }
  const engine = new WebGPUEngine(canvas, { adaptToDeviceRatio: true });
  await engine.initAsync();
  return engine;
}

/** Lazily initialize Jolt WASM for side-by-side physics experiments. */
export async function initializeJoltRuntime() {
  const { default: initializeJolt } = await import('jolt-physics/wasm-compat');
  return initializeJolt();
}
