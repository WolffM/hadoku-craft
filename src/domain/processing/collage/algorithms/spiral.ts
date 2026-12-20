/**
 * Spiral Algorithm
 *
 * Lays images in strips around the page, top -> right -> bottom -> left, each
 * ring inside the last. What happens in the middle is the caller's choice:
 *
 * - `tiles`: the last few images close it, as rows or columns
 * - `hero`:  one image is held back and takes the whole middle
 * - `empty`: the rings stop short and the middle is left blank
 *
 * Every strip is JUSTIFIED: its images share one thickness, chosen so that
 * together they span the strip's whole length. A strip is therefore an exact
 * rectangle, which is what keeps the next strip from overlapping it and leaves
 * no ragged white between rings.
 *
 * An image is never rotated, and in the rings it keeps its exact shape. Strips
 * of fixed shapes cannot also be made to meet in the middle, so the images that
 * close it (the last tiles, or the hero) are trimmed a little instead: their
 * boxes are stretched to the space left and marked `fit: 'cover'`, which has
 * the renderer crop the photo to its box. Without that the middle floats in
 * the space with a white line down each side.
 *
 * The layout picks every size itself, by trying a range of ring thicknesses and
 * keeping the one that scores best. An image's pixel count then decides which
 * box it gets: among photos of one shape the bigger boxes go to the photos with
 * more pixels, since a big photo can be shrunk further before it goes soft, and
 * a layout that prints any photo under SHARP_PPI loses score for it.
 */

import type { SpiralCentre } from '../../../types'
import type { AlgorithmInput, AlgorithmOutput, PlacedImage, ImageDimensions } from '../types'
import { SeededRandom } from '../randomization'
import { filterValidImages, calculateCoverage, createEmptyOutput, SOURCE_DPI } from '../utils'

type Edge = 'top' | 'right' | 'bottom' | 'left'

const EDGES: readonly Edge[] = ['top', 'right', 'bottom', 'left']

/** Outer-ring thickness candidates, as a fraction of the page's short side. */
const THICKNESS_STEPS = 96
const MIN_THICKNESS_FRACTION = 0.06
const MAX_THICKNESS_FRACTION = 0.5

/** Each strip's thickness as a multiple of the one before it (1 = all alike). */
const DECAYS = [1.06, 1.03, 1, 0.97, 0.94, 0.9, 0.85] as const

/** `tiles`: the middle is closed as soon as the remaining images fill it this well... */
const GOOD_CENTRE_FIT = 0.97

/**
 * ...but only once the rings have taken most of the pool. Without this the best
 * cover is often no ring at all, just rows, and the result is not a spiral.
 */
const MAX_CENTRE_SHARE = 0.25

/**
 * The most of a photo's width or height that may be trimmed to close the
 * middle. A middle that would need more keeps its shapes and shows white.
 */
const MAX_TRIM = 0.15

/** What a candidate loses per doubling of its biggest tile over its smallest. */
const UNEVEN_PENALTY = 0.05
/** What it loses per page-fraction its middle is off the wanted size. */
const CENTRE_SIZE_PENALTY = 3
/** What it loses per page-fraction its middle sits off the page's centre. */
const OFF_CENTRE_PENALTY = 2

/** A photo printed with at least this many of its own pixels per inch looks sharp. */
export const SHARP_PPI = 200
/** What a candidate loses per halving of its softest photo's pixels per inch below SHARP_PPI. */
const SOFT_PENALTY = 1

/** What a candidate gains per page-fraction of images, where cover is scored. */
const COVER_WEIGHT = 5

/** A page covered to within this is covered: the rest is float noise. */
const FULL_COVER_SLACK = 1e-9

export const DEFAULT_SPIRAL_CENTRE_SHARE = 0.25

interface Bounds {
  left: number
  top: number
  right: number
  bottom: number
}

interface Layout {
  placements: PlacedImage[]
  /** How many of the placements are compared for evenness: all but a hero. */
  evenCount: number
  /** The middle: the hero's box, or the blank left by `empty`. */
  centre: Bounds | null
  /** Square inches of photo cropped away to close the middle. */
  trimmed: number
}

interface Candidate {
  placements: PlacedImage[]
  score: number
  meetsMinSize: boolean
  /** `tiles` and `hero`: no white is left anywhere. Always true for `empty`. */
  closed: boolean
}

