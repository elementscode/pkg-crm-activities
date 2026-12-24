/* What the package's templates do in the browser beyond drawing. Only event
   handlers call these. */

/* Puts the focus on the first element the selector finds inside a root, and
   leaves the window where it is. */
export function focusQuietly(root: ParentNode, selector: string): void {
  root.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
}

/* Whether the top edge of an element is in the window or under it. The
   reader has then not scrolled past its start, and a row added at its top
   moves nothing the reader has gone on to. */
export function startsInView(element: Element | null): boolean {
  return element === null || element.getBoundingClientRect().top >= 0;
}
