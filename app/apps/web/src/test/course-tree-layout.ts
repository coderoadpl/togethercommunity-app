import { vi } from 'vitest';

const restoreProperty = (name: 'clientHeight' | 'scrollTop', target: object, descriptor: PropertyDescriptor | undefined) => {
  if (descriptor === undefined) Reflect.deleteProperty(target, name);
  else Object.defineProperty(target, name, descriptor);
};

export const mockCourseTreeLayout = (initialScrollTop: number, rowTops: Record<string, number>) => {
  let scrollTop = initialScrollTop;
  const isScroller = (element: Element) => element.hasAttribute('data-course-tree-scroll');
  const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  const originalScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return isScroller(this) ? 400 : 44;
    },
  });
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) {
      return isScroller(this) ? scrollTop : 0;
    },
    set(this: Element, value: number) {
      if (isScroller(this)) scrollTop = value;
    },
  });
  const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: Element) {
    if (isScroller(this)) return new DOMRect(0, 0, 320, 400);
    if (this.hasAttribute('data-course-tree-module-header')) return new DOMRect(0, 0, 320, 46);
    const top = rowTops[this.getAttribute('data-testid') ?? ''];
    return new DOMRect(0, top === undefined ? -1000 : top - scrollTop, 320, 44);
  });
  return {
    scrollTop: () => scrollTop,
    restore: () => {
      rects.mockRestore();
      restoreProperty('clientHeight', HTMLElement.prototype, originalClientHeight);
      restoreProperty('scrollTop', Element.prototype, originalScrollTop);
    },
  };
};
