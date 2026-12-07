import type {
  WalkaroundCompassSector,
  WalkaroundKeyframeSample,
} from '../types/domain';

export const WALKAROUND_COMPASS_SECTORS: ReadonlyArray<{
  sector: WalkaroundCompassSector;
  compassDegrees: number;
  labelPt: string;
}> = [
  { sector: '0_NORTE', compassDegrees: 0, labelPt: '0° Norte (Fachada Principal)' },
  { sector: '60_NORDESTE', compassDegrees: 60, labelPt: '60° Nordeste' },
  { sector: '120_SUDESTE', compassDegrees: 120, labelPt: '120° Sudeste' },
  { sector: '180_SUL', compassDegrees: 180, labelPt: '180° Sul (Traseiras / Logradouro)' },
  { sector: '240_SUDOESTE', compassDegrees: 240, labelPt: '240° Sudoeste' },
  { sector: '300_NOROESTE', compassDegrees: 300, labelPt: '300° Noroeste' },
];

/**
 * Minimum Laplacian variance score to consider a video frame free of motion blur (`FS3-062`).
 */
export const DEFAULT_LAPLACIAN_SHARPNESS_THRESHOLD = 42.0;

/**
 * FS3-062 — Computes the variance of the discrete 3×3 Laplacian operator `[0, 1, 0; 1, -4, 1; 0, 1, 0]`
 * over an RGBA (`channels = 4`) or single-channel grayscale (`channels = 1`) raster buffer.
 * Blurry motion-smeared frames yield low variance (< 42), whereas crisp architectural/vegetation edges
 * yield high variance (> 120).
 */
export function computeLaplacianSharpnessVariance(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  channels: 1 | 4 = 4
): number {
  if (width < 3 || height < 3 || pixels.length < width * height * channels) {
    return 0;
  }

  const totalPx = width * height;
  const gray = new Float32Array(totalPx);
  if (channels === 4) {
    for (let i = 0; i < totalPx; i++) {
      const b = i * 4;
      gray[i] = 0.299 * pixels[b] + 0.587 * pixels[b + 1] + 0.114 * pixels[b + 2];
    }
  } else {
    for (let i = 0; i < totalPx; i++) {
      gray[i] = pixels[i];
    }
  }

  let count = 0;
  let mean = 0;
  let m2 = 0;

  for (let r = 1; r < height - 1; r++) {
    const rowOffset = r * width;
    for (let c = 1; c < width - 1; c++) {
      const idx = rowOffset + c;
      const lap =
        gray[idx - width] +
        gray[idx - 1] -
        4 * gray[idx] +
        gray[idx + 1] +
        gray[idx + width];

      count += 1;
      const delta = lap - mean;
      mean += delta / count;
      const delta2 = lap - mean;
      m2 += delta * delta2;
    }
  }

  if (count <= 1) return 0;
  return Number((m2 / count).toFixed(2));
}

export interface RawVideoFrameCandidate {
  timestampSec: number;
  compassDegrees?: number;
  rgba?: Uint8Array | Uint8ClampedArray;
  width?: number;
  height?: number;
  precomputedSharpnessScore?: number;
  previewDataUrl: string;
  rawBase64: string;
  mimeType: 'image/jpeg' | 'image/png';
}

function circularAngularDistanceDeg(a: number, b: number): number {
  const diff = Math.abs((((a % 360) + 360) % 360) - (((b % 360) + 360) % 360));
  return diff > 180 ? 360 - diff : diff;
}

/**
 * FS3-062 — Intelligent 360° Walkaround Keyframe Sampler:
 * Assigns candidate frames across 6 angular compass sectors (`0°, 60°, 120°, 180°, 240°, 300°`),
 * computes Laplacian variance sharpness, discards motion-blurred frames (`score < sharpnessThreshold`),
 * and selects the single sharpest keyframe per 60° sector so a 30-second walkaround video is audited
 * in one compact 6-image multimodal LLM call.
 */
