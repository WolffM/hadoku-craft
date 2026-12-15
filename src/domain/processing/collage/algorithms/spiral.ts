/**
 * Spiral Algorithm
 *
 * Lays images in strips around the page, top -> right -> bottom -> left, each
 * ring inside the last, and closes the middle with whatever is left.
 *
 * Every strip is JUSTIFIED: its images share one thickness, chosen so that
 * together they span the strip's whole length. A strip is therefore an exact
 * rectangle, which is what keeps the next strip from overlapping it and leaves
 * no ragged white between rings.
 *
 * An image keeps its aspect ratio and is never rotated. Its incoming size is
 * not used, only its shape: the layout picks every size itself, by trying a
 * range of ring thicknesses and keeping the one that covers the most page.
 */

import type { AlgorithmInput, AlgorithmOutput, PlacedImage, ImageDimensions } from '../types'
import { SeededRandom, biasedShuffleByArea } from '../randomization'
import { filterValidImages, calculateCoverage, createEmptyOutput } from '../utils'

type Edge = 'top' | 'right' | 'bottom' | 'left'

const EDGES: readonly Edge[] = ['top', 'right', 'bottom', 'left']

/** Outer-ring thickness candidates, as a fraction of the page's short side. */
const THICKNESS_STEPS = 48
const MIN_THICKNESS_FRACTION = 0.08
const MAX_THICKNESS_FRACTION = 0.5

/** How much thinner each strip is than the one before it (1 = all alike). */
const DECAYS = [1, 0.97, 0.94, 0.9, 0.85] as const

/** The middle is closed as soon as the remaining images fill it this well... */
const GOOD_CENTRE_FIT = 0.97

/**
 * ...but only once the rings have taken most of the pool. Without this the best
 * cover is often no ring at all, just rows, and the result is not a spiral.
 */
const MAX_CENTRE_SHARE = 0.25

interface Bounds {
  left: number
  top: number
  right: number
  bottom: number
}

interface Candidate {
  placements: PlacedImage[]
  coverage: number
  meetsMinSize: boolean
}

export function spiralAlgorithm(input: AlgorithmInput): AlgorithmOutput {
  const { images, pageWidth, pageHeight, gapInches, minImageSizeInches, seed } = input
  const validImages = filterValidImages(images, minImageSizeInches)

  if (validImages.length === 0) {
    return createEmptyOutput(images)
  }

  // Larger images first, so they land on the outer rings
  const queue = biasedShuffleByArea(validImages, new SeededRandom(seed), 0.9)
  const shortSide = Math.min(pageWidth, pageHeight)

  let best: Candidate | null = null

  for (const decay of DECAYS) {
    for (let step = 0; step < THICKNESS_STEPS; step++) {
      const fraction =
        MIN_THICKNESS_FRACTION +
        ((MAX_THICKNESS_FRACTION - MIN_THICKNESS_FRACTION) * step) / (THICKNESS_STEPS - 1)
      const placements = layOut(
        queue,
        pageWidth,
        pageHeight,
        gapInches,
        fraction * shortSide,
        decay
      )
      const candidate: Candidate = {
        placements,
        coverage: calculateCoverage(placements, pageWidth, pageHeight),
        meetsMinSize: placements.every(
          p => Math.min(p.rect.width, p.rect.height) >= minImageSizeInches
        )
      }
      if (best === null || isBetter(candidate, best)) {
        best = candidate
      }
    }
  }

  const placedIds = new Set(best?.placements.map(p => p.imageId))

  return {
    placements: best?.placements ?? [],
    coverage: best?.coverage ?? 0,
    unusedImageIds: images.filter(img => !placedIds.has(img.id)).map(img => img.id)
  }
}

/** A layout that respects the minimum image size beats one that does not. */
function isBetter(a: Candidate, b: Candidate): boolean {
  if (a.meetsMinSize !== b.meetsMinSize) return a.meetsMinSize
  return a.coverage > b.coverage
}

/**
 * One full layout for a given outer-ring thickness. Always places every image.
 */
