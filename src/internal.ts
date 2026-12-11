// Our own browsers, which nothing should count — see
// backend/src/usage/internal.ts, which sets this cookie.
const COOKIE = 'rh_internal=1'

/** Read each time rather than once: the server sets the cookie on the owner's
 *  first signed-in request, which can be after the page has loaded. */
export function isInternal(): boolean {
  return document.cookie.split('; ').includes(COOKIE)
}

/** A scripted browser (Playwright and the like) marks itself, so that what
 *  the server counts on its behalf is skipped as well. */
export function markAutomation(): void {
  if (navigator.webdriver) document.cookie = `${COOKIE}; path=/; max-age=86400; samesite=lax`
}
