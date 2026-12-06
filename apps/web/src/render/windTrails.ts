/** World-space GPU wind ribbon trails: maintains a fixed-cadence GPU history
 *  buffer of each advected particle's spherical coordinates and renders smooth,
 *  camera-independent streamlines without bloom flicker.
 */
import * as THREE from 'three'

export const TRAIL_SEGMENTS = 10
/** Shift history at ~22 Hz so trails stay long and graceful on 60–165 Hz displays. */
export const TRAIL_SAMPLE_INTERVAL_SEC = 0.045

export interface WindFieldUniforms {
  map: THREE.Texture | null
  grid: THREE.Vector4
  gridN: THREE.Vector2
  wrap: number
}

/** History render-target dimensions for a given GPU wind state texture size. */
export function windTrailHistorySize(
  stateWidth: number,
  stateHeight: number,
  segments = TRAIL_SEGMENTS,
): { width: number; height: number } {
  const w = Math.max(1, Math.floor(Number.isFinite(stateWidth) ? stateWidth : 1))
  const h = Math.max(1, Math.floor(Number.isFinite(stateHeight) ? stateHeight : 1))
  const s = Math.max(2, Math.floor(Number.isFinite(segments) ? segments : TRAIL_SEGMENTS))
  return { width: w * s, height: h }
}

/** Pure helper mirroring the shader's respawn/antimeridian-safe discontinuity check. */
export function isTrailJump(
  lonA: number,
  latA: number,
  lonB: number,
  latB: number,
  ageA: number,
  ageB: number,
): boolean {
  if (ageB > ageA + 0.015) return true
  const dLat = Math.abs(latA - latB)
  let dLon = Math.abs(lonA - lonB)
  if (dLon > 180) dLon = 360 - dLon
  return Math.hypot(dLon, dLat) > 12
}

const HIST_VERT = /* glsl */`
void main(){
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`

const HIST_FRAG = /* glsl */`
precision highp float;
uniform sampler2D uState;
uniform sampler2D uPrevHist;
uniform sampler2D uWindMap;
uniform vec4 uGrid;
uniform vec2 uGridN;
uniform float uWrap;
uniform float uHasWind;
uniform vec2 uStateSize;
uniform vec2 uHistSize;
uniform float uInitialized;
out vec4 fragColor;

const float TRAIL_SEG_F = ${TRAIL_SEGMENTS}.0;

vec2 windGridUv(float lon, float lat){
  float fi = (lon - uGrid.x) / uGrid.z;
  float fj = (lat - uGrid.y) / uGrid.w;
  if (uWrap < 0.5) fi = clamp(fi, 0.0, uGridN.x - 1.0);
  else fi = mod(fi, uGridN.x);
  fj = clamp(fj, 0.0, uGridN.y - 1.0);
  return clamp(vec2((fi + 0.5) / uGridN.x, (fj + 0.5) / uGridN.y), 0.0, 1.0);
}

void main(){
  float ix = floor(gl_FragCoord.x);
  float iy = floor(gl_FragCoord.y);
  float px = floor(ix / TRAIL_SEG_F);
  float slot = ix - px * TRAIL_SEG_F;

  vec2 stUv = (vec2(px, iy) + 0.5) / uStateSize;
  vec4 headSt = texture(uState, stUv);
  float lon = headSt.r * 360.0 - 180.0;
  float lat = headSt.g * 180.0 - 90.0;

  float speedNorm = 0.25;
  float valid = 1.0;
  if (uHasWind > 0.5) {
    vec4 w = texture(uWindMap, windGridUv(lon, lat));
    valid = w.a;
    speedNorm = w.a > 0.5 ? clamp(length(w.rg) / 32.0, 0.0, 1.0) : 0.0;
  }
  vec4 headNode = vec4(headSt.r, headSt.g, speedNorm, headSt.b);

  if (uInitialized < 0.5 || slot < 0.5 || valid < 0.5) {
    fragColor = headNode;
    return;
  }

  vec2 prevUv = (vec2(px * TRAIL_SEG_F + slot - 1.0, iy) + 0.5) / uHistSize;
  vec4 prevNode = texture(uPrevHist, prevUv);
  // Reset trailing slots immediately when the particle's age wraps on respawn.
  if (prevNode.a > headNode.a + 0.015) {
    fragColor = headNode;
    return;
  }
  fragColor = prevNode;
}`