function layOut(
  images: ImageDimensions[],
  pageWidth: number,
  pageHeight: number,
  gap: number,
  outerThickness: number,
  decay: number
): PlacedImage[] {
  const placements: PlacedImage[] = []
  const bounds: Bounds = { left: 0, top: 0, right: pageWidth, bottom: pageHeight }
  let next = 0
  let thickness = outerThickness

  for (let turn = 0; next < images.length; turn++) {
    const remaining = images.slice(next)
    const fewEnough = remaining.length <= Math.max(1, images.length * MAX_CENTRE_SHARE)

    if (fewEnough) {
      const centre = fillCentre(remaining, bounds, gap)
      if (centre.fit >= GOOD_CENTRE_FIT) {
        placements.push(...centre.placements)
        break
      }
    }

    const edge = EDGES[turn % EDGES.length]
    const count = stripCount(remaining, edge, bounds, gap, thickness)

    if (count === 0) {
      // No strip fits here any more: the rest closes the middle as well as it can
      placements.push(...fillCentre(remaining, bounds, gap).placements)
      break
    }

    placements.push(...placeStrip(remaining.slice(0, count), edge, bounds, gap))
    next += count
    thickness *= decay
  }

  return placements
}

/** Length of an image along a strip, per unit of the strip's thickness. */
function alongRatio(img: ImageDimensions, edge: Edge): number {
  return edge === 'top' || edge === 'bottom' ? img.width / img.height : img.height / img.width
}

function edgeLength(edge: Edge, bounds: Bounds): number {
  return edge === 'top' || edge === 'bottom'
    ? bounds.right - bounds.left
    : bounds.bottom - bounds.top
}

function edgeDepth(edge: Edge, bounds: Bounds): number {
  return edge === 'top' || edge === 'bottom'
    ? bounds.bottom - bounds.top
    : bounds.right - bounds.left
}

/** The one thickness at which these images, side by side, span `length` exactly. */
function justifiedThickness(ratioSum: number, count: number, length: number, gap: number): number {
  return (length - (count - 1) * gap) / ratioSum
}

/**
 * How many images from the front of the queue make the strip whose justified
 * thickness is nearest the target. 0 when no strip can be made: the queue runs
 * out before the strip is thin enough, or the strip would be deeper than the
 * space left and leave nothing for the images after it.
 */
function stripCount(
  images: ImageDimensions[],
  edge: Edge,
  bounds: Bounds,
  gap: number,
  target: number
): number {
  const length = edgeLength(edge, bounds)
  const depth = edgeDepth(edge, bounds)
  let ratioSum = 0
  let previous = Infinity

  for (let count = 1; count <= images.length; count++) {
    ratioSum += alongRatio(images[count - 1], edge)
    const thickness = justifiedThickness(ratioSum, count, length, gap)
    if (thickness <= 0) return 0

    if (thickness <= target) {
      // Between this count and one fewer, take the thickness nearer the target
      const chosen =
        count > 1 && previous / target < target / thickness
          ? { count: count - 1, thickness: previous }
          : { count, thickness }
      const leavesRoom = chosen.count === images.length || chosen.thickness + gap < depth
      return leavesRoom && chosen.thickness <= depth ? chosen.count : 0
    }
    previous = thickness
  }

  return 0
}

/** Place a justified strip on an edge and pull that edge of the bounds inward. */
function placeStrip(
  images: ImageDimensions[],
  edge: Edge,
  bounds: Bounds,
  gap: number
): PlacedImage[] {
  const ratioSum = images.reduce((sum, img) => sum + alongRatio(img, edge), 0)
  const thickness = justifiedThickness(ratioSum, images.length, edgeLength(edge, bounds), gap)
  const placements: PlacedImage[] = []

  // top runs left to right, right runs top to bottom, bottom runs right to
  // left, left runs bottom to top: the direction a spiral travels
  let cursor = edge === 'top' ? bounds.left : edge === 'right' ? bounds.top : 0
  if (edge === 'bottom') cursor = bounds.right
  if (edge === 'left') cursor = bounds.bottom

  for (const img of images) {
    const along = alongRatio(img, edge) * thickness

    switch (edge) {
      case 'top':
        placements.push(place(img, cursor, bounds.top, along, thickness))
        cursor += along + gap
        break
      case 'right':
        placements.push(place(img, bounds.right - thickness, cursor, thickness, along))
        cursor += along + gap
        break
      case 'bottom':
        placements.push(place(img, cursor - along, bounds.bottom - thickness, along, thickness))
        cursor -= along + gap
        break
      case 'left':
        placements.push(place(img, bounds.left, cursor - along, thickness, along))
        cursor -= along + gap
        break
    }
  }

  switch (edge) {
    case 'top':
      bounds.top += thickness + gap
      break
    case 'right':
      bounds.right -= thickness + gap
      break
    case 'bottom':
      bounds.bottom -= thickness + gap
      break
    case 'left':
      bounds.left += thickness + gap
      break
  }

  return placements
}

