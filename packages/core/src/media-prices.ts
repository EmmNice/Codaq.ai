/**
 * What images cost Codaq on Amazon Bedrock (Stability AI, list price Oct 2026), in micro-USD.
 * Customers pay this × their markup (3×; 4× on Pay as you go). Used for billing (services/api
 * lib/image-gen.ts) and the price tables in the docs, so both always agree.
 */
export const IMAGE_RAW_PRICES = {
  standard: 40_000, // Stable Image Core
  pro: 80_000, // Stable Diffusion 3.5 Large
  premium: 140_000, // Stable Image Ultra
  remove_background: 70_000,
  replace: 70_000,
  upscale: 30_000, // Fast Upscale
} as const;

export const IMAGE_PRICE_LABELS: Record<keyof typeof IMAGE_RAW_PRICES, string> = {
  standard: "Quick image",
  pro: "Pro design image",
  premium: "Premium design image",
  remove_background: "Remove an image's background",
  replace: "Swap an object in an image",
  upscale: "Sharpen and enlarge an image",
};
