/** Volumetric real-time aurora curtain driven by NOAA SWPC OVATION probability.
 *  Raymarches a thermospheric shell (R_IN..R_OUT) to extrude field-aligned
 *  shimmering curtains with authentic oxygen-green to nitrogen-violet altitude spectra.
 */
import * as THREE from 'three'
import { GLOBE_R } from './geo'
import type { AuroraData } from '../realtime'

export const AURORA_R_IN = GLOBE_R * 1.016
export const AURORA_R_OUT = GLOBE_R * 1.095

/** Normalise NOAA SWPC OVATION probability (0..100%) to a 0..255 DataTexture byte. */
export function auroraProbabilityByte(raw: number | null | undefined): number {
  const v = Number(raw)
  if (!Number.isFinite(v)) return 0
  return Math.round((Math.max(0, Math.min(100, v)) / 100) * 255)
}

const NOISE = /* glsl */`
float hash12(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hash31(vec3 p){
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise3(vec3 p){
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i), hash31(i + vec3(1,0,0)), f.x),
        mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x),
        mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y),
    f.z
  );
}`

const VERT = /* glsl */`
out vec3 vWorld;
void main(){
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`

const FRAG = /* glsl */`
precision highp float;
uniform sampler2D uAurora;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uRIn;
uniform float uROut;
uniform float uREarth;
uniform float uTime;
uniform float uKp;
uniform float uOpacity;
uniform float uSteps;
in vec3 vWorld;
out vec4 fragColor;
${NOISE}

vec2 hitSphere(vec3 ro, vec3 rd, float R){
  float b = dot(ro, rd);
  float c = dot(ro, ro) - R * R;
  float h = b * b - c;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

void main(){
  vec3 ro = uCamPos;
  vec3 rd = normalize(vWorld - uCamPos);
  vec2 outer = hitSphere(ro, rd, uROut);
  if (outer.y < 0.0) discard;
  float t0 = max(outer.x, 0.0);
  float t1 = outer.y;

  // Stop rays at the solid Earth surface so far-side aurora never bleeds through.
  vec2 earth = hitSphere(ro, rd, uREarth);
  vec2 inner = hitSphere(ro, rd, uRIn);
  if (earth.x > 0.0) {
    t1 = min(t1, inner.x > 0.0 ? min(earth.x, inner.x) : earth.x);
  }
  if (t1 <= t0) discard;

  float steps = clamp(uSteps * (0.75 + 0.35 * (t1 - t0) / max(0.01, uROut - uRIn)), 10.0, 28.0);
  float dt = (t1 - t0) / steps;
  float jitter = hash12(gl_FragCoord.xy + floor(uTime * 18.0));
  float stepScale = (dt / max(0.01, uROut - uRIn)) * 4.2;
  vec3 sun = normalize(uSunDir);
  float kpGain = 0.58 + clamp(uKp, 0.0, 9.0) * 0.15;

  vec3 acc = vec3(0.0);
  for (float i = 0.0; i < 28.0; i++) {
    if (i >= steps) break;
    float t = t0 + (i + jitter) * dt;
    vec3 p = ro + rd * t;
    float r = length(p);
    if (r < uRIn || r > uROut) continue;

    vec3 n = p / r;
    float latRad = asin(clamp(n.y, -1.0, 1.0));
    if (abs(latRad) < 0.73) continue; // skip latitudes equatorward of ~42°

    float lonRad = atan(n.x, n.z); // matches geo.ts ll2xyz
    vec2 uv = vec2(lonRad * 0.15915494 + 0.5, latRad * 0.31830989 + 0.5);
    float prob = texture(uAurora, uv).r;
    if (prob < 0.015) continue;

    // Field-aligned folded curtains: sample unit sphere direction n so ribbons
    // extrude cleanly along radial geomagnetic field lines.
    vec3 warp = vec3(
      noise3(n * 4.8 + vec3(0.0, uTime * 0.032, 0.0)),
      noise3(n * 4.8 + vec3(3.7, 0.0, -uTime * 0.028)),
      noise3(n * 4.8 + vec3(0.0, 6.9, uTime * 0.024))
    ) - 0.5;
    vec3 q = n + warp * 0.12;
    float s1 = 1.0 - abs(noise3(q * 11.5 + vec3(uTime * 0.035, 0.0, 0.0)) * 2.0 - 1.0);
    float s2 = 1.0 - abs(noise3(q * 22.0 - vec3(0.0, uTime * 0.045, uTime * 0.025)) * 2.0 - 1.0);
    float curtain = clamp(pow(s1, 2.2) * 0.75 + pow(s2, 2.8) * 0.55, 0.0, 1.0);
    float rayNoise = noise3(q * 48.0 + vec3(uTime * 0.25, -uTime * 0.16, 0.0));
    float rays = 0.40 + 0.60 * smoothstep(0.22, 0.85, rayNoise);

    float h = clamp((r - uRIn) / max(1e-4, uROut - uRIn), 0.0, 1.0);
    float maxH = mix(0.42, 1.0, clamp(prob * 1.15 + uKp * 0.06, 0.0, 1.0));
    float altEnv = smoothstep(0.0, 0.11, h) * exp(-(h / maxH) * 2.25) * (1.0 - smoothstep(0.84, 1.0, h));
    float nightMask = mix(0.18, 1.0, smoothstep(0.14, -0.22, dot(n, sun)));
    float emit = smoothstep(0.02, 0.72, prob) * curtain * rays * altEnv * kpGain * nightMask;
    if (emit < 0.002) continue;

    // Emission spectrum: N2 lower pink edge -> O 557.7nm green -> N2+ violet -> O 630nm crown.
    vec3 col = mix(vec3(0.08, 1.00, 0.44), vec3(0.16, 0.72, 1.00), smoothstep(0.28, 0.52, h));
    col = mix(col, vec3(0.62, 0.20, 0.98), smoothstep(0.45, 0.74, h));
    col = mix(col, vec3(0.86, 0.14, 0.52), smoothstep(0.72, 0.96, h));
    float pinkEdge = (1.0 - smoothstep(0.02, 0.14, h)) * smoothstep(0.32, 0.75, prob + uKp * 0.05);
    col = mix(col, vec3(1.00, 0.18, 0.54), pinkEdge * 0.78);

    acc += col * emit * (1.25 + 0.65 * curtain) * stepScale;
    if (dot(acc, vec3(0.299, 0.587, 0.114)) > 2.4) break;
  }

  acc *= uOpacity;
  if (max(acc.r, max(acc.g, acc.b)) < 0.004) discard;
  fragColor = vec4(acc, clamp(length(acc) * 0.85, 0.0, 1.0));
}`