function place(
  img: ImageDimensions,
  x: number,
  y: number,
  width: number,
  height: number
): PlacedImage {
  return {
    imageId: img.id,
    rect: { x, y, width, height },
    scaleFactor: width / img.width,
    rotated: false
  }
}

interface CentreFill {
  placements: PlacedImage[]
  /** 0-1: how much of the middle the images cover along its worse-fitting axis. */
  fit: number
}

/**
 * Close the middle with every remaining image, as justified rows or justified
 * columns, whichever comes nearest to filling it. The block is centred, and
 * shrunk when it would otherwise spill out.
 */
function fillCentre(images: ImageDimensions[], bounds: Bounds, gap: number): CentreFill {
  let best: CentreFill = { placements: [], fit: 0 }

  for (const stacked of ['rows', 'columns'] as const) {
    for (let bands = 1; bands <= images.length; bands++) {
      const fill = fillCentreWith(images, bounds, gap, stacked, bands)
      if (fill.fit > best.fit) best = fill
    }
  }

  return best
}

function fillCentreWith(
  images: ImageDimensions[],
  bounds: Bounds,
  gap: number,
  stacked: 'rows' | 'columns',
  bandCount: number
): CentreFill {
  const rows = stacked === 'rows'
  const edge: Edge = rows ? 'top' : 'left'
  // `span` is the direction a band runs in, `stack` the direction bands pile up
  const span = rows ? bounds.right - bounds.left : bounds.bottom - bounds.top
  const stack = rows ? bounds.bottom - bounds.top : bounds.right - bounds.left
  const bands = splitEvenly(images, bandCount, img => alongRatio(img, edge))
  const stackGaps = (bands.length - 1) * gap

  const thicknessAt = (bandSpan: number) =>
    bands.map(band =>
      justifiedThickness(
        band.reduce((sum, img) => sum + alongRatio(img, edge), 0),
        band.length,
        bandSpan,
        gap
      )
    )

  let bandSpan = span
  let thicknesses = thicknessAt(bandSpan)
  let total = thicknesses.reduce((sum, t) => sum + t, 0) + stackGaps
  if (thicknesses.some(t => t <= 0) || stack <= stackGaps) return { placements: [], fit: 0 }

  let fit = total / stack
  if (total > stack) {
    // Too deep: narrow every band by the same amount until the pile fits
    const shrink = (stack - stackGaps) / (total - stackGaps)
    const inner = bands.map(band => span - (band.length - 1) * gap)
    bandSpan = Math.min(...bands.map((band, i) => inner[i] * shrink + (band.length - 1) * gap))
    thicknesses = thicknessAt(bandSpan)
    total = thicknesses.reduce((sum, t) => sum + t, 0) + stackGaps
    fit = bandSpan / span
  }

  const placements: PlacedImage[] = []
  const spanStart = (rows ? bounds.left : bounds.top) + (span - bandSpan) / 2
  let stackCursor = (rows ? bounds.top : bounds.left) + (stack - total) / 2

  bands.forEach((band, i) => {
    let spanCursor = spanStart
    for (const img of band) {
      const along = alongRatio(img, edge) * thicknesses[i]
      placements.push(
        rows
          ? place(img, spanCursor, stackCursor, along, thicknesses[i])
          : place(img, stackCursor, spanCursor, thicknesses[i], along)
      )
      spanCursor += along + gap
    }
    stackCursor += thicknesses[i] + gap
  })

  return { placements, fit }
}

/** Cut a list into `count` consecutive runs of roughly equal total weight. */
function splitEvenly<T>(items: T[], count: number, weight: (item: T) => number): T[][] {
  const total = items.reduce((sum, item) => sum + weight(item), 0)
  const runs: T[][] = []
  let run: T[] = []
  let runningWeight = 0

  items.forEach((item, index) => {
    run.push(item)
    runningWeight += weight(item)
    const runsLeft = count - runs.length - 1
    const itemsLeft = items.length - index - 1
    const reachedShare = runningWeight >= (total * (runs.length + 1)) / count
    if (runsLeft > 0 && (reachedShare || itemsLeft === runsLeft)) {
      runs.push(run)
      run = []
    }
  })
  if (run.length > 0) runs.push(run)

  return runs
}

export default spiralAlgorithm
