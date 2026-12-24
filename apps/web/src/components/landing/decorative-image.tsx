"use client";

import Image, { type ImageProps } from "next/image";
import { useSlowNetwork } from "@/lib/network";

/** A background photo that's skipped on 2G/3G or Data Saver (the section's gradient shows instead). */
export function DecorativeImage(props: ImageProps) {
  const slow = useSlowNetwork();
  // eslint-disable-next-line jsx-a11y/alt-text -- alt comes from props
  return slow ? null : <Image {...props} />;
}
