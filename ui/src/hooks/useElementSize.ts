import { useLayoutEffect, useState, type RefObject } from 'react';

export interface ElementSize {
  width: number;
  height: number;
  /** Root font size in px, so drawn margins scale with the screen like rem type does. */
  rem: number;
}

/** Content-box size of an element, kept current. Null until it is laid out. */
export function useElementSize(ref: RefObject<HTMLElement | null>): ElementSize | null {
  const [size, setSize] = useState<ElementSize | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setSize({ width, height, rem });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  return size;
}
