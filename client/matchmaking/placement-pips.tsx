import styled from 'styled-components'
import { NUM_PLACEMENT_MATCHES } from '../../common/matchmaking'

const Root = styled.div`
  display: grid;
  grid-template-columns: repeat(${NUM_PLACEMENT_MATCHES}, minmax(0, 1fr));
  gap: 4px;
`

const Pip = styled.div<{ $filled: boolean }>`
  height: 8px;
  border-radius: 4px;
  background-color: ${props =>
    props.$filled ? 'var(--theme-amber)' : 'var(--theme-grey-blue-container)'};
`

/**
 * A pip per placement match, with the first `filled` of them lit. When `label` is given the pips
 * are exposed to assistive tech as a single image with that description.
 */
export function PlacementPips({
  filled,
  label,
  className,
}: {
  filled: number
  label?: string
  className?: string
}) {
  return (
    <Root className={className} role={label ? 'img' : undefined} aria-label={label}>
      {Array.from({ length: NUM_PLACEMENT_MATCHES }, (_, i) => (
        <Pip key={i} $filled={i < filled} />
      ))}
    </Root>
  )
}
