import * as THREE from 'three';
import { TimeOfDay } from '../types';
import { updateWaterShaderTime } from './WaterShader';

export type { TimeOfDay };

export interface AtmospherePreset {
  name: TimeOfDay;
  label: string;
  /** Sky/fog colour. */
  skyColor: number;
  /** Ground bounce colour. */
  groundColor: number;
  /** Hemisphere intensity — the workhorse. */
  hemiIntensity: number;
  /** Key sun colour + intensity. */
  keyColor: number;
  keyIntensity: number;
  /** Key elevation in radians. */
  keyElevation: number;
  /** Key azimuth in radians. */
  keyAzimuth: number;
  /** Fill colour + intensity. */
  fillColor: number;
  fillIntensity: number;
  /** Exponential fog density. */
  fogDensity: number;
  /** Tone-mapping exposure. */
  exposure: number;
  /** Strength of the god-ray cards, 0 disables them. */
  godRayOpacity: number;
  /** Strength of the emissive practical lights (lanterns). */
  practicalIntensity: number;
  /** Overcast cloud veil factor (0 = clear/crisp, 1 = thick overcast). */
  overcastBlend: number;
  /** Night sky factor (0 = day/twilight, 1 = moonlit night). */
  nightBlend: number;
}

export const ATMOSPHERE_PRESETS: Record<TimeOfDay, AtmospherePreset> = {
  /** Reference 1 and 2: flat white-grey overcast, high fog, almost no shadow. */
  overcast: {
    name: 'overcast',
    label: 'Overcast Forest',
    skyColor: 0xb9c4c4,
    groundColor: 0x3b3527,
    hemiIntensity: 1.55,
    keyColor: 0xf2f0e6,
    keyIntensity: 1.15,
    keyElevation: 0.95,
    keyAzimuth: -0.7,
    fillColor: 0xa8bcc4,
    fillIntensity: 0.55,
    fogDensity: 0.034,
    exposure: 1.02,
    godRayOpacity: 0.16,
    practicalIntensity: 0.6,
    overcastBlend: 0.78,
    nightBlend: 0.0,
  },
  /** Cold blue-grey before sunrise, mist on the ground. */
  dawn: {
    name: 'dawn',
    label: 'Dawn Mist',
    skyColor: 0x8fa3ae,
    groundColor: 0x2e2c26,
    hemiIntensity: 1.2,
    keyColor: 0xffd9a8,
    keyIntensity: 1.05,
    keyElevation: 0.18,
    keyAzimuth: 0.4,
    fillColor: 0x8fa8be,
    fillIntensity: 0.62,
    fogDensity: 0.045,
    exposure: 1.06,
    godRayOpacity: 0.3,
    practicalIntensity: 0.9,
    overcastBlend: 0.36,
    nightBlend: 0.08,
  },
  /** Reference 3: deep blue dusk with warm porch lantern. */
  dusk: {
    name: 'dusk',
    label: 'Dusk Lantern',
    skyColor: 0x3c4a58,
    groundColor: 0x1d1c18,
    hemiIntensity: 0.72,
    keyColor: 0xff9d5c,
    keyIntensity: 0.62,
    keyElevation: 0.12,
    keyAzimuth: -1.1,
    fillColor: 0x5c7a96,
    fillIntensity: 0.5,
    fogDensity: 0.052,
    exposure: 1.18,
    godRayOpacity: 0.1,
    practicalIntensity: 2.4,
    overcastBlend: 0.25,
    nightBlend: 0.42,
  },
  /** Moonlit, very low ambient, strong practicals. */
  night: {
    name: 'night',
    label: 'Moonlit Camp',
    skyColor: 0x121a24,
    groundColor: 0x0d0f10,
    hemiIntensity: 0.34,
    keyColor: 0x9fb6d4,
    keyIntensity: 0.34,
    keyElevation: 0.62,
    keyAzimuth: 0.9,
    fillColor: 0x3a4c62,
    fillIntensity: 0.3,
    fogDensity: 0.05,
    exposure: 1.3,
    godRayOpacity: 0.06,
    practicalIntensity: 3.2,
    overcastBlend: 0.18,
    nightBlend: 1.0,
  },
};