const RIBBON_VERT = /* glsl */`
precision highp float;
in float aSlot;
in float aSide;
in float aIndex;
uniform sampler2D uHist;
uniform sampler2D uState;
uniform vec2 uStateSize;
uniform vec2 uHistSize;
uniform vec3 uCamPos;
uniform float uRadius;
out float vProgress;
out float vAcross;
out float vSpeed;
out float vFade;

const float TRAIL_SEG_F = ${TRAIL_SEGMENTS}.0;
const float TRAIL_MAX = ${TRAIL_SEGMENTS - 1}.0;

vec4 sampleHist(float idx, float slot){
  float px = mod(idx, uStateSize.x);
  float py = floor(idx / uStateSize.x);
  vec2 uv = (vec2(px * TRAIL_SEG_F + slot, py) + 0.5) / uHistSize;
  return texture(uHist, uv);
}

vec3 spherePos(float lonNorm, float latNorm, float r){
  float lon = lonNorm * 360.0 - 180.0;
  float lat = latNorm * 180.0 - 90.0;
  float lo = radians(lon);
  float la = radians(lat);
  float cl = cos(la);
  return r * vec3(cl * sin(lo), sin(la), cl * cos(lo));
}

void main(){
  float px = mod(aIndex, uStateSize.x);
  float py = floor(aIndex / uStateSize.x);
  vec4 st = texture(uState, (vec2(px, py) + 0.5) / uStateSize);

  vec4 h0 = sampleHist(aIndex, 0.0);
  // Slot 0 tracks the live advected head smoothly between fixed-cadence history shifts.
  vec4 liveHead = vec4(st.r, st.g, h0.z, st.b);
  vec4 curr = (aSlot < 0.5) ? liveHead : sampleHist(aIndex, aSlot - 1.0);
  vec4 prev = (aSlot < 1.5) ? liveHead : sampleHist(aIndex, aSlot - 2.0);
  vec4 next = (aSlot < TRAIL_MAX - 0.5) ? sampleHist(aIndex, aSlot) : curr;

  vec3 P = spherePos(curr.r, curr.g, uRadius);
  vec3 Pprev = spherePos(prev.r, prev.g, uRadius);
  vec3 Pnext = spherePos(next.r, next.g, uRadius);

  // If liveHead has just shifted and coincides with h0, look one slot deeper for tangent.
  if (aSlot < 0.5 && length(P - Pnext) < 1e-4) {
    vec4 h1 = sampleHist(aIndex, 1.0);
    Pnext = spherePos(h1.r, h1.g, uRadius);
  }

  float segPrev = (aSlot > 0.5) ? length(Pprev - P) : 0.0;
  float segNext = (aSlot < TRAIL_MAX - 0.5) ? length(P - Pnext) : 0.0;
  vec3 T = (aSlot < 0.5) ? (P - Pnext) : (aSlot > TRAIL_MAX - 0.5 ? (Pprev - P) : (Pprev - Pnext));
  float tLen = length(T);

  // Collapse degenerate or respawn-teleported vertices to zero width at P.
  if (tLen < 1e-4 || segPrev > 0.45 || segNext > 0.45 || h0.a > st.b + 0.015) {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(P, 1.0);
    vProgress = 1.0;
    vAcross = 0.0;
    vSpeed = 0.0;
    vFade = 0.0;
    return;
  }

  vec3 N = normalize(P);
  vec3 B = cross(N, T / tLen);
  float bLen = length(B);
  if (bLen < 1e-5) {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(P, 1.0);
    vProgress = 1.0;
    vAcross = 0.0;
    vSpeed = 0.0;
    vFade = 0.0;
    return;
  }
  B /= bLen;

  float progress = aSlot / TRAIL_MAX;
  float taper = mix(0.32, 1.0, pow(1.0 - progress, 0.65));
  float camDist = length(uCamPos - P);
  float width = mix(0.0022, 0.0036, curr.z) * taper * clamp(camDist * 0.28, 0.45, 1.85);
  vec3 worldPos = P + B * (aSide * width);

  vProgress = progress;
  vAcross = aSide;
  vSpeed = curr.z;
  float motionFade = smoothstep(0.0004, 0.003, tLen);
  vFade = smoothstep(0.0, 0.08, st.b) * (1.0 - smoothstep(0.75, 1.0, st.b)) * motionFade;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
}`

const RIBBON_FRAG = /* glsl */`
precision highp float;
in float vProgress;
in float vAcross;
in float vSpeed;
in float vFade;
out vec4 fragColor;

vec3 ribbonPalette(float t){
  // High-contrast luminous silk palette (Windy-style crisp white core with
  // subtle speed tint) so streamlines read clearly over colored scalar fields
  // while staying strictly below the 1.05 bloom threshold.
  vec3 c = mix(vec3(0.84, 0.94, 1.00), vec3(0.92, 0.99, 1.00), smoothstep(0.00, 0.30, t));
  c = mix(c, vec3(0.96, 1.00, 0.88), smoothstep(0.30, 0.60, t));
  c = mix(c, vec3(1.00, 0.93, 0.72), smoothstep(0.60, 0.85, t));
  c = mix(c, vec3(1.00, 0.78, 0.74), smoothstep(0.85, 1.00, t));
  return c;
}

void main(){
  if (vFade <= 0.002) discard;
  float edge = 1.0 - smoothstep(0.32, 1.0, abs(vAcross));
  float longitudinal = smoothstep(0.0, 0.05, vProgress) * pow(1.0 - vProgress, 1.15);
  vec3 col = ribbonPalette(vSpeed) * mix(0.84, 0.98, vSpeed);
  float alpha = edge * longitudinal * vFade * mix(0.55, 0.90, vSpeed);
  if (alpha < 0.015) discard;
  fragColor = vec4(col, clamp(alpha, 0.0, 0.92));
}`