export class AuroraLayer {
  readonly mesh: THREE.Mesh
  private material: THREE.ShaderMaterial
  private texture: THREE.DataTexture | null = null
  private wanted = false

  constructor() {
    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uAurora: { value: null },
        uCamPos: { value: new THREE.Vector3() },
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
        uRIn: { value: AURORA_R_IN },
        uROut: { value: AURORA_R_OUT },
        uREarth: { value: GLOBE_R * 0.999 },
        uTime: { value: 0 },
        uKp: { value: 0 },
        uOpacity: { value: 1 },
        uSteps: { value: 22 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      side: THREE.BackSide,
    })
    this.mesh = new THREE.Mesh(
      new THREE.SphereGeometry(AURORA_R_OUT, 64, 48),
      this.material,
    )
    this.mesh.renderOrder = 5
    this.mesh.frustumCulled = false
    this.mesh.visible = false
  }

  setData(data: AuroraData | null): void {
    if (!data || !data.data || !data.nx || !data.ny) {
      this.mesh.visible = false
      return
    }
    const { nx, ny } = data
    const pixels = new Uint8Array(nx * ny * 4)
    for (let i = 0; i < nx * ny; i++) {
      const v = auroraProbabilityByte(data.data[i])
      pixels[i * 4] = v
      pixels[i * 4 + 1] = v
      pixels[i * 4 + 2] = v
      pixels[i * 4 + 3] = 255
    }
    this.texture?.dispose()
    this.texture = new THREE.DataTexture(pixels, nx, ny, THREE.RGBAFormat)
    this.texture.wrapS = THREE.RepeatWrapping
    this.texture.wrapT = THREE.ClampToEdgeWrapping
    this.texture.minFilter = THREE.LinearFilter
    this.texture.magFilter = THREE.LinearFilter
    this.texture.needsUpdate = true
    this.material.uniforms.uAurora.value = this.texture
    this.material.uniforms.uKp.value = data.kp || 0
    this.mesh.visible = this.wanted
  }

  update(time: number, camPos?: THREE.Vector3, sunDir?: THREE.Vector3): void {
    this.material.uniforms.uTime.value = time
    if (camPos) (this.material.uniforms.uCamPos.value as THREE.Vector3).copy(camPos)
    if (sunDir) (this.material.uniforms.uSunDir.value as THREE.Vector3).copy(sunDir)
  }

  setVisible(v: boolean): void {
    this.wanted = !!v
    this.mesh.userData.wanted = this.wanted
    this.mesh.visible = this.wanted && !!this.texture
  }

  setOpacity(v: number): void { this.material.uniforms.uOpacity.value = v }
  setSteps(v: number): void { this.material.uniforms.uSteps.value = v }
  hasData(): boolean { return !!this.texture }

  dispose(): void {
    this.mesh.geometry.dispose()
    this.material.dispose()
    this.texture?.dispose()
  }
}
