export type CapabilityStatus = "VERIFIED" | "UNAVAILABLE" | "UNCONFIRMED";
export type EvoLinkVideoModel = {
  id: string;
  name: string;
  family: string;
  mode: "IMAGE_TO_VIDEO" | "REFERENCE_TO_VIDEO" | "TEXT_TO_VIDEO";
  startingRateUsd: number;
  rateUnit: "second" | "video";
  minChargeUsd?: number;
  duration: { min: number; max: number; values?: number[] };
  resolutions: string[];
  aspectRatios: string[];
  maxImages: number;
  maxVideos: number;
  maxAudios: number;
  capabilities: {
    imageToVideo: CapabilityStatus;
    textToVideo: CapabilityStatus;
    referenceToVideo: CapabilityStatus;
    nativeAudio: CapabilityStatus;
    audioReference: CapabilityStatus;
    lipSync: CapabilityStatus;
  };
  generationAudioParameter?: "generate_audio" | "none";
  note?: string;
  submitReady: boolean;
};

/** Curated from the live EvoLink MCP catalog and model schemas. */
export const EVOLINK_VIDEO_MODELS: readonly EvoLinkVideoModel[] = [
  {
    id: "seedance-2.0-mini-image-to-video", name: "Seedance 2.0 Mini · Imagen a video", family: "Seedance 2.0 Mini", mode: "IMAGE_TO_VIDEO",
    startingRateUsd: 0.03970588, rateUnit: "second", minChargeUsd: 0.07353529, duration: { min: 4, max: 15 }, resolutions: ["480p", "720p"],
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"], maxImages: 2, maxVideos: 0, maxAudios: 0,
    capabilities: { imageToVideo: "VERIFIED", textToVideo: "UNAVAILABLE", referenceToVideo: "UNAVAILABLE", nativeAudio: "VERIFIED", audioReference: "UNAVAILABLE", lipSync: "UNCONFIRMED" },
    generationAudioParameter: "generate_audio", submitReady: true, note: "Modelo económico para un primer flujo I2V; acepta 1–2 imágenes, 4–15 s y audio generado sincronizado sin costo adicional según su ficha.",
  },
  {
    id: "seedance-2.0-image-to-video", name: "Seedance 2.0 · Imagen a video", family: "Seedance 2.0", mode: "IMAGE_TO_VIDEO",
    startingRateUsd: 0.19852941, rateUnit: "second", minChargeUsd: 0.36767647, duration: { min: 4, max: 15 }, resolutions: ["480p", "720p", "1080p", "4k"],
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"], maxImages: 2, maxVideos: 0, maxAudios: 0,
    capabilities: { imageToVideo: "VERIFIED", textToVideo: "UNAVAILABLE", referenceToVideo: "UNAVAILABLE", nativeAudio: "VERIFIED", audioReference: "UNAVAILABLE", lipSync: "UNCONFIRMED" },
    generationAudioParameter: "generate_audio", submitReady: true, note: "I2V acepta una imagen de primer frame o dos para inicio/fin; la ficha MCP publica hasta 4K.",
  },
  {
    id: "seedance-2.0-mini-reference-to-video", name: "Seedance 2.0 Mini · Referencias", family: "Seedance 2.0 Mini", mode: "REFERENCE_TO_VIDEO",
    startingRateUsd: 0.03970588, rateUnit: "second", minChargeUsd: 0.07353529, duration: { min: 4, max: 15 }, resolutions: ["480p", "720p"],
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"], maxImages: 9, maxVideos: 3, maxAudios: 3,
    capabilities: { imageToVideo: "UNAVAILABLE", textToVideo: "UNAVAILABLE", referenceToVideo: "VERIFIED", nativeAudio: "VERIFIED", audioReference: "VERIFIED", lipSync: "UNCONFIRMED" },
    generationAudioParameter: "generate_audio", submitReady: true, note: "La referencia de audio no puede ir sola: requiere al menos una imagen o un video. Los segundos de video de referencia pueden afectar el cobro.",
  },
  {
    id: "seedance-2.0-fast-reference-to-video", name: "Seedance 2.0 Fast · Referencias", family: "Seedance 2.0 Fast", mode: "REFERENCE_TO_VIDEO",
    startingRateUsd: 0.12060735, rateUnit: "second", minChargeUsd: 0.22337206, duration: { min: 4, max: 15 }, resolutions: ["480p", "720p"],
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"], maxImages: 9, maxVideos: 3, maxAudios: 3,
    capabilities: { imageToVideo: "UNAVAILABLE", textToVideo: "UNAVAILABLE", referenceToVideo: "VERIFIED", nativeAudio: "VERIFIED", audioReference: "VERIFIED", lipSync: "UNCONFIRMED" },
    generationAudioParameter: "generate_audio", submitReady: false, note: "Solo catálogo en V0.1. Referencia de audio requiere además imagen o video; el modo Fast comparte límites de referencia documentados.",
  },
  {
    id: "seedance-2.0-reference-to-video", name: "Seedance 2.0 · Referencias", family: "Seedance 2.0", mode: "REFERENCE_TO_VIDEO",
    startingRateUsd: 0.19852941, rateUnit: "second", minChargeUsd: 0.36767647, duration: { min: 4, max: 15 }, resolutions: ["480p", "720p", "1080p", "4k"],
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"], maxImages: 9, maxVideos: 3, maxAudios: 3,
    capabilities: { imageToVideo: "UNAVAILABLE", textToVideo: "UNAVAILABLE", referenceToVideo: "VERIFIED", nativeAudio: "VERIFIED", audioReference: "VERIFIED", lipSync: "UNCONFIRMED" },
    generationAudioParameter: "generate_audio", submitReady: true, note: "Hasta 9 imágenes, 3 videos y 3 clips de audio; referencia audio sola no válida.",
  },
  {
    id: "seedance-2.5-reference-to-video", name: "Seedance 2.5 · Referencias", family: "Seedance 2.5", mode: "REFERENCE_TO_VIDEO",
    startingRateUsd: 0.29544118, rateUnit: "second", minChargeUsd: 0.54952059, duration: { min: 4, max: 30 }, resolutions: ["480p", "720p", "1080p"],
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"], maxImages: 30, maxVideos: 10, maxAudios: 10,
    capabilities: { imageToVideo: "UNAVAILABLE", textToVideo: "UNAVAILABLE", referenceToVideo: "VERIFIED", nativeAudio: "VERIFIED", audioReference: "VERIFIED", lipSync: "UNCONFIRMED" },
    generationAudioParameter: "generate_audio", submitReady: true, note: "La duración automática (-1) factura por duración real; los segundos de referencia pueden cambiar el cálculo.",
  },
  {
    id: "veo-3.1-fast-generate-preview", name: "Veo 3.1 Fast · Preview", family: "Veo 3.1", mode: "TEXT_TO_VIDEO",
    startingRateUsd: 0.09317647, rateUnit: "second", minChargeUsd: 0.37270588, duration: { min: 4, max: 8, values: [4, 6, 8] }, resolutions: ["720p", "1080p", "4k"],
    aspectRatios: ["auto", "16:9", "9:16"], maxImages: 3, maxVideos: 0, maxAudios: 0,
    capabilities: { imageToVideo: "VERIFIED", textToVideo: "VERIFIED", referenceToVideo: "VERIFIED", nativeAudio: "VERIFIED", audioReference: "UNAVAILABLE", lipSync: "UNCONFIRMED" },
    generationAudioParameter: "generate_audio", submitReady: false, note: "Solo catálogo en V0.1. REFERENCE mode fija 8 s y 16:9; generación de audio tiene costo adicional.",
  },
  {
    id: "kling-o3-reference-to-video", name: "Kling O3 · Referencias", family: "Kling O3", mode: "REFERENCE_TO_VIDEO",
    startingRateUsd: 0.11911765, rateUnit: "second", minChargeUsd: 0.35735294, duration: { min: 3, max: 10 }, resolutions: ["720p", "1080p"],
    aspectRatios: ["16:9", "9:16", "1:1"], maxImages: 4, maxVideos: 1, maxAudios: 0,
    capabilities: { imageToVideo: "UNAVAILABLE", textToVideo: "UNAVAILABLE", referenceToVideo: "VERIFIED", nativeAudio: "UNCONFIRMED", audioReference: "UNAVAILABLE", lipSync: "UNCONFIRMED" },
    submitReady: false, note: "Solo catálogo en V0.1. Admite conservar el audio del video de referencia mediante keep_original_sound; no es generación de audio de referencia.",
  },
  {
    id: "MiniMax-Hailuo-2.3-Fast", name: "Hailuo 2.3 Fast", family: "MiniMax Hailuo", mode: "IMAGE_TO_VIDEO",
    startingRateUsd: 0.17647059, rateUnit: "video", minChargeUsd: 0.17647059, duration: { min: 6, max: 6, values: [6] }, resolutions: ["768p", "1080p"],
    aspectRatios: ["adaptive"], maxImages: 1, maxVideos: 0, maxAudios: 0,
    capabilities: { imageToVideo: "VERIFIED", textToVideo: "UNAVAILABLE", referenceToVideo: "UNAVAILABLE", nativeAudio: "UNCONFIRMED", audioReference: "UNAVAILABLE", lipSync: "UNCONFIRMED" },
    submitReady: false, note: "Solo catálogo en V0.1. Precio por video, no por segundo; 1080p sólo admite 6 s. Audio generado no confirmado en la ficha consultada.",
  },
];

export function getEvoLinkVideoModel(modelId: string): EvoLinkVideoModel | undefined {
  return EVOLINK_VIDEO_MODELS.find((model) => model.id === modelId);
}