function buildRibbonBaseGeometry(): THREE.InstancedBufferGeometry {
  const geo = new THREE.InstancedBufferGeometry()
  const vertCount = TRAIL_SEGMENTS * 2
  const positions = new Float32Array(vertCount * 3)
  const slots = new Float32Array(vertCount)
  const sides = new Float32Array(vertCount)
  for (let s = 0; s < TRAIL_SEGMENTS; s++) {
    slots[s * 2] = s
    slots[s * 2 + 1] = s
    sides[s * 2] = -1
    sides[s * 2 + 1] = 1
  }
  const indices: number[] = []
  for (let s = 0; s < TRAIL_SEGMENTS - 1; s++) {
    const a = s * 2
    const b = a + 1
    const c = a + 2
    const d = a + 3
    indices.push(a, b, c, b, d, c)
  }
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('aSlot', new THREE.BufferAttribute(slots, 1))
  geo.setAttribute('aSide', new THREE.BufferAttribute(sides, 1))
  geo.setIndex(indices)
  geo.instanceCount = 0
  return geo
}

export class WindTrails {
  /** World-space instanced ribbon mesh added directly to the main scene. */
  readonly mesh: THREE.Mesh

  private renderer: THREE.WebGLRenderer | null = null
  private histA: THREE.WebGLRenderTarget | null = null
  private histB: THREE.WebGLRenderTarget | null = null
  private read: THREE.WebGLRenderTarget | null = null
  private write: THREE.WebGLRenderTarget | null = null
  private histWidth = 0
  private histHeight = 0
  private histInitialized = false
  private sampleAccum = 0
  private lastSimStep = -1
  private lastResetToken = -1
  private lastIndexAttr: THREE.BufferAttribute | null = null

  private histScene = new THREE.Scene()
  private histCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private histMat: THREE.ShaderMaterial
  private ribbonGeo: THREE.InstancedBufferGeometry
  private ribbonMat: THREE.ShaderMaterial
  private wanted = true

