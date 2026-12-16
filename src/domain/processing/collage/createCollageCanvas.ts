/**
 * Collage Canvas Renderer
 *
 * Creates a canvas with all images placed according to the layout algorithm
 */

import { PAPER_SIZES } from '../../constants'
import { loadImage, resizeCanvasTransparent, createBlankSheet } from '../canvasUtils'
import type { CollagePoolImage, CollageLayoutResult, CropAnchor } from '../../types'
import type { CreateCollageParams, CreateCollageResult, PlacedImage } from './types'
import { optimizeScaleFactor, imagesToDimensions } from './optimization'
import { pixelRect } from './utils'

export interface CollageProgress {
  step: number
  total: number
  message: string
}

/**
 * Create a collage canvas from a pool of images
 */
export async function createCollageCanvas(
  params: CreateCollageParams,
  onProgress?: (progress: CollageProgress) => void
): Promise<CreateCollageResult> {
  const { images, settings } = params
  const { seed } = settings

  // Helper to report progress
  const reportProgress = (step: number, total: number, message: string) => {
    onProgress?.({ step, total, message })
  }

  // Get paper dimensions
  const paperSize = PAPER_SIZES[settings.paperSize]
  const pageWidthInches = settings.landscape ? paperSize[1] : paperSize[0]
  const pageHeightInches = settings.landscape ? paperSize[0] : paperSize[1]

  // Convert images to dimensions in inches based on their native resolution
  // Assume 300 DPI as base resolution for uploaded images
  const imageDimensions = imagesToDimensions(
    images.map(img => ({
      id: img.id,
      width: img.width,
      height: img.height
    })),
    300 // Base DPI for source images
  )

  reportProgress(0, images.length + 1, 'Calculating optimal layout...')

  // Run optimization to find best scale
  const optimized = optimizeScaleFactor(
    imageDimensions,
    pageWidthInches,
    pageHeightInches,
    settings.algorithm,
    settings.gapInches,
    settings.minImageSizeInches,
    seed,
    settings.maxDownscalePercent,
    settings.normalizeImageSizes,
    { centre: settings.spiralCentre, centreShare: settings.spiralCentrePercent / 100 }
  )

  const { output, bestScale } = optimized

  // Create the layout result
  const layout: CollageLayoutResult = {
    placements: output.placements,
    coverage: output.coverage,
    unusedImageIds: output.unusedImageIds,
    scaleFactor: bestScale,
    seed
  }

  // Mark images as selected/not selected
  const placedIds = new Set(layout.placements.map(p => p.imageId))
  for (const img of images) {
    img.selected = placedIds.has(img.id)
  }

  // Create canvas at target DPI
  const canvasWidth = Math.round(pageWidthInches * settings.dpi)
  const canvasHeight = Math.round(pageHeightInches * settings.dpi)
  const canvas = createBlankSheet(canvasWidth, canvasHeight, '#ffffff')
  const ctx = canvas.getContext('2d')!

  // Create a map for quick image lookup
  const imageMap = new Map<string, CollagePoolImage>()
  for (const img of images) {
    imageMap.set(img.id, img)
  }

  // Render each placed image
  const totalPlacements = layout.placements.length
  for (let i = 0; i < layout.placements.length; i++) {
    const placement = layout.placements[i]
    const sourceImage = imageMap.get(placement.imageId)
    if (!sourceImage) continue

    reportProgress(i + 1, totalPlacements + 1, `Rendering image ${i + 1} of ${totalPlacements}...`)

    // Yield to allow UI to update
    await new Promise(resolve => setTimeout(resolve, 0))

    await renderPlacedImage(ctx, sourceImage, placement, settings.dpi, settings)
  }

  reportProgress(totalPlacements + 1, totalPlacements + 1, 'Complete!')

  return { canvas, layout }
}

