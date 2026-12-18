/**
 * Runtime environment probe. Picks a quality tier from what the machine
 * reports. `?safe=1` forces the most conservative tier.
 */

export type QualityTier = 'safe' | 'standard' | 'high';

const params = new URLSearchParams(window.location.search);

export const prefersReducedMotion = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const isSafeMode = (): boolean => params.get('safe') === '1';

/** Phone or tablet: coarse pointer with no hover. Avoids user-agent parsing. */
export const isTouchPrimary = (): boolean =>
  window.matchMedia('(pointer: coarse) and (hover: none)').matches;

/** `?quality=safe|standard|high` overrides the probe. */
function requestedTier(): QualityTier | null {
  const value = params.get('quality');
  return value === 'safe' || value === 'standard' || value === 'high' ? value : null;
}

function createProbeContext(): WebGL2RenderingContext | null {
  try {
    return document.createElement('canvas').getContext('webgl2');
  } catch {
    return null;
  }
}

/** CPU renderers Chrome falls back to when the GPU driver is missing or blocked. */
const SOFTWARE_RENDERER = /swiftshader|basic render|llvmpipe|softpipe/i;

function detectSoftwareRendering(gl: WebGL2RenderingContext | null): boolean {
  if (!gl) return false;
  try {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    if (!info) return false;
    return SOFTWARE_RENDERER.test(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)));
  } catch {
    return false;
  }
}

const probeContext = createProbeContext();

export const supportsWebGL = probeContext !== null;

export const softwareRendering = detectSoftwareRendering(probeContext);

// The probe has answered. Holding its context costs GPU memory for the page's life.
probeContext?.getExtension('WEBGL_lose_context')?.loseContext();

export function detectQualityTier(): QualityTier {
  const requested = requestedTier();
  if (requested) return requested;

  if (isSafeMode() || prefersReducedMotion() || !supportsWebGL || softwareRendering) return 'safe';

  /*
   * Phones and tablets always get `safe`. An 8-core phone passes the core and
   * memory check below, and the `high` tier then exhausts its GPU.
   */
  if (isTouchPrimary()) return 'safe';

  const cores = navigator.hardwareConcurrency ?? 4;
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 4;

  /*
   * Display size is ignored. `QualitySettings.maxRenderPixels` caps the drawing
   * buffer, so the external display only changes scaling and never the tier.
   */
  if (cores >= 8 && memory >= 8) return 'high';
  return 'standard';
}

export const qualityTier: QualityTier = detectQualityTier();

/** Maximum renderer pixel ratio per tier. */
export const maxPixelRatio: number =
  qualityTier === 'high' ? 2 : qualityTier === 'standard' ? 1.5 : 1;

/**
 * Phones and tablets show the 3D world as pre-rendered video: a GPU-class
 * frame costs them seconds, and iOS kills the tab. `?backdrop=video` forces it
 * on desktop.
 */
export const videoBackdrop: boolean =
  isTouchPrimary() || params.get('backdrop') === 'video';
