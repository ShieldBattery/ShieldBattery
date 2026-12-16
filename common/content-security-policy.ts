/**
 * Third-party sources the client's Content Security Policy allows, shared by the server (web) and
 * the Electron app so the two policies stay in step.
 */

/** Origins scripts may load from besides our own: Stripe.js, for the Support page's checkout. */
export const CSP_THIRD_PARTY_SCRIPT_SOURCES: ReadonlyArray<string> = [
  'https://js.stripe.com',
  'https://*.js.stripe.com',
]

/**
 * Every origin the client may show in an iframe. Setting `frame-src` blocks any origin not listed,
 * so a new kind of embed has to add its origin here.
 */
export const CSP_FRAME_SOURCES: ReadonlyArray<string> = [
  "'self'",
  // YouTube videos embedded in markdown (e.g. news posts).
  'https://www.youtube-nocookie.com',
  // Stripe's Payment Element and its card authentication (3D Secure) challenges.
  'https://js.stripe.com',
  'https://*.js.stripe.com',
  'https://hooks.stripe.com',
  // Link, Stripe's saved payment details, which the Payment Element offers.
  'https://link.com',
  'https://*.link.com',
]
