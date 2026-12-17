import type React from 'react'
import { useState } from 'react'
import styled from 'styled-components'

/**
 * Where the app serves frame `frame` of SC:R's command icons from, read out of the user's own
 * StarCraft install (see `app/app.ts`'s protocol handler).
 */
function commandIconUrl(frame: number) {
  return `shieldbattery://app/scr/webui/dist/lib/images/cmdicons.${frame}.png`
}

/** The icons are grayscale, drawn dark enough for the game to color them as it shows them. */
const ICON_FILTERS = {
  /** The yellow of a usable command on the game's command card. */
  command: 'brightness(1.6) sepia(1) saturate(3) hue-rotate(5deg)',
  neutral: 'brightness(1.6)',
}

const Image = styled.img<{ $size: number; $tint: keyof typeof ICON_FILTERS }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;
  object-fit: contain;
  filter: ${props => ICON_FILTERS[props.$tint]};
`

const Placeholder = styled.span<{ $size: number }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;
  border-radius: 4px;
  background: var(--theme-container-high);
`

/**
 * One of SC:R's command card icons: the art its console and the in-game observer panels show for a
 * unit or command. Shows `fallback` (an empty square if none) where the install can't provide it.
 */
export function CommandIcon({
  frame,
  size,
  tint = 'command',
  fallback,
}: {
  frame: number
  size: number
  tint?: keyof typeof ICON_FILTERS
  fallback?: React.ReactNode
}) {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return fallback ?? <Placeholder $size={size} />
  }
  return (
    <Image
      $size={size}
      $tint={tint}
      src={commandIconUrl(frame)}
      alt=''
      draggable={false}
      onError={() => setFailed(true)}
    />
  )
}
