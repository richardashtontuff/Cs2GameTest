# Texture drop-in folder

Name files by slot id, per `TEXTURE_REQUIREMENTS.md` at the repo root:

    <slot>_albedo.jpg      base colour (sRGB)
    <slot>_normal.jpg      tangent-space normal (OpenGL, +Y up)
    <slot>_roughness.jpg   roughness, greyscale
    <slot>_ao.jpg          ambient occlusion, greyscale (optional)

Example:

    public/textures/mud_ground_albedo.jpg
    public/textures/mud_ground_normal.jpg
    public/textures/mud_ground_roughness.jpg

Every file is optional and independent. Slots with no files keep their procedural
placeholder, so partial delivery is fine.

All props share one material per slot, so replacing an image updates every surface using
it across the whole camp at once.

Run the app and check the console: `[textures] N/13 slots using authored textures`.
