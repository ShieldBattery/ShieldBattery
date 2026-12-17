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

const Image = styled.img<{ $size: number }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;
  object-fit: contain;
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
  fallback,
}: {
  frame: number
  size: number
  fallback?: React.ReactNode
}) {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return fallback ?? <Placeholder $size={size} />
  }
  return (
    <Image
      $size={size}
      src={commandIconUrl(frame)}
      alt=''
      draggable={false}
      onError={() => setFailed(true)}
    />
  )
}
