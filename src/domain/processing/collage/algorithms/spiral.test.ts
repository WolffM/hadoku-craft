import { describe, it, expect } from 'vitest'
import { spiralAlgorithm } from './spiral'
import { imagesToDimensions } from '../optimization'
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

function input(count: number, pageWidth: number, pageHeight: number, seed = 1): AlgorithmInput {
  return {
    images: pool(count),
    pageWidth,
    pageHeight,
    gapInches: 0.0625,
    minImageSizeInches: 1,
    seed
  }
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

describe('spiralAlgorithm', () => {
  for (const page of PAGES) {
    for (const count of COUNTS) {
      const run = () => spiralAlgorithm(input(count, page.width, page.height))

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

      it(`keeps every aspect ratio on ${page.name} with ${count}`, () => {
        const shapes = new Map(pool(count).map(img => [img.id, img.aspectRatio]))
        for (const p of run().placements) {
          expect(p.rect.width / p.rect.height).toBeCloseTo(shapes.get(p.imageId)!, 6)
          expect(p.rotated).toBe(false)
        }
      })
    }
  }

  it('reports the area it really covers', () => {
    const { placements, coverage } = spiralAlgorithm(input(36, 19, 13))
    const area = placements.reduce((sum, p) => sum + p.rect.width * p.rect.height, 0)
    expect(coverage).toBeCloseTo(area / (19 * 13), 9)
    expect(coverage).toBeLessThanOrEqual(1)
  })

  it('covers at least 90% of a 13x19 sheet with a 36-photo pool, either way up', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      expect(spiralAlgorithm(input(36, 19, 13, seed)).coverage).toBeGreaterThan(0.9)
      expect(spiralAlgorithm(input(36, 13, 19, seed)).coverage).toBeGreaterThan(0.9)
    }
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

  it('gives the same layout for the same seed and a different one for another', () => {
    const a = spiralAlgorithm(input(36, 19, 13, 7))
    const b = spiralAlgorithm(input(36, 19, 13, 7))
    const c = spiralAlgorithm(input(36, 19, 13, 8))
    expect(a).toEqual(b)
    expect(a.placements.map(p => p.imageId)).not.toEqual(c.placements.map(p => p.imageId))
  })

  it('returns everything unused when no image is big enough', () => {
    const tiny = { ...input(3, 19, 13), minImageSizeInches: 100 }
    const { placements, unusedImageIds } = spiralAlgorithm(tiny)
    expect(placements).toEqual([])
    expect(unusedImageIds).toHaveLength(3)
  })
})
