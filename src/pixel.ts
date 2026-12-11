// Anonymous funnel checkpoints — see backend/src/usage/pixel.ts. A name and
// nothing else: no user, no topic, no page state.
//
// sendBeacon rather than fetch because the checkpoints that matter most fire
// right before a full-page redirect to Google, which cancels a pending fetch.
import type { HomeSection } from './features/onboarding/homeVisit'
import { isInternal } from './internal'

export type ClientPixel =
  | 'landing_view'
  | 'landing_view_signed_in'
  | 'signup_click'
  | 'login_click'
  | 'note_swipe_left'
  | 'email_click_ready'
  | 'email_click_next'
  | 'preview_view'
  | 'preview_signup_click'
  | 'landing_cta_header'
  | 'landing_cta_bar'
  | 'landing_cta_end'
  | 'landing_preview_click'
  | 'landing_chip_click'
  | 'try_submit'
  | 'preview_next_click'
  | 'save_overlay_view'
  | 'save_overlay_signin'
  | 'save_overlay_dismiss'
  | 'preview_end_view'
  | 'preview_prev_click'
  | 'preview_path_click'
  | `home_${'left' | 'went'}_${HomeSection}`
  | 'home_start_empty'
  | 'home_try_cards'
  | 'home_try_highlight'
  | 'home_faq_open'

export function pixel(name: ClientPixel): void {
  try {
    if (isInternal()) return
    navigator.sendBeacon(`/api/pixel/${name}`)
  } catch {
    // A counter must never break the thing it is counting.
  }
}
