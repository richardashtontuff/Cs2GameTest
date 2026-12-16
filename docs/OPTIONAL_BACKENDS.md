# Optional graphics / physics backend inventory

The default game runtime remains Three.js + Rapier. Alternate engines are installed and loaded lazily so they do not create two render loops or two competing physics worlds during normal play.

| Requested technology | Repository status |
| --- | --- |
| `three/webgpu`, `three/tsl` | Used by `SurfaceNodeMaterials.ts` and `WebGPUPostProcessing.ts`; available from the installed `three` package. |
| `three/addons/postprocessing` | Three's legacy EffectComposer passes are WebGL-only. The WebGPU helper instead uses Three's TSL Bloom addon and `RenderPipeline`. |
| `@babylonjs/core` | Installed; `OptionalBackends.ts` can initialize `WebGPUEngine` on explicit request. |
| `typegpu`, `@webgpu/types` | Installed; TypeGPU runs the supplemental WGSL roughness bake. |
| Rust `wgpu` | Not installed as a browser dependency. This is a native Rust crate and the sandbox has no Cargo/rustc toolchain. |
| Dawn (C++) | Not installed as a browser dependency. Dawn is a native implementation; this sandbox has no C++ compiler/CMake toolchain. |
| `@dimforge/rapier3d-compat` | Retained as the production game physics engine. |
| `jolt-physics` | Installed; `OptionalBackends.initializeJoltRuntime()` loads the WASM runtime for optional comparisons, without replacing Rapier. |
| `wgpu-matrix`, `gl-matrix` | Installed and used to compose the GPU pattern transform in column-major layout. |

The in-game albedo and normal maps remain the supplied assets under `public/textures`. WebGPU compute adds only a roughness detail tile; it is a single two-pass bake and does not replace the authored albedos.

A complete renderer migration is still separate work: the live game currently contains GLSL-only sky, water, vegetation and raytraced post-processing code. Those paths need WebGPU-compatible TSL/WGSL variants before the main frame renderer can switch from WebGL to `WebGPURenderer` without losing those effects.