const SKY_VERT_GLSL = /* glsl */ `
varying vec3 vWorldDir;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldDir = position;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SKY_FRAG_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform vec3 uSunColor;
uniform float uTime;
uniform float uOvercastBlend;
uniform float uNightBlend;

varying vec3 vWorldDir;

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i + vec2(0.0, 0.0)), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbmClouds(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = rot * p * 2.04 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  float elev = clamp(dir.y, -0.35, 1.0);
  float zenith = pow(max(elev, 0.0), 0.55);

  // Rayleigh airmass zenith-to-horizon scatter
  vec3 zenithColor = uSkyColor * mix(0.76, 0.45, uNightBlend);
  vec3 horizonBase = mix(uSkyColor, uGroundColor, 0.28);
  vec3 sky = mix(horizonBase, zenithColor, zenith);

  // Mie forward scattering lobe + crisp sun/moon disc
  float cosTheta = max(dot(dir, normalize(uSunDir)), 0.0);
  float mieGlow = pow(cosTheta, mix(14.0, 5.0, uOvercastBlend)) * mix(0.55, 0.24, uOvercastBlend);
  float sunHalo = pow(cosTheta, 120.0) * (1.0 - uOvercastBlend * 0.7);
  float sunDisc = smoothstep(0.9986, 0.9994, cosTheta) * (1.0 - uOvercastBlend * 0.85);
  sky += uSunColor * (mieGlow + sunHalo * 0.9 + sunDisc * 2.2) * mix(1.0, 0.55, uNightBlend);

  // Procedural cloud strata overhead
  if (dir.y > 0.015) {
    vec2 cloudUv = dir.xz / (dir.y + 0.22) * 1.45 + vec2(uTime * 0.008, uTime * 0.004);
    float c = fbmClouds(cloudUv);
    float cloudMask = smoothstep(mix(0.48, 0.22, uOvercastBlend), 0.85, c) * smoothstep(0.015, 0.24, dir.y);
    vec3 cloudLit = mix(uSkyColor * 0.94, uSunColor * 0.95 + uSkyColor * 0.25, pow(cosTheta, 3.0) * 0.55);
    sky = mix(sky, cloudLit, cloudMask * mix(0.35, 0.72, uOvercastBlend));
  }

  // Subtle starfield on clear night areas
  if (uNightBlend > 0.15 && dir.y > 0.05) {
    vec2 starGrid = floor(dir.xz / max(dir.y, 0.18) * 140.0);
    float starRnd = hash21(starGrid);
    float star = step(0.9955, starRnd) * (0.65 + 0.35 * sin(uTime * 2.4 + starRnd * 60.0));
    sky += vec3(0.75, 0.85, 1.0) * star * uNightBlend * (1.0 - uOvercastBlend * 0.8) * smoothstep(0.05, 0.35, dir.y);
  }

  // Ground hemisphere blend below horizon
  float below = smoothstep(0.03, -0.14, dir.y);
  vec3 horizonGround = mix(horizonBase, uGroundColor, 0.72);
  sky = mix(sky, horizonGround, below);

  gl_FragColor = vec4(sky, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface AtmosphereHandle {
  group: THREE.Group;
  hemi: THREE.HemisphereLight;
  key: THREE.DirectionalLight;
  shadowSun: THREE.DirectionalLight;
  fill: THREE.DirectionalLight;
  ambient: THREE.AmbientLight;
  godRayGroup: THREE.Group;
  practicals: THREE.PointLight[];
  skyMaterial: THREE.ShaderMaterial;
  setPreset: (preset: AtmospherePreset) => void;
  getCurrentPreset: () => AtmospherePreset;
  getSunDirection: (out: THREE.Vector3) => THREE.Vector3;
  setVolumetricCardsVisible: (visible: boolean) => void;
  update: (elapsed: number, cameraPos: THREE.Vector3) => void;
  dispose: () => void;
}

/**
 * Builds the lighting rig and adds it to the scene.
 *
 * `shadowFocus` is the point shadows are drawn around — normally the player. The shadow
 * camera is deliberately tight (a 52 m box) so the limited shadow map buys visible
 * contact shadows where the player actually is.
 */
export function createAtmosphere(
  scene: THREE.Scene,
  opts: {
    preset?: AtmospherePreset;
    shadowFocus?: THREE.Vector3;
    enableShadows?: boolean;
    practicalPositions?: Array<{ x: number; y: number; z: number; color?: number }>;
  } = {}
): AtmosphereHandle {
  const preset0 = opts.preset ?? ATMOSPHERE_PRESETS.overcast;
  const enableShadows = opts.enableShadows ?? true;

  const group = new THREE.Group();
  group.name = 'atmosphere';
  scene.add(group);

  /* --- Ambient floor --- */
  const ambient = new THREE.AmbientLight(preset0.skyColor, 0.18);
  group.add(ambient);

  /* --- Hemisphere: sky above, mud bounce below --- */
  const hemi = new THREE.HemisphereLight(preset0.skyColor, preset0.groundColor, preset0.hemiIntensity);
  hemi.position.set(0, 40, 0);
  group.add(hemi);

  /* --- Key sun (visual) --- */
  const key = new THREE.DirectionalLight(preset0.keyColor, preset0.keyIntensity);
  key.castShadow = false;
  group.add(key);

  /* --- Shadow-casting sun: separate so only it pays for the map --- */
  const shadowSun = new THREE.DirectionalLight(preset0.keyColor, 0.0);
  shadowSun.castShadow = enableShadows;
  shadowSun.shadow.mapSize.set(2048, 2048);
  const sc = shadowSun.shadow.camera;
  sc.left = -26;
  sc.right = 26;
  sc.top = 26;
  sc.bottom = -26;
  sc.near = 1;
  sc.far = 110;
  shadowSun.shadow.bias = -0.0006;
  shadowSun.shadow.normalBias = 0.035;
  shadowSun.shadow.radius = 2.2;
  group.add(shadowSun);
  group.add(shadowSun.target);

  /* --- Fill from the opposite side, cool and soft --- */
  const fill = new THREE.DirectionalLight(preset0.fillColor, preset0.fillIntensity);
  fill.position.set(-24, 14, -18);
  group.add(fill);

  /* --- Practicals: lanterns and fires --- */
  const practicals: THREE.PointLight[] = [];
  const practicalPositions = opts.practicalPositions ?? [
    { x: -28.4, y: 2.4, z: 28.9, color: 0xffb45e },
    { x: 0, y: 3.2, z: 8.6, color: 0xffa845 },
    { x: -5.2, y: 2.2, z: -4.0, color: 0xffc27a },
    { x: -8.5, y: 1.1, z: 38.0, color: 0xff7a2a },
  ];
  for (const p of practicalPositions) {
    const light = new THREE.PointLight(p.color ?? 0xffb45e, preset0.practicalIntensity, 16, 2);
    light.position.set(p.x, p.y, p.z);
    light.castShadow = false;
    group.add(light);
    practicals.push(light);
  }

  /* --- Legacy god-ray cone cards (shown only when standard fallback mode is selected) --- */
  const godRayGroup = new THREE.Group();
  godRayGroup.name = 'god-rays';
  const rayMat = new THREE.MeshBasicMaterial({
    color: 0xfff6df,
    transparent: true,
    opacity: preset0.godRayOpacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + 0.4;
    const r = 16 + (i % 3) * 9;
    const shaft = new THREE.Mesh(new THREE.ConeGeometry(3.4 + (i % 2), 26, 7, 1, true), rayMat);
    shaft.position.set(Math.cos(a) * r, 13, Math.sin(a) * r);
    shaft.rotation.z = Math.cos(a) * 0.16;
    shaft.rotation.x = Math.sin(a) * 0.16;
    shaft.renderOrder = 5;
    godRayGroup.add(shaft);
  }
  godRayGroup.visible = false; // Replaced by GLSL volumetric raymarching in Hybrid/Path modes
  group.add(godRayGroup);

  /* --- GLSL Rayleigh-Mie Atmospheric Scattering Sky Dome --- */
  const skyUniforms = {
    uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5).normalize() },
    uSkyColor: { value: new THREE.Color(preset0.skyColor) },
    uGroundColor: { value: new THREE.Color(preset0.groundColor) },
    uSunColor: { value: new THREE.Color(preset0.keyColor) },
    uTime: { value: 0 },
    uOvercastBlend: { value: preset0.overcastBlend },
    uNightBlend: { value: preset0.nightBlend },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    vertexShader: SKY_VERT_GLSL,
    fragmentShader: SKY_FRAG_GLSL,
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
  });
  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(480, 32, 16), skyMat);
  skyDome.renderOrder = -10;
  skyDome.name = 'sky-dome';
  group.add(skyDome);

  const sunDir = new THREE.Vector3();
  let currentPreset = preset0;
  const lastShadowFocus = new THREE.Vector3(1e9, 0, 0);

  const computeSunDir = (p: AtmospherePreset, out: THREE.Vector3) => {
    const ce = Math.cos(p.keyElevation);
    return out.set(
      Math.cos(p.keyAzimuth) * ce,
      Math.sin(p.keyElevation),
      Math.sin(p.keyAzimuth) * ce
    ).normalize();
  };

  /* --- Preset application --- */
  const applyPreset = (p: AtmospherePreset) => {
    ambient.color.set(p.skyColor);
    ambient.intensity = p.hemiIntensity * 0.12;

    hemi.color.set(p.skyColor);
    hemi.groundColor.set(p.groundColor);
    hemi.intensity = p.hemiIntensity;

    key.color.set(p.keyColor);
    key.intensity = p.keyIntensity;

    shadowSun.color.set(p.keyColor);
    shadowSun.intensity = p.keyIntensity * 0.55;

    fill.color.set(p.fillColor);
    fill.intensity = p.fillIntensity;

    rayMat.opacity = p.godRayOpacity;
    for (const l of practicals) l.intensity = p.practicalIntensity;

    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.set(p.skyColor);
      scene.fog.density = p.fogDensity;
    }
    if (scene.background instanceof THREE.Color) {
      scene.background.set(p.skyColor);
    }

    computeSunDir(p, sunDir);
    skyUniforms.uSunDir.value.copy(sunDir);
    skyUniforms.uSkyColor.value.set(p.skyColor);
    skyUniforms.uGroundColor.value.set(p.groundColor);
    skyUniforms.uSunColor.value.set(p.keyColor);
    skyUniforms.uOvercastBlend.value = p.overcastBlend;
    skyUniforms.uNightBlend.value = p.nightBlend;
  };
  applyPreset(preset0);

  const update = (elapsed: number, cameraPos: THREE.Vector3) => {
    const p = currentPreset;
    computeSunDir(p, sunDir);
    skyUniforms.uSunDir.value.copy(sunDir);
    skyUniforms.uTime.value = elapsed;
    updateWaterShaderTime(elapsed);

    // Keep sky dome centered on camera so horizon never clips
    skyDome.position.copy(cameraPos);

    // Key sits far out along the sun direction
    key.position.copy(sunDir).multiplyScalar(70);

    // Shadow sun follows the player so the tight shadow frustum stays useful.
    const sx = Math.round(cameraPos.x / 4) * 4;
    const sz = Math.round(cameraPos.z / 4) * 4;
    if (sx !== lastShadowFocus.x || sz !== lastShadowFocus.z) {
      lastShadowFocus.set(sx, 0, sz);
      shadowSun.position.set(sx + sunDir.x * 45, sunDir.y * 45 + 12, sz + sunDir.z * 45);
      shadowSun.target.position.set(sx, 0, sz);
      shadowSun.target.updateMatrixWorld();
    }

    if (godRayGroup.visible) {
      godRayGroup.rotation.y = Math.sin(elapsed * 0.03) * 0.06;
      rayMat.opacity = p.godRayOpacity * (0.86 + Math.sin(elapsed * 0.31) * 0.14);
    }

    // Practicals flicker slightly, as fire would
    for (let i = 0; i < practicals.length; i++) {
      const f = 0.9 + Math.sin(elapsed * (5.1 + i * 1.7) + i) * 0.07;
      practicals[i].intensity = p.practicalIntensity * f;
    }
  };

  const setPreset = (p: AtmospherePreset) => {
    currentPreset = p;
    lastShadowFocus.set(1e9, 0, 0);
    applyPreset(p);
  };

  const dispose = () => {
    rayMat.dispose();
    skyMat.dispose();
    skyDome.geometry.dispose();
    godRayGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if ((m as unknown as { isMesh?: boolean }).isMesh) m.geometry.dispose();
    });
    scene.remove(group);
  };

  return {
    group,
    hemi,
    key,
    shadowSun,
    fill,
    ambient,
    godRayGroup,
    practicals,
    skyMaterial: skyMat,
    setPreset,
    getCurrentPreset: () => currentPreset,
    getSunDirection: (out: THREE.Vector3) => out.copy(sunDir),
    setVolumetricCardsVisible: (visible: boolean) => {
      godRayGroup.visible = visible;
    },
    update,
    dispose,
  };
}

