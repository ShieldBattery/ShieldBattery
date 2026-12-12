import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { getGameDurationString } from '../../common/games/games'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { FilledButton, OutlinedButton } from '../material/button'
import { CheckBox } from '../material/check-box'
import { Dialog, DialogButtonRow } from '../material/dialog'

const StyledDialog = styled(Dialog)`
  max-width: 480px;
`

export interface WatchReplayFromDialogProps extends CommonDialogProps {
  /** The game time the link points at, in seconds. */
  timestampSeconds: number
  /** Called with the time to start at, or `undefined` to start from the beginning. */
  onWatch: (fromSeconds: number | undefined) => void
}

/** Offers to watch a replay starting at the game time a link pointed at. */
export function WatchReplayFromDialog({
  timestampSeconds,
  onWatch,
  onCancel,
  close,
}: WatchReplayFromDialogProps) {
  const { t } = useTranslation()
  const [startAtTime, setStartAtTime] = useState(true)

  const buttons = [
    <DialogButtonRow key='buttons'>
      <OutlinedButton label={t('common.actions.cancel', 'Cancel')} onClick={onCancel} />
      <FilledButton
        label={t('gameDetails.watchFromDialogWatch', 'Watch replay')}
        onClick={() => {
          close()
          onWatch(startAtTime ? timestampSeconds : undefined)
        }}
      />
    </DialogButtonRow>,
  ]

  return (
    <StyledDialog
      title={t('gameDetails.watchFromDialogTitle', 'Watch replay')}
      buttons={buttons}
      onCancel={onCancel}>
      <CheckBox
        checked={startAtTime}
        onChange={event => setStartAtTime(event.target.checked)}
        label={t('gameDetails.watchFromDialogStartAt', {
          defaultValue: 'Start at {{time}}',
          time: getGameDurationString(timestampSeconds * 1000),
        })}
      />
    </StyledDialog>
  )
}
