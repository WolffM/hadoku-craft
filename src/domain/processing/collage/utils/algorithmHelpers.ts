/**
 * Algorithm Helper Functions
 *
 * Shared utility functions used across all collage layout algorithms
 */

import type { ImageDimensions, AlgorithmOutput, PlacedImage, CollageRect } from '../types'

/**
 * An uploaded image is sized as if it were this many pixels per inch. It is
 * only a yardstick: a placement's scaleFactor is then inches of box per
 * source inch, and SOURCE_DPI / scaleFactor the photo's own pixels per printed inch.
 */
export const SOURCE_DPI = 300

/**
 * Filter images that are too small to be placed
 */
export function filterValidImages(
  images: ImageDimensions[],
  minImageSizeInches: number
): ImageDimensions[] {
  return images.filter(img => img.width >= minImageSizeInches && img.height >= minImageSizeInches)
}

/**
 * Calculate the coverage ratio of placements on a page
 */
export function calculateCoverage(
  placements: PlacedImage[],
  pageWidth: number,
  pageHeight: number
): number {
  const usedArea = placements.reduce((sum, p) => sum + p.rect.width * p.rect.height, 0)
  const totalArea = pageWidth * pageHeight
  return usedArea / totalArea
}

/**
 * Create an empty algorithm output (when no images can be placed)
 */
export function createEmptyOutput(images: ImageDimensions[]): AlgorithmOutput {
  return {
    placements: [],
    coverage: 0,
    unusedImageIds: images.map(i => i.id)
  }
}

export interface PixelRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * A placement's box in whole pixels. Each EDGE is rounded, not the size: two
 * boxes that share an edge in inches then share it in pixels. Rounding x and
 * width separately leaves a one-pixel white line (or overlap) between them.
 */
export function pixelRect(rect: CollageRect, dpi: number): PixelRect {
  const x = Math.round(rect.x * dpi)
  const y = Math.round(rect.y * dpi)
  return {
    x,
    y,
    width: Math.round((rect.x + rect.width) * dpi) - x,
    height: Math.round((rect.y + rect.height) * dpi) - y
  }
}
