import type { Appearance } from '@stripe/stripe-js'

/**
 * Builds the look of Stripe's form fields (the Payment Element) from our theme. Stripe can only take
 * concrete colors (its iframe can't see our CSS variables), so they're read off `elem` as it's
 * rendered.
 */
export function makeStripeAppearance(elem: HTMLElement): Appearance {
  const style = getComputedStyle(elem)
  const color = (name: string) => style.getPropertyValue(name).trim()

  const field = color('--theme-container-highest')
  const outline = color('--theme-outline-variant')
  const textVariant = color('--theme-on-surface-variant')

  return {
    theme: 'night',
    variables: {
      colorPrimary: color('--theme-primary'),
      colorBackground: field,
      colorText: color('--theme-on-surface'),
      colorTextSecondary: textVariant,
      colorTextPlaceholder: color('--theme-outline'),
      colorDanger: color('--theme-error'),
      colorWarning: color('--theme-amber'),
      // Stripe's iframe can't load the app's bundled Inter, so it uses Inter only where the system
      // has it installed.
      fontFamily: 'Inter, system-ui, sans-serif',
      fontSizeBase: '14px',
      borderRadius: '6px',
    },
    rules: {
      '.Input': {
        backgroundColor: field,
        border: `1px solid ${outline}`,
        boxShadow: 'none',
      },
      '.Input:focus': {
        borderColor: color('--theme-amber'),
        boxShadow: 'none',
      },
      '.Label': {
        color: textVariant,
      },
      '.Tab': {
        backgroundColor: field,
        border: `1px solid ${outline}`,
        boxShadow: 'none',
      },
    },
  }
}
