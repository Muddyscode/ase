import type { ReactNode } from "react";
import Image, { type StaticImageData } from "next/image";

interface PhotoProps {
  readonly src: StaticImageData;
  readonly alt: string;
  /** How wide the image renders, for the browser to pick a file size. */
  readonly sizes: string;
  readonly className?: string;
  /** Load early: only for the photo in the first screen. */
  readonly priority?: boolean;
  readonly children?: ReactNode;
}

/**
 * A photograph that fills its frame. The frame (set in CSS) decides the
 * crop and how far it bleeds past the page edge; the image only covers it.
 */
export function Photo({ src, alt, sizes, className, priority = false, children }: PhotoProps) {
  return (
    <figure className={className === undefined ? "photo" : `photo ${className}`}>
      <Image
        src={src}
        alt={alt}
        sizes={sizes}
        placeholder="blur"
        priority={priority}
        className="photo-img"
      />
      {children}
    </figure>
  );
}