export function selectSharp360WalkaroundKeyframes(
  candidates: RawVideoFrameCandidate[],
  options?: {
    videoDurationSec?: number;
    sharpnessThreshold?: number;
  }
): {
  selectedKeyframes: WalkaroundKeyframeSample[];
  totalEvaluated: number;
  discardedBlurryCount: number;
  meanSharpnessScore: number;
} {
  const threshold = options?.sharpnessThreshold ?? DEFAULT_LAPLACIAN_SHARPNESS_THRESHOLD;
  if (candidates.length === 0) {
    return {
      selectedKeyframes: [],
      totalEvaluated: 0,
      discardedBlurryCount: 0,
      meanSharpnessScore: 0,
    };
  }

  const maxTs = Math.max(
    options?.videoDurationSec ?? 0,
    ...candidates.map((c) => c.timestampSec),
    0.001
  );

  interface ScoredCandidate extends RawVideoFrameCandidate {
    resolvedCompassDeg: number;
    sharpness: number;
    assignedSectorIdx: number;
  }

  const scored: ScoredCandidate[] = candidates.map((cand) => {
    const resolvedCompassDeg =
      typeof cand.compassDegrees === 'number' && Number.isFinite(cand.compassDegrees)
        ? ((cand.compassDegrees % 360) + 360) % 360
        : Math.min(359.9, (cand.timestampSec / Math.max(1, maxTs)) * 360);

    const sharpness =
      typeof cand.precomputedSharpnessScore === 'number'
        ? cand.precomputedSharpnessScore
        : cand.rgba && cand.width && cand.height
          ? computeLaplacianSharpnessVariance(cand.rgba, cand.width, cand.height, 4)
          : 0;

    let bestSectorIdx = 0;
    let bestDist = Infinity;
    for (let s = 0; s < WALKAROUND_COMPASS_SECTORS.length; s++) {
      const dist = circularAngularDistanceDeg(
        resolvedCompassDeg,
        WALKAROUND_COMPASS_SECTORS[s].compassDegrees
      );
      if (dist < bestDist) {
        bestDist = dist;
        bestSectorIdx = s;
      }
    }

    return {
      ...cand,
      resolvedCompassDeg,
      sharpness,
      assignedSectorIdx: bestSectorIdx,
    };
  });

  let discardedBlurryCount = 0;
  const selectedKeyframes: WalkaroundKeyframeSample[] = [];

  for (let sIdx = 0; sIdx < WALKAROUND_COMPASS_SECTORS.length; sIdx++) {
    const meta = WALKAROUND_COMPASS_SECTORS[sIdx];
    const inSector = scored.filter((c) => c.assignedSectorIdx === sIdx);
    if (inSector.length === 0) continue;

    const blurryInSector = inSector.filter((c) => c.sharpness < threshold);
    discardedBlurryCount += blurryInSector.length;

    const sharpInSector = inSector
      .filter((c) => c.sharpness >= threshold)
      .sort((a, b) => b.sharpness - a.sharpness);

    const winner =
      sharpInSector[0] ?? [...inSector].sort((a, b) => b.sharpness - a.sharpness)[0];

    selectedKeyframes.push({
      sector: meta.sector,
      compassDegrees: meta.compassDegrees,
      compassLabelPt: meta.labelPt,
      timestampSec: Number(winner.timestampSec.toFixed(2)),
      laplacianSharpnessScore: Number(winner.sharpness.toFixed(1)),
      sharpEnough: winner.sharpness >= threshold,
      discardedBlurryFramesInSector: blurryInSector.length,
      previewDataUrl: winner.previewDataUrl,
      rawBase64: winner.rawBase64,
      mimeType: winner.mimeType,
    });
  }

  const meanSharpnessScore =
    selectedKeyframes.length > 0
      ? Number(
          (
            selectedKeyframes.reduce((acc, k) => acc + k.laplacianSharpnessScore, 0) /
            selectedKeyframes.length
          ).toFixed(1)
        )
      : 0;

  return {
    selectedKeyframes,
    totalEvaluated: candidates.length,
    discardedBlurryCount,
    meanSharpnessScore,
  };
}

