// No page zoom inside the app on iPhones.
//
// index.css turns pinch-zoom off with touch-action, which is enough on
// Android. Safari on iOS has pinch gestures of its own on top of that, such
// as pinching the page away into the tab overview, and those only stop when
// the page cancels the two-finger touch itself.
//
// Only while the shell is up, like the CSS: the homepage can still be zoomed.
// One-finger touches are never cancelled, so scrolling, taps and swipes are
// untouched, and the graph reads the same touches to do its own zoom.
export function installPinchLock(): void {
  // Desktop Safari sends gesture events for a trackpad pinch; leave it alone.
  if (!('ontouchstart' in window)) return

  const lock = (e: Event) => {
    if (e.cancelable && document.querySelector('.app')) e.preventDefault()
  }
  const lockMultiTouch = (e: TouchEvent) => {
    if (e.touches.length > 1) lock(e)
  }
  // passive: false, because browsers make document touch listeners passive by
  // default, and a passive listener cannot cancel anything.
  const opts = { passive: false, capture: true }
  document.addEventListener('touchstart', lockMultiTouch, opts)
  document.addEventListener('touchmove', lockMultiTouch, opts)
  document.addEventListener('gesturestart', lock, opts)
  document.addEventListener('gesturechange', lock, opts)
}
