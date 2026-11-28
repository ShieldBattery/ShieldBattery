import { Trans, useTranslation } from 'react-i18next'
import { getBestOfSideName } from '../../../common/lobbies/lobby-best-of'
import { TransInterpolation } from '../../i18n/i18next'
import { SystemImportant } from '../../messaging/message-layout'
import {
  BestOfCorrectedMessage,
  BestOfEndedMessage,
  BestOfReopenedMessage,
  BestOfStartedMessage,
} from '../lobby-message-records'
import { bestOfFormatLabel, useLobbyBestOf } from './best-of-parts'
import { SystemSide } from './chat-usernames'

/**
 * Names one side of the series a chat line is about: by the name the side has now, so the line
 * follows a rename, and otherwise by the members the line captured.
 */
function ChatLineSide({
  bestOfId,
  sides,
  side,
}: {
  bestOfId: string
  sides: BestOfStartedMessage['sides']
  side: 0 | 1
}) {
  const bestOf = useLobbyBestOf(bestOfId)
  return (
    <SystemSide members={sides[side]} name={bestOf ? getBestOfSideName(bestOf, side) : undefined} />
  )
}

/** Announces a best-of series the host started, naming its format and who plays it. */
export function BestOfStartedLine({
  bestOfId,
  title,
  length,
  playAll,
  sides,
}: Omit<BestOfStartedMessage, 'id' | 'type' | 'time'>) {
  const { t } = useTranslation()
  const seriesFormat = bestOfFormatLabel({ length, playAll }, t)

  return title ? (
    <Trans t={t} i18nKey='lobbies.room.chat.bestOfStartedTitledLine'>
      Series started: <SystemImportant>{{ title } as TransInterpolation}</SystemImportant> ·{' '}
      {{ seriesFormat } as TransInterpolation} ·{' '}
      <ChatLineSide bestOfId={bestOfId} sides={sides} side={0} /> vs{' '}
      <ChatLineSide bestOfId={bestOfId} sides={sides} side={1} />
    </Trans>
  ) : (
    <Trans t={t} i18nKey='lobbies.room.chat.bestOfStartedLine'>
      Series started: {{ seriesFormat } as TransInterpolation} ·{' '}
      <ChatLineSide bestOfId={bestOfId} sides={sides} side={0} /> vs{' '}
      <ChatLineSide bestOfId={bestOfId} sides={sides} side={1} />
    </Trans>
  )
}

/**
 * Announces how a best-of series ended: who won it and by how much, that it was drawn, or the score
 * it stopped at.
 */
export function BestOfEndedLine({
  bestOfId,
  sides,
  score,
  outcome,
}: Omit<BestOfEndedMessage, 'id' | 'type' | 'time'>) {
  const { t } = useTranslation()

  if (outcome.kind === 'unfinished') {
    return t('lobbies.room.chat.bestOfEndedEarly', {
      defaultValue: 'The series was ended at {{score1}}–{{score2}}',
      score1: score[0],
      score2: score[1],
    })
  }
  if (outcome.kind === 'drawn') {
    return t('lobbies.room.chat.bestOfEndedDrawn', {
      defaultValue: 'The series ended in a draw, {{score1}}–{{score2}}',
      score1: score[0],
      score2: score[1],
    })
  }

  const winnerScore = score[outcome.winner]
  const loserScore = score[outcome.winner === 0 ? 1 : 0]
  return (
    <Trans t={t} i18nKey='lobbies.room.chat.bestOfWonLine'>
      <ChatLineSide bestOfId={bestOfId} sides={sides} side={outcome.winner} /> won the series{' '}
      {{ winnerScore }}–{{ loserScore }}
    </Trans>
  )
}

/** Announces a correction the host made to a best-of series' results or format. */
export function BestOfCorrectedLine({
  bestOfId,
  sides,
  correction,
}: Omit<BestOfCorrectedMessage, 'id' | 'type' | 'time'>) {
  const { t } = useTranslation()

  switch (correction.kind) {
    case 'gameResult': {
      const { gameNumber, result } = correction
      if (result.status === 'notCounted') {
        return t('lobbies.room.chat.bestOfGameNotCounted', {
          defaultValue: 'Game {{gameNumber}} no longer counts',
          gameNumber,
        })
      }
      return (
        <Trans t={t} i18nKey='lobbies.room.chat.bestOfGameWinnerSetLine'>
          Game {{ gameNumber }} now counts as a win for{' '}
          <ChatLineSide bestOfId={bestOfId} sides={sides} side={result.winner} />
        </Trans>
      )
    }
    case 'resultAdded': {
      return (
        <Trans t={t} i18nKey='lobbies.room.chat.bestOfResultAddedLine'>
          A win was added for{' '}
          <ChatLineSide bestOfId={bestOfId} sides={sides} side={correction.winner} />
        </Trans>
      )
    }
    case 'resultRemoved': {
      return (
        <Trans t={t} i18nKey='lobbies.room.chat.bestOfResultRemovedLine'>
          An added win for{' '}
          <ChatLineSide bestOfId={bestOfId} sides={sides} side={correction.winner} /> was removed
        </Trans>
      )
    }
    case 'format':
      if (correction.length === null) {
        return t('lobbies.room.chat.bestOfFormatOpenEnded', 'The series is now open-ended')
      }
      return correction.playAll
        ? t('lobbies.room.chat.bestOfFormatPlayAll', {
            defaultValue_one: 'The series is now {{count}} game, all played',
            defaultValue_other: 'The series is now {{count}} games, all played',
            count: correction.length,
          })
        : t('lobbies.room.chat.bestOfFormatBestOf', {
            defaultValue: 'The series is now a best of {{length}}',
            length: correction.length,
          })
    default:
      return correction satisfies never
  }
}

/** Announces that a correction left a decided best-of series undecided, so it runs again. */
export function BestOfReopenedLine({ score }: Omit<BestOfReopenedMessage, 'id' | 'type' | 'time'>) {
  const { t } = useTranslation()
  return t('lobbies.room.chat.bestOfReopened', {
    defaultValue: 'The series is open again at {{score1}}–{{score2}}',
    score1: score[0],
    score2: score[1],
  })
}
