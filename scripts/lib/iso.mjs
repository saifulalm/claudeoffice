/**
 * A tiny isometric raster canvas: pixels, convex-polygon fills and a
 * 2:1 isometric projection. Enough to draw the office's rooms — floors,
 * walls, desks, plants, server racks — in the same chunky pixel style the
 * shipped backgrounds use, with no image library.
 */

export class Canvas {
  constructor(width, height, fill = [0, 0, 0, 255]) {
    this.width = width
    this.height = height
    this.rgba = Buffer.alloc(width * height * 4)
    for (let i = 0; i < width * height; i++) {
      this.rgba[i * 4] = fill[0]
      this.rgba[i * 4 + 1] = fill[1]
      this.rgba[i * 4 + 2] = fill[2]
      this.rgba[i * 4 + 3] = fill[3]
    }
  }

  /** Set one pixel (with alpha blending). */
  px(x, y, [r, g, b, a = 255]) {
    x = Math.round(x); y = Math.round(y)
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return
    const i = (y * this.width + x) * 4
    if (a >= 255) {
      this.rgba[i] = r; this.rgba[i + 1] = g; this.rgba[i + 2] = b; this.rgba[i + 3] = 255
      return
    }
    const t = a / 255
    this.rgba[i] = Math.round(this.rgba[i] * (1 - t) + r * t)
    this.rgba[i + 1] = Math.round(this.rgba[i + 1] * (1 - t) + g * t)
    this.rgba[i + 2] = Math.round(this.rgba[i + 2] * (1 - t) + b * t)
    this.rgba[i + 3] = Math.max(this.rgba[i + 3], a)
  }

  /**
   * Fill a convex polygon given as [[x, y], ...] (screen pixels).
   * Scanlines: for each row, find the crossings and fill between them.
   */
  poly(points, colour) {
    let minY = Infinity, maxY = -Infinity
    for (const [, y] of points) {
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    minY = Math.max(0, Math.floor(minY))
    maxY = Math.min(this.height - 1, Math.ceil(maxY))
    const xs = []
    for (let y = minY; y <= maxY; y++) {
      xs.length = 0
      for (let i = 0; i < points.length; i++) {
        const [x1, y1] = points[i]
        const [x2, y2] = points[(i + 1) % points.length]
        if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
          xs.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1))
        }
      }
      xs.sort((a, b) => a - b)
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const from = Math.max(0, Math.round(xs[i]))
        const to = Math.min(this.width - 1, Math.round(xs[i + 1]))
        for (let x = from; x <= to; x++) this.px(x, y, colour)
      }
    }
  }

  /** Axis-aligned rectangle. */
  rect(x, y, w, h, colour) {
    this.poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], colour)
  }

  /** A rectangle with its top-right corner cut — the room's back wall. */
  toPng() {
    return this.rgba
  }
}

/**
 * A 2:1 isometric grid: `tileW` is the diamond's width, `tileH` its height.
 * `iso(gx, gy, z)` maps a grid coordinate (and a height in pixels) to the
 * screen.
 */
export function makeIso({ originX, originY, tileW, tileH, zScale = 1 }) {
  const iso = (gx, gy, z = 0) => ({
    x: originX + (gx - gy) * (tileW / 2),
    y: originY + (gx + gy) * (tileH / 2) - z * zScale,
  })
  iso.tileW = tileW
  iso.tileH = tileH
  /** The four corners of a flat tile at grid (gx, gy). */
  iso.tile = (gx, gy) => {
    const c = iso(gx, gy)
    return [
      [c.x, c.y - tileH / 2],
      [c.x + tileW / 2, c.y],
      [c.x, c.y + tileH / 2],
      [c.x - tileW / 2, c.y],
    ]
  }
  /** The four corners of a box's top face, raised by `z` pixels. */
  iso.top = (gx, gy, z) => {
    const c = iso(gx, gy, z)
    return [
      [c.x, c.y - tileH / 2],
      [c.x + tileW / 2, c.y],
      [c.x, c.y + tileH / 2],
      [c.x - tileW / 2, c.y],
    ]
  }
  return iso
}

/** Darken / lighten a colour by a factor (1 = unchanged). */
export function shade([r, g, b, a = 255], factor) {
  return [
    Math.max(0, Math.min(255, Math.round(r * factor))),
    Math.max(0, Math.min(255, Math.round(g * factor))),
    Math.max(0, Math.min(255, Math.round(b * factor))),
    a,
  ]
}

/** Blend two colours. */
export function mix(c1, c2, t) {
  return [
    Math.round(c1[0] + (c2[0] - c1[0]) * t),
    Math.round(c1[1] + (c2[1] - c1[1]) * t),
    Math.round(c1[2] + (c2[2] - c1[2]) * t),
    Math.round((c1[3] ?? 255) + ((c2[3] ?? 255) - (c1[3] ?? 255)) * t),
  ]
}

/**
 * An isometric box standing on the tile (gx, gy): the top face plus the two
 * visible side faces. `h` is the box height in pixels.
 */
export function drawBox(canvas, iso, gx, gy, w, d, h, colour) {
  const top = iso.top(gx, gy, h)
  // Sides: the front-right and front-left faces of the footprint
  const right = [
    [iso(gx, gy + d).x, iso(gx, gy + d).y],
    [iso(gx + w, gy + d).x, iso(gx + w, gy + d).y],
    top[2],
    top[1],
  ]
  const left = [
    [iso(gx + w, gy).x, iso(gx + w, gy).y],
    [iso(gx + w, gy + d).x, iso(gx + w, gy + d).y],
    top[2],
    top[3],
  ]
  canvas.poly(left, shade(colour, 0.72))
  canvas.poly(right, shade(colour, 0.86))
  canvas.poly(top, colour)
}