export function spiralAlgorithm(input: AlgorithmInput): AlgorithmOutput {
  const { images, pageWidth, pageHeight, gapInches, minImageSizeInches, seed } = input
  const centre: SpiralCentre = input.spiral?.centre ?? 'tiles'
  const centreShare = input.spiral?.centreShare ?? DEFAULT_SPIRAL_CENTRE_SHARE
  const validImages = filterValidImages(images, minImageSizeInches)

  if (validImages.length === 0) {
    return createEmptyOutput(images)
  }

  // The seed decides which image goes where, and nothing else does
  const queue = new SeededRandom(seed).shuffle([...validImages])
  const shortSide = Math.min(pageWidth, pageHeight)
  const pageArea = pageWidth * pageHeight

  let best: Candidate | null = null

  for (const decay of DECAYS) {
    for (let step = 0; step < THICKNESS_STEPS * EDGES.length; step++) {
      // Every thickness is tried starting from each edge in turn
      const firstEdge = step % EDGES.length
      const thicknessStep = Math.floor(step / EDGES.length)
      const fraction =
        MIN_THICKNESS_FRACTION +
        ((MAX_THICKNESS_FRACTION - MIN_THICKNESS_FRACTION) * thicknessStep) / (THICKNESS_STEPS - 1)
      const layout = layOut(
        queue,
        pageWidth,
        pageHeight,
        gapInches,
        fraction * shortSide,
        decay,
        firstEdge,
        centre
      )
      if (layout === null) continue
      sharpen(layout, queue)

      const candidate: Candidate = {
        placements: layout.placements,
        score: score(layout, pageWidth, pageHeight, pageArea, centre, centreShare),
        meetsMinSize: layout.placements.every(
          p => Math.min(p.rect.width, p.rect.height) >= minImageSizeInches
        ),
        closed:
          centre === 'empty' ||
          gapInches > 0 ||
          calculateCoverage(layout.placements, pageWidth, pageHeight) > 1 - FULL_COVER_SLACK
      }
      if (best === null || isBetter(candidate, best)) {
        best = candidate
      }
    }
  }

  // No thickness leaves a middle (a pool of one or two): plain tiles always work
  if (best === null) {
    return centre === 'tiles'
      ? createEmptyOutput(images)
      : spiralAlgorithm({ ...input, spiral: { centre: 'tiles', centreShare } })
  }

  const placedIds = new Set(best.placements.map(p => p.imageId))

  return {
    placements: best.placements,
    coverage: calculateCoverage(best.placements, pageWidth, pageHeight),
    unusedImageIds: images.filter(img => !placedIds.has(img.id)).map(img => img.id)
  }
}

/**
 * A layout that respects the minimum image size beats one that does not; then
 * one with no white beats one with a sliver of it, which the eye finds first.
 */
function isBetter(a: Candidate, b: Candidate): boolean {
  if (a.meetsMinSize !== b.meetsMinSize) return a.meetsMinSize
  if (a.closed !== b.closed) return a.closed
  return a.score > b.score
}

function area(p: PlacedImage): number {
  return p.rect.width * p.rect.height
}

/**
 * Higher is better. Every mode wants tiles of like size (a hero aside). `tiles` and
 * `hero` then want the page covered by untrimmed photo; `hero` and `empty` want the middle at the
 * asked size and in the centre of the page. `empty` does not score cover: its
 * rings always tile everything but the hole.
 */
function score(
  layout: Layout,
  pageWidth: number,
  pageHeight: number,
  pageArea: number,
  centre: SpiralCentre,
  centreShare: number
): number {
  const tiles = layout.placements.slice(0, layout.evenCount).map(area)
  const uneven = tiles.length > 1 ? Math.log2(Math.max(...tiles) / Math.min(...tiles)) : 0
  let total = -UNEVEN_PENALTY * uneven

  const softest = Math.min(...layout.placements.map(printedPpi))
  if (softest < SHARP_PPI) total -= SOFT_PENALTY * Math.log2(SHARP_PPI / softest)

  if (centre !== 'empty') {
    // Photo trimmed away counts like white: neither shows any picture
    const covered = calculateCoverage(layout.placements, pageWidth, pageHeight)
    total += COVER_WEIGHT * (covered - layout.trimmed / pageArea)
  }

  if (layout.centre !== null) {
    const { left, top, right, bottom } = layout.centre
    const share = ((right - left) * (bottom - top)) / pageArea
    const offCentre =
      Math.abs((left + right) / 2 - pageWidth / 2) / pageWidth +
      Math.abs((top + bottom) / 2 - pageHeight / 2) / pageHeight
    total -= CENTRE_SIZE_PENALTY * Math.abs(share - centreShare)
    total -= OFF_CENTRE_PENALTY * offCentre
  }

  return total
}

/** How many of the photo's own pixels land on each printed inch of its box. */
export function printedPpi(placed: PlacedImage): number {
  return SOURCE_DPI / placed.scaleFactor
}

/**
 * Hand the boxes out again among photos of one shape: the biggest box to the
 * photo with the most pixels, and so on down. Shapes are untouched, so nothing
 * moves on the page but which photo sits where. A hero keeps its box.
 */
