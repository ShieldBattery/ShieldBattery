import { useState } from 'react'
import styled from 'styled-components'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { openDialog } from '../../dialogs/action-creators'
import { DialogType } from '../../dialogs/dialog-type'
import { ReportRole } from '../../games/report-punishments'
import { GameReportReason } from '../../gql/graphql'
import { OutlinedButton } from '../../material/button'
import { useAppDispatch } from '../../redux-hooks'
import { BodyMedium } from '../../styles/typography'

const Container = styled.div`
  max-width: 720px;
  padding: 16px;

  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
`

// A made-up report and players: submitting sends real requests, which fail for these ids and show
// the dialog's error state
const REPORT_ID = '00000000-0000-4000-8000-000000000000'
const REPORTED_USER = { id: makeSbUserId(999_001), name: 'ReportedPlayer' }
const REPORTER = { id: makeSbUserId(999_002), name: 'ReporterWithAVeryLongName' }

interface Scenario {
  label: string
  role: ReportRole
  reportReason: GameReportReason
  reportPending: boolean
}

const SCENARIOS: ReadonlyArray<Scenario> = [
  {
    label: 'Reported player, abusive chat',
    role: 'reported',
    reportReason: GameReportReason.AbusiveChat,
    reportPending: true,
  },
  {
    label: 'Reported player, cheating',
    role: 'reported',
    reportReason: GameReportReason.Cheating,
    reportPending: true,
  },
  {
    label: 'Reporter',
    role: 'reporter',
    reportReason: GameReportReason.AbusiveChat,
    reportPending: true,
  },
  {
    label: 'Reported player, report already resolved',
    role: 'reported',
    reportReason: GameReportReason.Griefing,
    reportPending: false,
  },
]

export function PunishDialogTest() {
  const dispatch = useAppDispatch()
  const [lastOutcome, setLastOutcome] = useState<string>()

  return (
    <Container>
      <BodyMedium>
        Pick Account ban in the dialog to see the ban fields. Submitting sends real requests.
      </BodyMedium>
      {SCENARIOS.map(scenario => (
        <OutlinedButton
          key={scenario.label}
          label={scenario.label}
          onClick={() =>
            dispatch(
              openDialog({
                type: DialogType.PunishFromReport,
                initData: {
                  user: scenario.role === 'reported' ? REPORTED_USER : REPORTER,
                  role: scenario.role,
                  gameReportId: REPORT_ID,
                  reportReason: scenario.reportReason,
                  reportPending: scenario.reportPending,
                  onPunished: outcome => setLastOutcome(JSON.stringify(outcome)),
                },
              }),
            )
          }
        />
      ))}
      {lastOutcome ? <BodyMedium>Last outcome: {lastOutcome}</BodyMedium> : null}
    </Container>
  )
}
