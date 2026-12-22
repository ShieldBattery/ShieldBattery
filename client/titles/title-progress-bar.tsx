import styled from 'styled-components'
import { TitleProgress } from '../../common/titles'

const Track = styled.div`
  height: 6px;
  overflow: hidden;

  border-radius: 3px;
  background-color: rgb(from var(--theme-on-surface-variant) r g b / 0.16);
`

const Fill = styled.div`
  height: 100%;
  background-color: currentColor;
`

/** How far along a title is, filled with the text color of whatever it's placed in. */
export function TitleProgressBar({
  progress: { current, target },
  className,
}: {
  progress: TitleProgress
  className?: string
}) {
  return (
    <Track
      className={className}
      role='progressbar'
      aria-valuemin={0}
      aria-valuenow={current}
      aria-valuemax={target}>
      <Fill style={{ width: `${Math.min(100, (100 * current) / target)}%` }} />
    </Track>
  )
}
