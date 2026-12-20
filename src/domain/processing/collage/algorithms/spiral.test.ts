import { describe, it, expect } from 'vitest'
import { spiralAlgorithm, printedPpi, SHARP_PPI } from './spiral'
import { imagesToDimensions, optimizeScaleFactor } from '../optimization'
import { pixelRect } from '../utils'
import type { SpiralCentre } from '../../../types'
import type { AlgorithmInput, PlacedImage } from '../types'

const EPSILON = 1e-6

/** A phone-camera pool: landscape, portrait and a few odd shapes. */
function pool(count: number) {
  const shapes = [
    [4080, 3072],
    [3072, 4080],
    [3264, 2448],
    [4032, 2268],
    [3024, 4032],
    [1920, 1080],
    [3182, 2597]
  ]
  return imagesToDimensions(
    Array.from({ length: count }, (_, i) => {
      const [width, height] = shapes[(i * 5) % shapes.length]
      return { id: `img-${i}`, width, height }
    }),
    300
  )
}

function input(
  count: number,
  pageWidth: number,
  pageHeight: number,
  seed = 1,
  centre: SpiralCentre = 'tiles',
  gapInches = 0
): AlgorithmInput {
  return {
    images: pool(count),
    pageWidth,
    pageHeight,
    gapInches,
    minImageSizeInches: 1,
    seed,
    spiral: { centre, centreShare: 0.25 }
  }
}

function covers(p: PlacedImage, x: number, y: number): boolean {
  return p.rect.x < x && x < p.rect.x + p.rect.width && p.rect.y < y && y < p.rect.y + p.rect.height
}

function overlapArea(a: PlacedImage, b: PlacedImage): number {
  const width =
    Math.min(a.rect.x + a.rect.width, b.rect.x + b.rect.width) - Math.max(a.rect.x, b.rect.x)
  const height =
    Math.min(a.rect.y + a.rect.height, b.rect.y + b.rect.height) - Math.max(a.rect.y, b.rect.y)
  return width > EPSILON && height > EPSILON ? width * height : 0
}

const PAGES = [
  { name: '13x19 portrait', width: 13, height: 19 },
  { name: '19x13 landscape', width: 19, height: 13 },
  { name: 'Letter', width: 8.5, height: 11 }
]
const COUNTS = [1, 2, 5, 12, 36, 60]
const CENTRES: SpiralCentre[] = ['tiles', 'hero', 'empty']

describe.each(CENTRES)('spiralAlgorithm, %s centre', centre => {
  for (const page of PAGES) {
    for (const count of COUNTS) {
      const run = () =>
        spiralAlgorithm(
          input(count, page.width, page.height, 1, centre, count % 2 === 0 ? 0 : 0.0625)
        )

      it(`places every image, once, on ${page.name} with ${count}`, () => {
        const { placements, unusedImageIds } = run()
        expect(unusedImageIds).toEqual([])
        expect(placements.map(p => p.imageId).sort()).toEqual(
          pool(count)
            .map(img => img.id)
            .sort()
        )
      })

      it(`overlaps nothing and stays on ${page.name} with ${count}`, () => {
        const { placements } = run()
        for (const p of placements) {
          expect(p.rect.x).toBeGreaterThanOrEqual(-EPSILON)
          expect(p.rect.y).toBeGreaterThanOrEqual(-EPSILON)
          expect(p.rect.x + p.rect.width).toBeLessThanOrEqual(page.width + EPSILON)
          expect(p.rect.y + p.rect.height).toBeLessThanOrEqual(page.height + EPSILON)
        }
        for (let i = 0; i < placements.length; i++) {
          for (let j = i + 1; j < placements.length; j++) {
            expect(overlapArea(placements[i], placements[j])).toBe(0)
          }
        }
      })

      it(`keeps every shape, or marks the box for a small crop, on ${page.name} with ${count}`, () => {
        const shapes = new Map(pool(count).map(img => [img.id, img.aspectRatio]))
        for (const p of run().placements) {
          const box = p.rect.width / p.rect.height
          const shape = shapes.get(p.imageId)!
          if (p.fit === 'cover') {
            // At most 15% of the photo's width or height is trimmed
            expect(Math.min(box / shape, shape / box)).toBeGreaterThan(0.85 - EPSILON)
          } else {
            expect(box).toBeCloseTo(shape, 6)
          }
          expect(p.rotated).toBe(false)
        }
      })
    }
  }
})

