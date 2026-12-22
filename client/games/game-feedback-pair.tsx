import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { SbUserId } from '../../common/users/sb-user-id'
import { shortTimestamp } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { SegmentedButtonGroup } from '../material/segmented-button'
import { styledWithAttrs } from '../styles/styled-with-attrs'
import { CommendIcon } from './commend-icon'
import { commendBlockedText, GameFeedbackState, GivenGameFeedback } from './game-feedback'

/** The width a {@link GameFeedbackPair} takes up, for reserving its place where it isn't shown. */
export const GAME_FEEDBACK_PAIR_WIDTH = 86

const StyledFeedbackGroup = styled(SegmentedButtonGroup)`
  --sb-segment-group-background: transparent;
  --sb-segment-group-border-color: var(--theme-outline);
  --sb-segment-height: 36px;
`

const FilledFlagIcon = styledWithAttrs(MaterialIcon, { icon: 'flag', size: 20 })``

/**
 * Returns whether {@link GameFeedbackPair} shows anything for `userId`: they can still be commended
 * or reported, or already were.
 */
export function hasGameFeedbackPair(feedback: GameFeedbackState, userId: SbUserId): boolean {
  return !!feedback.givenFeedback(userId) || feedback.candidates.includes(userId)
}

export interface GameFeedbackPairProps {
  userId: SbUserId
  /** The player's name, for the commend snackbar and the pair's accessible names. */
  name: string
  feedback: GameFeedbackState
  /** Opens the report dialog for `userId`. */
  onReport: (userId: SbUserId) => void
  /** Prefixes the segments' test names, which end in `-commend` and `-report`. */
  testNamePrefix?: string
  className?: string
}

/**
 * The joined Commend / Report pair for another player in a game. Neutral while nothing was given;
 * once the current user commends or reports the player, that segment stays filled in its color and
 * both are disabled. A commend that is blocked for now is disabled with the reason in its tooltip.
 * Renders nothing for a player who can't be given feedback (see {@link hasGameFeedbackPair}).
 */
export function GameFeedbackPair({
  userId,
  name,
  feedback,
  onReport,
  testNamePrefix,
  className,
}: GameFeedbackPairProps) {
  const { t } = useTranslation()
  const shortTimestampFormat = useFormat(shortTimestamp)
  if (!hasGameFeedbackPair(feedback, userId)) {
    return null
  }

  const given = feedback.givenFeedback(userId)
  const commendBlocked = given
    ? undefined
    : commendBlockedText(feedback.commendAvailability(userId), name, t, shortTimestampFormat)

  return (
    <StyledFeedbackGroup<GivenGameFeedback | undefined>
      className={className}
      ariaLabel={t('matchmaking.postGame.feedbackFor', {
        defaultValue: 'Feedback for {{user}}',
        user: name,
      })}
      value={given}
      onChange={value => {
        if (value === 'commend') {
          feedback.commend(userId, name)
        } else if (value === 'report') {
          onReport(userId)
        }
      }}
      segments={[
        {
          value: 'commend',
          label: t('gameCommend.action', 'Commend'),
          icon: <CommendIcon size={20} />,
          iconOnly: true,
          color: 'var(--theme-amber)',
          tooltip: commendBlocked,
          disabled: !!given || !!commendBlocked,
          testName: testNamePrefix ? `${testNamePrefix}-commend` : undefined,
        },
        {
          value: 'report',
          label: t('gameReport.action', 'Report'),
          icon: <FilledFlagIcon />,
          iconOnly: true,
          color: 'var(--theme-negative)',
          disabled: !!given,
          testName: testNamePrefix ? `${testNamePrefix}-report` : undefined,
        },
      ]}
    />
  )
}