  constructor() {
    this.histMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: HIST_VERT,
      fragmentShader: HIST_FRAG,
      uniforms: {
        uState: { value: null as THREE.Texture | null },
        uPrevHist: { value: null as THREE.Texture | null },
        uWindMap: { value: null as THREE.Texture | null },
        uGrid: { value: new THREE.Vector4(-180, -90, 1, 1) },
        uGridN: { value: new THREE.Vector2(1, 1) },
        uWrap: { value: 1 },
        uHasWind: { value: 0 },
        uStateSize: { value: new THREE.Vector2(1, 1) },
        uHistSize: { value: new THREE.Vector2(TRAIL_SEGMENTS, 1) },
        uInitialized: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
    })
    const histQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.histMat)
    histQuad.frustumCulled = false
    this.histScene.add(histQuad)

    this.ribbonGeo = buildRibbonBaseGeometry()
    this.ribbonMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: RIBBON_VERT,
      fragmentShader: RIBBON_FRAG,
      uniforms: {
        uHist: { value: null as THREE.Texture | null },
        uState: { value: null as THREE.Texture | null },
        uStateSize: { value: new THREE.Vector2(1, 1) },
        uHistSize: { value: new THREE.Vector2(TRAIL_SEGMENTS, 1) },
        uCamPos: { value: new THREE.Vector3() },
        uRadius: { value: 2.0956 },
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    })
    this.mesh = new THREE.Mesh(this.ribbonGeo, this.ribbonMat)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 3.9
    this.mesh.visible = false
  }

  attach(renderer: THREE.WebGLRenderer, _width: number, _height: number): void {
    this.renderer = renderer
  }

  /** Retained for renderer resize-hook compatibility (world-space trails are resolution-independent). */
  setSize(_width: number, _height: number): void {
    // World-space history textures depend on particle count, not screen size.
  }

  private ensureHistoryTargets(stateW: number, stateH: number): void {
    const { width, height } = windTrailHistorySize(stateW, stateH)
    if (this.histA && this.histWidth === width && this.histHeight === height) return
    this.histA?.dispose()
    this.histB?.dispose()
    const options: THREE.RenderTargetOptions = {
      format: THREE.RGBAFormat,
      type: THREE.FloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    }
    this.histA = new THREE.WebGLRenderTarget(width, height, options)
    this.histB = new THREE.WebGLRenderTarget(width, height, options)
    this.histA.texture.wrapS = this.histA.texture.wrapT = THREE.ClampToEdgeWrapping
    this.histB.texture.wrapS = this.histB.texture.wrapT = THREE.ClampToEdgeWrapping
    this.read = this.histA
    this.write = this.histB
    this.histWidth = width
    this.histHeight = height
    this.histInitialized = false
    this.sampleAccum = 0
    this.histMat.uniforms.uHistSize.value.set(width, height)
    this.ribbonMat.uniforms.uHistSize.value.set(width, height)
  }

  setVisible(v: boolean): void {
    const next = !!v
    if (next && !this.wanted) {
      this.histInitialized = false
      this.sampleAccum = 0
    }
    this.wanted = next
    this.mesh.visible = next
  }

  isVisible(): boolean { return this.wanted }

  update(
    stateTexture: THREE.Texture | null,
    indexAttr: THREE.BufferAttribute | null,
    stateSize: THREE.Vector2 | null,
    radius: number,
    camera: THREE.Camera,
    wind?: WindFieldUniforms,
    simStep = -1,
    resetToken = 0,
    dtSeconds = TRAIL_SAMPLE_INTERVAL_SEC,
  ): void {
    const renderer = this.renderer
    if (!renderer || !this.wanted || !stateTexture || !indexAttr || !stateSize) return

    this.ensureHistoryTargets(stateSize.x, stateSize.y)
    if (!this.read || !this.write) return

    if (this.lastIndexAttr !== indexAttr) {
      this.lastIndexAttr = indexAttr
      const instAttr = new THREE.InstancedBufferAttribute(
        new Float32Array(indexAttr.array as ArrayLike<number>),
        1,
      )
      this.ribbonGeo.setAttribute('aIndex', instAttr)
      this.ribbonGeo.instanceCount = indexAttr.count
      this.histInitialized = false
      this.sampleAccum = 0
    }
    if (resetToken !== this.lastResetToken) {
      this.lastResetToken = resetToken
      this.histInitialized = false
      this.sampleAccum = 0
    }

    this.ribbonMat.uniforms.uState.value = stateTexture
    this.ribbonMat.uniforms.uStateSize.value.copy(stateSize)
    this.ribbonMat.uniforms.uCamPos.value.copy(camera.position)
    this.ribbonMat.uniforms.uRadius.value = radius

    const advanced = simStep < 0 || simStep !== this.lastSimStep
    if (advanced) {
      this.lastSimStep = simStep
      this.sampleAccum += Math.min(Math.max(Number.isFinite(dtSeconds) ? dtSeconds : 0, 0), 0.1)
    }

    if (!this.histInitialized || this.sampleAccum >= TRAIL_SAMPLE_INTERVAL_SEC) {
      this.sampleAccum = this.histInitialized ? (this.sampleAccum % TRAIL_SAMPLE_INTERVAL_SEC) : 0
      this.histMat.uniforms.uState.value = stateTexture
      this.histMat.uniforms.uPrevHist.value = this.read.texture
      this.histMat.uniforms.uStateSize.value.copy(stateSize)
      this.histMat.uniforms.uInitialized.value = this.histInitialized ? 1 : 0
      if (wind?.map) {
        this.histMat.uniforms.uWindMap.value = wind.map
        this.histMat.uniforms.uGrid.value.copy(wind.grid)
        this.histMat.uniforms.uGridN.value.copy(wind.gridN)
        this.histMat.uniforms.uWrap.value = wind.wrap
        this.histMat.uniforms.uHasWind.value = 1
      } else {
        this.histMat.uniforms.uWindMap.value = null
        this.histMat.uniforms.uHasWind.value = 0
      }

      const prev = renderer.getRenderTarget()
      renderer.setRenderTarget(this.write)
      renderer.render(this.histScene, this.histCam)
      renderer.setRenderTarget(prev)

      const tmp = this.read
      this.read = this.write
      this.write = tmp
      this.histInitialized = true
    }

    this.ribbonMat.uniforms.uHist.value = this.read.texture
    this.mesh.visible = this.wanted && this.ribbonGeo.instanceCount > 0
  }

  dispose(): void {
    this.histA?.dispose()
    this.histB?.dispose()
    this.histMat.dispose()
    this.ribbonMat.dispose()
    this.ribbonGeo.dispose()
    this.histScene.traverse(o => { if (o instanceof THREE.Mesh) o.geometry.dispose() })
    this.renderer = null
  }
}
