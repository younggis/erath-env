/** Scalar / vector field overlay rendered as a transparent globe texture.
 *  Coarse grids (e.g. 5° CAMS) are upsampled in scalar space with Catmull-Rom
 *  bicubic interpolation before palette mapping so contours stay smooth instead
 *  of showing blocky bilinear diamond artifacts.
 */
import * as THREE from 'three'
import { sphereGeometry, GLOBE_R } from './geo'
import type { FieldData } from './types'
import { rgbaFor, speedOf } from './palette'

const UPSCALE_THRESHOLD_NX = 720
const UPSCALE_TARGET_NX = 576

/** Catmull-Rom cubic interpolation across 4 evenly spaced samples at t in [0,1]. */
export function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t
  const t3 = t2 * t
  return 0.5 * (
    (2 * p1) +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  )
}

/** Whether a grid is coarse enough to benefit from scalar bicubic upsampling. */
export function shouldUpsampleField(nx: number, ny: number): boolean {
  return nx >= 4 && ny >= 4 && nx < UPSCALE_THRESHOLD_NX
}

function wrapIndex(i: number, nx: number, wrap: boolean): number {
  if (!wrap) return Math.max(0, Math.min(nx - 1, i))
  // Most global grids duplicate column 0 at nx-1 as a wrap seam.
  const period = nx > 1 ? nx - 1 : 1
  return ((i % period) + period) % period
}

/** Sample a 2D scalar grid at fractional (fx, fy) using clamped Catmull-Rom bicubic,
 *  falling back to bilinear if any 4x4 neighbour is non-finite. */
export function bicubicSample(
  src: Float32Array,
  nx: number,
  ny: number,
  fx: number,
  fy: number,
  wrapLongitude: boolean,
): number {
  const ix = Math.floor(fx)
  const iy = Math.floor(fy)
  const tx = fx - ix
  const ty = fy - iy

  const at = (i: number, j: number): number => {
    const ci = wrapIndex(i, nx, wrapLongitude)
    const cj = Math.max(0, Math.min(ny - 1, j))
    return src[cj * nx + ci]
  }

  // Check 2x2 neighbourhood first for range clamping and NaN fallback.
  const c00 = at(ix, iy)
  const c10 = at(ix + 1, iy)
  const c01 = at(ix, iy + 1)
  const c11 = at(ix + 1, iy + 1)

  let allFinite = true
  const rows = [0, 0, 0, 0]
  for (let m = -1; m <= 2; m++) {
    const v0 = at(ix - 1, iy + m)
    const v1 = at(ix, iy + m)
    const v2 = at(ix + 1, iy + m)
    const v3 = at(ix + 2, iy + m)
    if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2) || !Number.isFinite(v3)) {
      allFinite = false
      break
    }
    rows[m + 1] = catmullRom(v0, v1, v2, v3, tx)
  }

  if (allFinite) {
    const val = catmullRom(rows[0], rows[1], rows[2], rows[3], ty)
    // Clamp overshoot to the local 2x2 bounds so sharp peaks never ring negative.
    const lo = Math.min(c00, c10, c01, c11)
    const hi = Math.max(c00, c10, c01, c11)
    return Math.max(lo, Math.min(hi, val))
  }

  // Bilinear fallback across finite 2x2 corners.
  const weights = [
    (1 - tx) * (1 - ty),
    tx * (1 - ty),
    (1 - tx) * ty,
    tx * ty,
  ]
  const corners = [c00, c10, c01, c11]
  let sum = 0
  let wSum = 0
  for (let k = 0; k < 4; k++) {
    if (Number.isFinite(corners[k])) {
      sum += corners[k] * weights[k]
      wSum += weights[k]
    }
  }
  return wSum > 0.25 ? sum / wSum : NaN
}

/** Upsample a coarse scalar grid to a smoother display grid before colour mapping. */
export function upsampleScalarGrid(
  src: Float32Array,
  nx: number,
  ny: number,
  wrapLongitude: boolean,
  targetNx = UPSCALE_TARGET_NX,
): { values: Float32Array; nx: number; ny: number } {
  const outNx = Math.max(nx, targetNx)
  const outNy = Math.max(ny, Math.round(outNx * (ny / Math.max(1, nx))))
  const out = new Float32Array(outNx * outNy)
  const sx = (nx - 1) / Math.max(1, outNx - 1)
  const sy = (ny - 1) / Math.max(1, outNy - 1)
  for (let j = 0; j < outNy; j++) {
    const fy = j * sy
    for (let i = 0; i < outNx; i++) {
      out[j * outNx + i] = bicubicSample(src, nx, ny, i * sx, fy, wrapLongitude)
    }
  }
  return { values: out, nx: outNx, ny: outNy }
}

export class FieldLayer {
  readonly mesh: THREE.Mesh
  private texture: THREE.DataTexture | null = null

  constructor() {
    this.mesh = new THREE.Mesh(
      sphereGeometry(GLOBE_R * 1.03, 160, 80),
      new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        side: THREE.FrontSide,
      }),
    )
    this.mesh.renderOrder = 2
    this.mesh.visible = false
  }

  setField(data: FieldData | null): void {
    if (this.texture) {
      this.texture.dispose()
      this.texture = null
    }
    if (!data) {
      this.mesh.visible = false
      ;(this.mesh.material as THREE.MeshBasicMaterial).map = null
      ;(this.mesh.material as THREE.MeshBasicMaterial).needsUpdate = true
      return
    }
    const { nx: srcNx, ny: srcNy } = data.grid
    const scalar = new Float32Array(srcNx * srcNy)
    for (let j = 0; j < srcNy; j++) {
      for (let i = 0; i < srcNx; i++) {
        const idx = (j * srcNx + i) * data.ncomp
        scalar[j * srcNx + i] = (data.vector && data.ncomp >= 2)
          ? speedOf(data.values[idx], data.values[idx + 1])
          : data.values[idx]
      }
    }

    const wrap = !!data.grid.wrap_longitude
    const display = shouldUpsampleField(srcNx, srcNy)
      ? upsampleScalarGrid(scalar, srcNx, srcNy, wrap)
      : { values: scalar, nx: srcNx, ny: srcNy }

    const { nx, ny, values } = display
    const pixels = new Uint8Array(nx * ny * 4)
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const value = values[j * nx + i]
        const o = (j * nx + i) * 4
        if (!Number.isFinite(value)) {
          pixels[o] = 0; pixels[o + 1] = 0; pixels[o + 2] = 0; pixels[o + 3] = 0
          continue
        }
        const a = rgbaFor(data.palette, value, data.range)
        pixels[o] = a[0]; pixels[o + 1] = a[1]; pixels[o + 2] = a[2]; pixels[o + 3] = a[3]
      }
    }
    const tex = new THREE.DataTexture(pixels, nx, ny, THREE.RGBAFormat)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.magFilter = THREE.LinearFilter
    tex.minFilter = THREE.LinearFilter
    tex.wrapS = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping
    tex.needsUpdate = true
    this.texture = tex
    const mat = this.mesh.material as THREE.MeshBasicMaterial
    mat.map = tex
    mat.needsUpdate = true
    this.mesh.visible = true
  }

  setOpacity(v: number): void {
    ;(this.mesh.material as THREE.MeshBasicMaterial).opacity = v
  }

  setVisible(v: boolean): void {
    this.mesh.visible = v && !!this.texture
  }

  dispose(): void {
    this.texture?.dispose()
    this.mesh.geometry.dispose()
    ;(this.mesh.material as THREE.Material).dispose()
  }
}