async function renderPlacedImage(
  ctx: CanvasRenderingContext2D,
  source: CollagePoolImage,
  placement: PlacedImage,
  dpi: number,
  settings: { allowCropping: boolean; maxCropPercent: number; cropAnchor: CropAnchor }
): Promise<void> {
  // Convert placement rect from inches to pixels
  const {
    x: destX,
    y: destY,
    width: destWidth,
    height: destHeight
  } = pixelRect(placement.rect, dpi)
  if (destWidth <= 0 || destHeight <= 0) return

  // Load source image
  const img = await loadImage(source.dataUrl)

  // Calculate source dimensions
  let srcX = 0
  let srcY = 0
  let srcWidth = img.width
  let srcHeight = img.height

  if (placement.fit === 'cover') {
    // The layout made this box another shape than the image: fill it, centred
    const crop = calculateCrop(srcWidth, srcHeight, destWidth / destHeight, 1, 'center')
    srcX = Math.round(crop.x)
    srcY = Math.round(crop.y)
    srcWidth = Math.max(1, Math.round(crop.width))
    srcHeight = Math.max(1, Math.round(crop.height))
  } else if (settings.allowCropping && placement.cropBox) {
    srcX = placement.cropBox.sx
    srcY = placement.cropBox.sy
    srcWidth = placement.cropBox.sw
    srcHeight = placement.cropBox.sh
  } else if (settings.allowCropping) {
    // Calculate crop to fit target aspect ratio
    const targetAspect = destWidth / destHeight
    const sourceAspect = srcWidth / srcHeight

    if (Math.abs(targetAspect - sourceAspect) > 0.01) {
      const crop = calculateCrop(
        srcWidth,
        srcHeight,
        targetAspect,
        settings.maxCropPercent / 100,
        settings.cropAnchor
      )
      srcX = crop.x
      srcY = crop.y
      srcWidth = crop.width
      srcHeight = crop.height
    }
  }

  // Create a temp canvas for the source region
  const tempCanvas = document.createElement('canvas')
  tempCanvas.width = srcWidth
  tempCanvas.height = srcHeight
  const tempCtx = tempCanvas.getContext('2d')
  if (!tempCtx) return

  // Handle rotation if needed
  if (placement.rotated) {
    tempCtx.translate(srcHeight, 0)
    tempCtx.rotate(Math.PI / 2)
    tempCtx.drawImage(img, -srcX, -srcY)
  } else {
    tempCtx.drawImage(img, -srcX, -srcY)
  }

  // Lanczos resize via shared pica (preserves alpha)
  const destCanvas = await resizeCanvasTransparent(tempCanvas, destWidth, destHeight)
  ctx.drawImage(destCanvas, destX, destY)
}

interface CropResult {
  x: number
  y: number
  width: number
  height: number
}

function calculateCrop(
  sourceWidth: number,
  sourceHeight: number,
  targetAspect: number,
  maxCropRatio: number,
  anchor: CropAnchor
): CropResult {
  const sourceAspect = sourceWidth / sourceHeight

  let cropWidth = sourceWidth
  let cropHeight = sourceHeight

  if (targetAspect > sourceAspect) {
    // Target is wider - crop height
    const idealHeight = sourceWidth / targetAspect
    const maxCrop = sourceHeight * maxCropRatio
    cropHeight = Math.max(idealHeight, sourceHeight - maxCrop)
  } else {
    // Target is taller - crop width
    const idealWidth = sourceHeight * targetAspect
    const maxCrop = sourceWidth * maxCropRatio
    cropWidth = Math.max(idealWidth, sourceWidth - maxCrop)
  }

  // Calculate offset based on anchor
  let x = 0
  let y = 0
  const xRemaining = sourceWidth - cropWidth
  const yRemaining = sourceHeight - cropHeight

  switch (anchor) {
    case 'center':
      x = xRemaining / 2
      y = yRemaining / 2
      break
    case 'top':
      x = xRemaining / 2
      y = 0
      break
    case 'bottom':
      x = xRemaining / 2
      y = yRemaining
      break
    case 'left':
      x = 0
      y = yRemaining / 2
      break
    case 'right':
      x = xRemaining
      y = yRemaining / 2
      break
    case 'top-left':
      x = 0
      y = 0
      break
    case 'top-right':
      x = xRemaining
      y = 0
      break
    case 'bottom-left':
      x = 0
      y = yRemaining
      break
    case 'bottom-right':
      x = xRemaining
      y = yRemaining
      break
  }

  return { x, y, width: cropWidth, height: cropHeight }
}
