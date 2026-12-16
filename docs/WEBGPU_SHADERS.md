# Browser WebGPU shader foundation

The game keeps Three.js as its renderer and Rapier as its physics engine. Three's WebGPU/TSL modules ship inside the existing `three` package; they are entry points, not separate npm packages. The browser's WebGPU implementation is used directly, so a standalone Rust `wgpu` or C++ Dawn build is not needed for the browser runtime.

## Included shader path

- `SurfaceNodeMaterials.ts` makes cabin wood, bark, and roof surfaces with `MeshStandardNodeMaterial` and a TSL roughness-grain graph. The original authored albedo, normal, and roughness slots are preserved and still receive late-loaded assets.
- `GpuAlbedo.ts` uses TypeGPU compute and WGSL workgroups to generate a seamless supplemental wood micro-roughness tile. It uses two storage buffers in a ping-pong sequence, aligned 96-byte uniform data, and a single final readback; there is no per-frame CPU/GPU traffic.
- `TextureLoader.ts` attaches that optional detail map to bark and planks only when the browser exposes WebGPU. Existing authored albedos and normal maps remain the visual source of truth. If WebGPU initialization fails, the map is simply omitted and normal material roughness remains active.
- `WebGPUPostProcessing.ts` provides Three's WebGPU `RenderPipeline` with TSL bloom. It uses the TSL display addon because the legacy `three/addons/postprocessing` EffectComposer passes are WebGL-specific.
- `wgpu-matrix` creates the WebGPU-layout pattern matrix; `gl-matrix` composes its tile transform. Existing Rapier physics remains in place.

## Current backend boundary

The full game renderer is still WebGL: its atmospheric sky, water, vegetation interaction, and raytraced lighting pipeline contain GLSL/CSM paths that need WebGPU-compatible TSL replacements before the whole scene can safely switch to `WebGPURenderer`. Cabin and tree-trunk materials now use backend-neutral Three node materials, and the new compute detail path is WebGPU-capability-gated. The new post-processing helper is ready for the renderer migration; it does not replace the current WebGL post stack yet.

## Native libraries

Babylon.js and Jolt are intentionally not added: they duplicate the selected Three.js and Rapier runtime. Rust `wgpu` and native Dawn are separate native toolchains, not browser dependencies; the sandbox currently has no Cargo/Rust/CMake toolchain. Chromium's browser WebGPU backend commonly uses Dawn, so the app can use browser WebGPU without bundling native Dawn. Native shader validation can be added later if a native toolchain is available.
