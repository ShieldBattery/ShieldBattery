import styled from 'styled-components'
import { HotkeyProblemKind } from '../../../../common/hotkeys/hotkey-problems'
import { labelSmall } from '../../../styles/typography'

/** The color a problem is shown in: amber for a binding without a key, red for a conflict. */
export function problemColor(kind: HotkeyProblemKind): string {
  return kind === 'conflict' ? 'var(--theme-negative)' : 'var(--theme-amber)'
}

const Badge = styled.span<{ $kind: HotkeyProblemKind }>`
  ${labelSmall};
  width: 18px;
  height: 18px;
  flex-shrink: 0;

  display: inline-flex;
  align-items: center;
  justify-content: center;

  border-radius: 50%;
  background: ${props => problemColor(props.$kind)};
  color: ${props =>
    props.$kind === 'conflict' ? 'var(--theme-negative-invert)' : 'var(--theme-on-amber)'};
  font-weight: 700;
`

/** A `!` in the color of the worst problem among what it marks. */
export function ProblemBadge({ kind, className }: { kind: HotkeyProblemKind; className?: string }) {
  return (
    <Badge $kind={kind} className={className} aria-hidden={true}>
      !
    </Badge>
  )
}