function sharpen(layout: Layout, images: ImageDimensions[]): void {
  const byId = new Map(images.map(img => [img.id, img]))
  const sameShape = new Map<string, number[]>()
  for (let i = 0; i < layout.evenCount; i++) {
    const key = byId.get(layout.placements[i].imageId)!.aspectRatio.toFixed(6)
    sameShape.set(key, [...(sameShape.get(key) ?? []), i])
  }

  for (const slots of sameShape.values()) {
    if (slots.length < 2) continue
    // Ties keep the order the seed dealt: both sorts are stable
    const boxes = [...slots].sort((a, b) => area(layout.placements[b]) - area(layout.placements[a]))
    const photos = slots
      .map(i => byId.get(layout.placements[i].imageId)!)
      .sort((a, b) => b.area - a.area)
    const rects = boxes.map(i => layout.placements[i].rect)
    boxes.forEach((slot, rank) => {
      const { x, y, width, height } = rects[rank]
      layout.placements[slot] = place(photos[rank], x, y, width, height)
    })
  }
}

/**
 * One full layout for a given outer-ring thickness, placing every image. Null
 * when this thickness cannot leave the middle the mode asks for.
 */
function layOut(
  images: ImageDimensions[],
  pageWidth: number,
  pageHeight: number,
  gap: number,
  outerThickness: number,
  decay: number,
  firstEdge: number,
  centre: SpiralCentre
): Layout | null {
  const placements: PlacedImage[] = []
  const bounds: Bounds = { left: 0, top: 0, right: pageWidth, bottom: pageHeight }
  const hero = centre === 'hero' ? pickHero(images, pageWidth, pageHeight) : null
  const ringImages = hero === null ? images : images.filter(img => img !== hero)
  let next = 0
  let thickness = outerThickness

  for (let turn = 0; next < ringImages.length; turn++) {
    const remaining = ringImages.slice(next)
    const edge = EDGES[(firstEdge + turn) % EDGES.length]

    if (centre === 'tiles') {
      const fewEnough = remaining.length <= Math.max(1, ringImages.length * MAX_CENTRE_SHARE)
      const closing = fewEnough ? fillCentre(remaining, bounds, gap) : null
      const count =
        closing !== null && closing.fit >= GOOD_CENTRE_FIT
          ? 0
          : stripCount(remaining, edge, bounds, gap, thickness)

      if (count === 0) {
        // Well filled, or no strip fits here any more: the rest closes the middle
        const fill = closing ?? fillCentre(remaining, bounds, gap)
        placements.push(...fill.placements)
        return { placements, evenCount: placements.length, centre: null, trimmed: fill.trimmed }
      }
      placements.push(...placeStrip(remaining.slice(0, count), edge, bounds, gap))
      next += count
    } else {
      // The last strip takes whatever is left, at whatever thickness that needs
      const count = stripCount(remaining, edge, bounds, gap, thickness) || remaining.length
      const strip = remaining.slice(0, count)
      if (stripThickness(strip, edge, bounds, gap) + gap >= edgeDepth(edge, bounds)) return null
      placements.push(...placeStrip(strip, edge, bounds, gap))
      next += count
    }
    thickness *= decay
  }

  if (centre === 'tiles') {
    return { placements, evenCount: placements.length, centre: null, trimmed: 0 }
  }
  if (bounds.right <= bounds.left || bounds.bottom <= bounds.top) return null

  const evenCount = placements.length
  if (hero === null) return { placements, evenCount, centre: { ...bounds }, trimmed: 0 }

  const heroBox = heroBounds(hero, bounds)
  const width = heroBox.right - heroBox.left
  const height = heroBox.bottom - heroBox.top
  const heroPlacement = place(hero, heroBox.left, heroBox.top, width, height)
  placements.push(heroPlacement)
  return {
    placements,
    evenCount,
    centre: heroBox,
    trimmed: width * height * trimOf(heroPlacement, hero)
  }
}

/**
 * The first image the seed dealt that lies the way the page does, so the hero
 * can fill a middle of the page's own proportions, and that has at least the
 * pool's median pixel count. Any image when none does.
 */
function pickHero(images: ImageDimensions[], pageWidth: number, pageHeight: number) {
  const pageIsWide = pageWidth >= pageHeight
  const lying = images.filter(img => img.width >= img.height === pageIsWide)
  // The hero is shrunk least of all, so it is not one of the pool's smaller photos
  const areas = images.map(img => img.area).sort((a, b) => a - b)
  const median = areas[Math.floor(areas.length / 2)]
  return lying.find(img => img.area >= median) ?? lying[0] ?? images[0]
}

/**
 * The hero's box: the whole middle when trimming the photo to it stays within
 * MAX_TRIM, else the largest box of the nearest allowed shape, centred.
 */
