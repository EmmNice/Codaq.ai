import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

/** Joins class names; later Tailwind classes win over earlier ones (p-2 then p-4 → p-4). */
export function cn(...inputs) {
  return twMerge(clsx(inputs));
}