/**
 * Extracts 18 candidate frames across a user-recorded walkaround video (`HTMLVideoElement` + `<canvas>`)
 * in the browser, discards blurry motion frames via Laplacian variance, and returns 6 sharp 60° compass keyframes.
 */
export async function extractKeyframesFromHtmlVideoFile(
  videoFile: File,
  options?: { sampleCount?: number; sharpnessThreshold?: number }
): Promise<{
  selectedKeyframes: WalkaroundKeyframeSample[];
  totalEvaluated: number;
  discardedBlurryCount: number;
  meanSharpnessScore: number;
  durationSec: number;
}> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    throw new Error('Extração de vídeo HTML5 requer ambiente de browser.');
  }

  const sampleCount = Math.max(6, Math.min(36, options?.sampleCount ?? 18));
  const objectUrl = URL.createObjectURL(videoFile);

  try {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.src = objectUrl;

    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error('Não foi possível descodificar o ficheiro de vídeo 360°.'));
    });

    const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 12;
    const targetW = 320;
    const aspect =
      video.videoWidth > 0 && video.videoHeight > 0 ? video.videoHeight / video.videoWidth : 0.75;
    const targetH = Math.max(180, Math.round(targetW * aspect));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Contexto Canvas 2D indisponível para amostragem de keyframes.');
    }

    const candidates: RawVideoFrameCandidate[] = [];
    for (let i = 0; i < sampleCount; i++) {
      const ts = Math.min(durationSec - 0.05, ((i + 0.5) / sampleCount) * durationSec);
      video.currentTime = Math.max(0, ts);
      await new Promise<void>((resolve) => {
        const onSeek = () => {
          video.removeEventListener('seeked', onSeek);
          resolve();
        };
        video.addEventListener('seeked', onSeek);
      });

      ctx.drawImage(video, 0, 0, targetW, targetH);
      const imgData = ctx.getImageData(0, 0, targetW, targetH);
      const sharpness = computeLaplacianSharpnessVariance(imgData.data, targetW, targetH, 4);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
      const rawBase64 = dataUrl.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');

      candidates.push({
        timestampSec: ts,
        compassDegrees: ((i + 0.5) / sampleCount) * 360,
        precomputedSharpnessScore: sharpness,
        previewDataUrl: dataUrl,
        rawBase64,
        mimeType: 'image/jpeg',
      });
    }

    const res = selectSharp360WalkaroundKeyframes(candidates, {
      videoDurationSec: durationSec,
      sharpnessThreshold: options?.sharpnessThreshold,
    });

    return {
      ...res,
      durationSec: Number(durationSec.toFixed(1)),
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Generates an interactive 18-frame synthetic 30-second walkaround sequence (with 6 intentionally
 * motion-blurred frames + 12 sharp frames across 0°..300°) so field operators and automated QA
 * can test the Laplacian blur filter + 6-sector 360° audit pipeline deterministically in 1 click.
 */
export function buildGuided30sWalkaroundSampleCandidates(parcelLabel: string): {
  selectedKeyframes: WalkaroundKeyframeSample[];
  totalEvaluated: number;
  discardedBlurryCount: number;
  meanSharpnessScore: number;
} {
  const sectorScenes = [
    { deg: 0, tag: 'Fachada Norte · Brita 0-2m OK', tint: '#334155', hazard: false },
    { deg: 60, tag: 'Nordeste · Botija Gás 0.8m Parede', tint: '#7c2d12', hazard: true },
    { deg: 120, tag: 'Sudeste · Caleira c/ Caruma Seca', tint: '#78350f', hazard: true },
    { deg: 180, tag: 'Fachada Sul · Lajeado Mineral Limpo', tint: '#1e293b', hazard: false },
    { deg: 240, tag: 'Sudoeste · Pilha de Lenha Encostada', tint: '#7f1d1d', hazard: true },
    { deg: 300, tag: 'Noroeste · Respiradouro Rede 3mm OK', tint: '#0f172a', hazard: false },
  ];

  const candidates: RawVideoFrameCandidate[] = [];
  const w = 96;
  const h = 64;

  sectorScenes.forEach((sc, sIdx) => {
    // 1 blurry motion-smeared frame + 2 sharp frames per 60° sector = 18 candidate frames over 30s
    const frameSpecs = [
      { offsetSec: 0.7, sharp: false },
      { offsetSec: 2.3, sharp: true, boost: 1.0 },
      { offsetSec: 3.9, sharp: true, boost: 1.22 },
    ];

    frameSpecs.forEach((fp, fIdx) => {
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          const idx = (r * w + c) * 4;
          if (!fp.sharp) {
            // Smooth low-frequency gradient simulating camera pan blur (Laplacian variance ~2.5)
            const v = Math.round(110 + (c / w) * 24 + (r / h) * 18);
            rgba[idx] = v;
            rgba[idx + 1] = v - 6;
            rgba[idx + 2] = v - 12;
            rgba[idx + 3] = 255;
          } else {
            // High-frequency architectural masonry + window/gravel edges (Laplacian variance > 180)
            const checker = ((c >> 2) + (r >> 2) + sIdx + fIdx) % 2 === 0;
            const edgeBand = r === 22 || r === 44 || c === 32 || c === 64;
            const baseVal = edgeBand ? Math.round(235 * (fp.boost ?? 1)) : checker ? 156 : 74;
            const clamped = Math.min(250, baseVal);
            rgba[idx] = sc.hazard ? clamped : Math.round(clamped * 0.82);
            rgba[idx + 1] = sc.hazard ? Math.round(clamped * 0.74) : clamped;
            rgba[idx + 2] = Math.round(clamped * 0.78);
            rgba[idx + 3] = 255;
          }
        }
      }

      const svgText = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect width="320" height="200" fill="${sc.tint}"/><rect x="16" y="18" width="288" height="122" rx="6" fill="none" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="4 3"/><text x="26" y="46" fill="#f8fafc" font-family="monospace" font-size="13" font-weight="bold">${sc.deg}° · ${parcelLabel.slice(0, 22)}</text><text x="26" y="76" fill="#e2e8f0" font-family="sans-serif" font-size="12">${sc.tag}</text><text x="26" y="168" fill="#cbd5e1" font-family="monospace" font-size="11">t=${(sIdx * 5 + fp.offsetSec).toFixed(1)}s · ${fp.sharp ? 'Keyframe Nítido' : 'Motion Blur'}</text></svg>`;
      const b64 =
        typeof Buffer !== 'undefined'
          ? Buffer.from(svgText, 'utf8').toString('base64')
          : btoa(unescape(encodeURIComponent(svgText)));

      // Use deterministic 1x1 valid PNG base64 for multimodal LLM compatibility while keeping crisp SVG previewDataUrl for UI
      const valid1x1PngBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

      candidates.push({
        timestampSec: sIdx * 5 + fp.offsetSec,
        compassDegrees: sc.deg + (fIdx - 1) * 8,
        rgba,
        width: w,
        height: h,
        previewDataUrl: `data:image/svg+xml;base64,${b64}`,
        rawBase64: valid1x1PngBase64,
        mimeType: 'image/png',
      });
    });
  });

  return selectSharp360WalkaroundKeyframes(candidates, {
    videoDurationSec: 30,
    sharpnessThreshold: DEFAULT_LAPLACIAN_SHARPNESS_THRESHOLD,
  });
}