function heroBounds(img: ImageDimensions, bounds: Bounds): Bounds {
  const boundsWidth = bounds.right - bounds.left
  const boundsHeight = bounds.bottom - bounds.top
  const shape = img.width / img.height
  const boxShape = Math.min(
    Math.max(boundsWidth / boundsHeight, shape * (1 - MAX_TRIM)),
    shape / (1 - MAX_TRIM)
  )
  const height = Math.min(boundsHeight, boundsWidth / boxShape)
  const width = height * boxShape
  const left = (bounds.left + bounds.right - width) / 2
  const top = (bounds.top + bounds.bottom - height) / 2
  return { left, top, right: left + width, bottom: top + height }
}

/** The justified thickness of these images laid as one strip on an edge. */
function stripThickness(
  images: ImageDimensions[],
  edge: Edge,
  bounds: Bounds,
  gap: number
): number {
  const ratioSum = images.reduce((sum, img) => sum + alongRatio(img, edge), 0)
  return justifiedThickness(ratioSum, images.length, edgeLength(edge, bounds), gap)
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
  const thickness = stripThickness(images, edge, bounds, gap)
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

/** A box whose shape is not the image's own is filled by cropping the image. */
function place(
  img: ImageDimensions,
  x: number,
  y: number,
  width: number,
  height: number
): PlacedImage {
  const placed: PlacedImage = {
    imageId: img.id,
    rect: { x, y, width, height },
    scaleFactor: Math.max(width / img.width, height / img.height),
    rotated: false
  }
  if (trimOf(placed, img) > SAME_SHAPE) placed.fit = 'cover'
  return placed
}

/** Shapes this close are the same shape: the difference is float noise. */
const SAME_SHAPE = 1e-9

/** 0-1: the share of the image that cropping it to its box cuts away. */
function trimOf(placed: PlacedImage, img: ImageDimensions): number {
  const box = placed.rect.width / placed.rect.height
  const shape = img.width / img.height
  return 1 - Math.min(box / shape, shape / box)
}

interface CentreFill {
  placements: PlacedImage[]
  /** 0-1: how much of the middle the images cover, untrimmed, along its worse-fitting axis. */
  fit: number
  /** Square inches of photo cropped away to make the images fill the middle. */
  trimmed: number
}

/**
 * Close the middle with every remaining image, as justified rows or justified
 * columns, whichever comes nearest to filling it. The bands are then made
 * thicker or thinner until they fill it exactly, each image trimmed to its new
 * box. When that would trim more than MAX_TRIM the shapes are kept instead and
 * the block is centred, shrunk if it would otherwise spill out.
 */
function fillCentre(images: ImageDimensions[], bounds: Bounds, gap: number): CentreFill {
  let best: CentreFill = { placements: [], fit: 0, trimmed: 0 }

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
  if (thicknesses.some(t => t <= 0) || stack <= stackGaps) {
    return { placements: [], fit: 0, trimmed: 0 }
  }

  // What the bands' thickness must be multiplied by to pile up to the middle exactly
  const stretch = (stack - stackGaps) / (total - stackGaps)
  let fit = Math.min(stretch, 1 / stretch)
  const exact = fit >= 1 - MAX_TRIM
  // The images' own lengths along the band; stretched bands keep them
  const lengths = thicknesses

  if (exact) {
    thicknesses = thicknesses.map(t => t * stretch)
    total = stack
  } else if (total > stack) {
    // Too deep: narrow every band by the same amount until the pile fits
    const shrink = (stack - stackGaps) / (total - stackGaps)
    const inner = bands.map(band => span - (band.length - 1) * gap)
    bandSpan = Math.min(...bands.map((band, i) => inner[i] * shrink + (band.length - 1) * gap))
    thicknesses = thicknessAt(bandSpan)
    total = thicknesses.reduce((sum, t) => sum + t, 0) + stackGaps
    fit = bandSpan / span
  }
  const alongThickness = exact ? lengths : thicknesses

  const placements: PlacedImage[] = []
  const spanStart = (rows ? bounds.left : bounds.top) + (span - bandSpan) / 2
  let stackCursor = (rows ? bounds.top : bounds.left) + (stack - total) / 2

  bands.forEach((band, i) => {
    let spanCursor = spanStart
    for (const img of band) {
      const along = alongRatio(img, edge) * alongThickness[i]
      placements.push(
        rows
          ? place(img, spanCursor, stackCursor, along, thicknesses[i])
          : place(img, stackCursor, spanCursor, thicknesses[i], along)
      )
      spanCursor += along + gap
    }
    stackCursor += thicknesses[i] + gap
  })

  const trimmed = exact ? span * stack * (1 - fit) : 0
  return { placements, fit, trimmed }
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