describe('spiralAlgorithm', () => {
  it('reports the area it really covers', () => {
    const { placements, coverage } = spiralAlgorithm(input(36, 19, 13))
    const area = placements.reduce((sum, p) => sum + p.rect.width * p.rect.height, 0)
    expect(coverage).toBeCloseTo(area / (19 * 13), 9)
    expect(coverage).toBeLessThanOrEqual(1)
  })

  it('covers at least 95% of a 13x19 sheet with a 36-photo pool, either way up', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      expect(spiralAlgorithm(input(36, 19, 13, seed)).coverage).toBeGreaterThan(0.95)
      expect(spiralAlgorithm(input(36, 13, 19, seed)).coverage).toBeGreaterThan(0.95)
    }
  })

  // Unscored, the middle used to close with one tile 50 to 100 times the smallest
  it('keeps even tiles even: the biggest is under eight times the smallest', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const areas = spiralAlgorithm(input(36, 19, 13, seed)).placements.map(
        p => p.rect.width * p.rect.height
      )
      expect(Math.max(...areas) / Math.min(...areas)).toBeLessThan(8)
    }
  })

  it('gives a hero centre one photo far bigger than the rest, over the page centre', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { placements } = spiralAlgorithm(input(36, 19, 13, seed, 'hero'))
      const bySize = [...placements].sort(
        (a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height
      )
      const [hero, next] = bySize
      expect(hero.rect.width * hero.rect.height).toBeGreaterThan(0.12 * 19 * 13)
      expect(hero.rect.width * hero.rect.height).toBeGreaterThan(
        3 * next.rect.width * next.rect.height
      )
      expect(covers(hero, 9.5, 6.5)).toBe(true)
    }
  })

  it('leaves an empty centre blank: no photo over the page centre, all still placed', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { placements, coverage, unusedImageIds } = spiralAlgorithm(
        input(36, 19, 13, seed, 'empty')
      )
      expect(unusedImageIds).toEqual([])
      expect(placements.some(p => covers(p, 9.5, 6.5))).toBe(false)
      // A quarter of the page was asked for; the rings tile the rest exactly
      expect(coverage).toBeGreaterThan(0.65)
      expect(coverage).toBeLessThan(0.85)
    }
  })

  it('sizes the empty centre by the share asked for', () => {
    const blank = (centreShare: number) =>
      1 -
      spiralAlgorithm({
        ...input(36, 19, 13, 1, 'empty'),
        spiral: { centre: 'empty', centreShare }
      }).coverage
    expect(blank(0.1)).toBeLessThan(blank(0.25))
    expect(blank(0.25)).toBeLessThan(blank(0.4))
  })

  it('leaves no white between images when the gap is zero', () => {
    // Empty centre: everything but the hole is covered, so strips must touch
    const { placements } = spiralAlgorithm(input(36, 19, 13, 1, 'empty'))
    const touchesTop = placements.filter(p => p.rect.y < EPSILON)
    const width = touchesTop.reduce((sum, p) => sum + p.rect.width, 0)
    expect(width).toBeCloseTo(19, 6)
  })

  // The middle used to float in the space left for it: two thin white lines
  // across a 5700x3900 print, on every seed
  it('leaves no white pixel on a full page of even tiles or around a hero, at print size', () => {
    const dpi = 300
    for (const [pageWidth, pageHeight] of [
      [19, 13],
      [13, 19]
    ]) {
      const width = pageWidth * dpi
      const height = pageHeight * dpi
      for (const centre of ['tiles', 'hero'] as const) {
        for (const seed of [1, 2, 3, 4, 5]) {
          const { placements, coverage } = spiralAlgorithm(
            input(36, pageWidth, pageHeight, seed, centre)
          )
          expect(coverage).toBeCloseTo(1, 9)

          const painted = new Uint8Array(width * height)
          for (const p of placements) {
            const box = pixelRect(p.rect, dpi)
            for (let y = box.y; y < box.y + box.height; y++) {
              painted.fill(1, y * width + box.x, y * width + box.x + box.width)
            }
          }
          expect(painted.indexOf(0)).toBe(-1)
        }
      }
    }
  })

  it('rounds a shared edge to one pixel line, whichever box it is read from', () => {
    const left = pixelRect({ x: 0, y: 0, width: 2.4983, height: 1.1117 }, 300)
    const right = pixelRect({ x: 2.4983, y: 0, width: 2.4983, height: 1.1117 }, 300)
    // 749.49 px each: rounding the widths gives 749 + 749 and loses a pixel
    expect(left.x + left.width).toBe(right.x)
    expect(right.x + right.width).toBe(Math.round(4.9966 * 300))
  })

  it('trims only the photos that close the middle', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const tiles = spiralAlgorithm(input(36, 19, 13, seed)).placements
      // The rings take at least three quarters of the pool, and keep their shapes
      expect(tiles.filter(p => p.fit === 'cover').length).toBeLessThanOrEqual(9)
      const hero = spiralAlgorithm(input(36, 19, 13, seed, 'hero')).placements
      expect(hero.filter(p => p.fit === 'cover').length).toBeLessThanOrEqual(1)
      const empty = spiralAlgorithm(input(36, 19, 13, seed, 'empty')).placements
      expect(empty.filter(p => p.fit === 'cover')).toEqual([])
    }
  })

  it('is not shrunk or thinned by the scale search', () => {
    const { output, bestScale } = optimizeScaleFactor(
      pool(36),
      19,
      13,
      'spiral',
      0,
      1,
      1,
      50,
      true,
      { centre: 'empty', centreShare: 0.25 }
    )
    expect(bestScale).toBe(1)
    expect(output.placements).toHaveLength(36)
  })

  it('rings the page: all four edges are lined before the middle is closed', () => {
    const { placements } = spiralAlgorithm(input(36, 19, 13))
    const touches = {
      top: placements.filter(p => p.rect.y < EPSILON),
      left: placements.filter(p => p.rect.x < EPSILON),
      right: placements.filter(p => p.rect.x + p.rect.width > 19 - EPSILON),
      bottom: placements.filter(p => p.rect.y + p.rect.height > 13 - EPSILON)
    }
    // Rows alone would put only the first and last row on the top and bottom
    // edges and every row on both sides; a ring puts a strip along each.
    expect(touches.top.length).toBeGreaterThan(2)
    expect(touches.bottom.length).toBeGreaterThan(2)
    expect(touches.left.length).toBeGreaterThan(1)
    expect(touches.right.length).toBeGreaterThan(1)
    const inner = placements.filter(
      p =>
        p.rect.x > EPSILON &&
        p.rect.y > EPSILON &&
        p.rect.x + p.rect.width < 19 - EPSILON &&
        p.rect.y + p.rect.height < 13 - EPSILON
    )
    expect(inner.length).toBeGreaterThan(0)
  })

  it('gives the same layout for the same seed and reshuffles every image for another', () => {
    const a = spiralAlgorithm(input(36, 19, 13, 7))
    const b = spiralAlgorithm(input(36, 19, 13, 7))
    const c = spiralAlgorithm(input(36, 19, 13, 8))
    expect(a).toEqual(b)
    expect(a.placements.map(p => p.imageId)).not.toEqual(c.placements.map(p => p.imageId))
    // Not a nudge: the first strip, where the biggest images used to stay, changes too
    expect(a.placements.slice(0, 4).map(p => p.imageId)).not.toEqual(
      c.placements.slice(0, 4).map(p => p.imageId)
    )
  })

  it('gives the smaller boxes of a shape to the photos with fewer pixels', () => {
    // Ten photos of one shape, from 640 px to 4080 px tall, among the usual pool
    const sizes = [640, 960, 1280, 1600, 2000, 2400, 2800, 3200, 3600, 4080]
    const images = [
      ...pool(26),
      ...imagesToDimensions(
        sizes.map(height => ({ id: `tall-${height}`, width: height * 0.75, height })),
        300
      )
    ]
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const { placements } = spiralAlgorithm({ ...input(36, 19, 13, seed), images })
      expect(placements).toHaveLength(36)
      const boxes = sizes.map(height => {
        const { rect } = placements.find(p => p.imageId === `tall-${height}`)!
        return rect.width * rect.height
      })
      for (let i = 1; i < boxes.length; i++) {
        expect(boxes[i]).toBeGreaterThanOrEqual(boxes[i - 1] - EPSILON)
      }
      // The 480 x 640 photo is the one a blind shuffle prints soft
      expect(Math.min(...placements.map(printedPpi))).toBeGreaterThanOrEqual(SHARP_PPI)
    }
  })

  it('reports the pixels each photo keeps per printed inch', () => {
    const images = pool(36)
    const pixels = new Map(images.map(img => [img.id, img.width * 300]))
    for (const p of spiralAlgorithm(input(36, 19, 13)).placements) {
      if (p.fit === 'cover') continue
      expect(printedPpi(p)).toBeCloseTo(pixels.get(p.imageId)! / p.rect.width, 6)
    }
  })

  it('returns everything unused when no image is big enough', () => {
    const tiny = { ...input(3, 19, 13), minImageSizeInches: 100 }
    const { placements, unusedImageIds } = spiralAlgorithm(tiny)
    expect(placements).toEqual([])
    expect(unusedImageIds).toHaveLength(3)
  })
})
