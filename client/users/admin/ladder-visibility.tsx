import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import {
  AdminGetLadderHidesResponse,
  AdminHideFromLadderRequest,
  AdminUnhideFromLadderRequest,
  LADDER_HIDE_REASON_MAX_LENGTH,
  LadderHideJson,
} from '../../../common/ladder/ladder'
import {
  ALL_MATCHMAKING_TYPES,
  MatchmakingSeasonJson,
  MatchmakingType,
  matchmakingTypeToLabel,
  SeasonId,
} from '../../../common/matchmaking'
import { SbUserId } from '../../../common/users/sb-user-id'
import { useFormat } from '../../i18n/locale-formats'
import {
  adminGetLadderHides,
  adminHideFromLadder,
  adminUnhideFromLadder,
} from '../../ladder/action-creators'
import { FilledButton, TextButton } from '../../material/button'
import { CheckBox } from '../../material/check-box'
import { SelectOption } from '../../material/select/option'
import { Select } from '../../material/select/select'
import { TextField } from '../../material/text-field'
import { RequestHandlingSpec } from '../../network/abortable-thunk'
import { LoadingDotsArea } from '../../progress/dots'
import { useAppDispatch } from '../../redux-hooks'
import { bodyLarge, bodyMedium, labelMedium } from '../../styles/typography'
import { ConnectedUsername } from '../connected-username'
import { banDateFormat } from './punishment-form-fields'

const ErrorText = styled.div`
  ${bodyLarge};
  margin: 16px 0;
  color: var(--theme-error);
`

const Description = styled.div`
  ${bodyMedium};
  margin: 8px 0 16px;
  color: var(--theme-on-surface-variant);
`

const HidesTable = styled.table`
  width: 100%;
  margin: 16px 0 32px;
  table-layout: fixed;

  text-align: left;

  th,
  td {
    ${bodyMedium};
    padding: 4px;

    border: 1px solid var(--theme-outline-variant);
    overflow: hidden;
    overflow-wrap: anywhere;
    vertical-align: top;
  }

  th {
    ${labelMedium};
    color: var(--theme-on-surface-variant);
  }
`

const EmptyCell = styled.td`
  && {
    ${bodyLarge};
    color: var(--theme-on-surface-variant);
  }
`

const HideForm = styled.form`
  padding-bottom: 16px;

  display: flex;
  flex-direction: column;
  gap: 8px;
`

const ModeCheckBoxes = styled.div`
  display: flex;
  flex-wrap: wrap;
  column-gap: 16px;
`

const HideButton = styled(FilledButton)`
  align-self: flex-start;
`

/** Loads which ladders a user is hidden from, and lets staff hide them from more or undo it. */
export function LadderVisibility({ userId, isSelf }: { userId: SbUserId; isSelf: boolean }) {
  const dispatch = useAppDispatch()
  const [response, setResponse] = useState<ReadonlyDeep<AdminGetLadderHidesResponse>>()
  const [error, setError] = useState<Error>()
  const [isSaving, setIsSaving] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    dispatch(
      adminGetLadderHides(userId, {
        signal: controller.signal,
        onStart: () => {
          setResponse(undefined)
          setError(undefined)
        },
        onSuccess: setResponse,
        onError: setError,
      }),
    )
    return () => controller.abort()
  }, [dispatch, userId])

  const makeSaveSpec = (
    onSaved?: () => void,
  ): RequestHandlingSpec<AdminGetLadderHidesResponse> => ({
    onStart: () => {
      setIsSaving(true)
      setError(undefined)
    },
    onSuccess: updated => {
      setIsSaving(false)
      setResponse(updated)
      onSaved?.()
    },
    onError: err => {
      setIsSaving(false)
      setError(err)
    },
  })

  return (
    <>
      {error ? <ErrorText>{error.message}</ErrorText> : null}
      {response ? (
        <LadderVisibilityContent
          hides={response.hides}
          seasons={response.seasons}
          currentSeasonId={response.currentSeasonId}
          readOnly={isSelf}
          disabled={isSaving}
          onHide={(request, onHidden) =>
            dispatch(adminHideFromLadder(userId, request, makeSaveSpec(onHidden)))
          }
          onUnhide={request => dispatch(adminUnhideFromLadder(userId, request, makeSaveSpec()))}
        />
      ) : null}
      {!response && !error ? <LoadingDotsArea /> : null}
    </>
  )
}

export interface LadderVisibilityContentProps {
  hides: ReadonlyDeep<LadderHideJson[]>
  /** The seasons the user can be hidden in, newest first. */
  seasons: ReadonlyDeep<MatchmakingSeasonJson[]>
  currentSeasonId: SeasonId
  /** Whether to only list the hides, without a way to change them. */
  readOnly: boolean
  /** Whether changes are blocked for now, e.g. because one is being saved. */
  disabled: boolean
  /** `onHidden` must be called once the request has succeeded. */
  onHide: (request: AdminHideFromLadderRequest, onHidden: () => void) => void
  onUnhide: (request: AdminUnhideFromLadderRequest) => void
}

export function LadderVisibilityContent({
  hides,
  seasons,
  currentSeasonId,
  readOnly,
  disabled,
  onHide,
  onUnhide,
}: LadderVisibilityContentProps) {
  const { t } = useTranslation()
  const dateFormatter = useFormat(banDateFormat)

  const [seasonId, setSeasonId] = useState(currentSeasonId)
  const [selectedTypes, setSelectedTypes] = useState<ReadonlySet<MatchmakingType>>(new Set())
  const [reason, setReason] = useState('')

  const seasonNames = new Map(seasons.map(s => [s.id, s.name]))
  const hiddenTypes = new Set(
    hides.filter(h => h.seasonId === seasonId).map(h => h.matchmakingType),
  )
  const typesToHide = ALL_MATCHMAKING_TYPES.filter(
    type => selectedTypes.has(type) && !hiddenTypes.has(type),
  )
  const canHide = !disabled && typesToHide.length > 0

  const onSubmit = () => {
    if (canHide) {
      onHide(
        { seasonId, matchmakingTypes: typesToHide, reason: reason.trim() || undefined },
        () => {
          setSelectedTypes(new Set())
          setReason('')
        },
      )
    }
  }

  return (
    <>
      <Description>
        Hides this player from a mode&apos;s ladder for one season, moving everyone below them up.
        They keep their MMR, points and record and can still play ranked, but have no ladder rank.
        They aren&apos;t notified. To hide a player from a league, ban them on the league&apos;s
        page.
      </Description>
      <HidesTable>
        <thead>
          <tr>
            <th>Season</th>
            <th>Mode</th>
            <th>Hidden by</th>
            <th>Hidden at</th>
            <th>Reason</th>
            {readOnly ? null : <th aria-label='Actions' />}
          </tr>
        </thead>
        <tbody>
          {hides.length ? (
            hides.map(h => (
              <tr key={`${h.seasonId}|${h.matchmakingType}`} data-testid='ladder-hide-row'>
                <td>{seasonNames.get(h.seasonId) ?? h.seasonId}</td>
                <td>{matchmakingTypeToLabel(h.matchmakingType, t)}</td>
                <td>
                  {h.hiddenBy !== undefined ? <ConnectedUsername userId={h.hiddenBy} /> : 'Unknown'}
                </td>
                <td>{dateFormatter.format(h.hiddenAt)}</td>
                <td>{h.reason ?? ''}</td>
                {readOnly ? null : (
                  <td>
                    <TextButton
                      label='Show again'
                      disabled={disabled}
                      onClick={() =>
                        onUnhide({ seasonId: h.seasonId, matchmakingType: h.matchmakingType })
                      }
                    />
                  </td>
                )}
              </tr>
            ))
          ) : (
            <tr>
              <EmptyCell colSpan={readOnly ? 5 : 6}>Not hidden from any ladder</EmptyCell>
            </tr>
          )}
        </tbody>
      </HidesTable>
      {readOnly ? null : (
        <HideForm
          noValidate={true}
          onSubmit={event => {
            event.preventDefault()
            onSubmit()
          }}>
          <Select
            label='Season'
            value={seasonId}
            allowErrors={false}
            disabled={disabled}
            tabIndex={0}
            onChange={(value: SeasonId) => setSeasonId(value)}>
            {seasons.map(s => (
              <SelectOption
                key={s.id}
                value={s.id}
                text={s.id === currentSeasonId ? `${s.name} (current)` : s.name}
              />
            ))}
          </Select>
          <ModeCheckBoxes>
            {ALL_MATCHMAKING_TYPES.map(type => (
              <CheckBox
                key={type}
                label={matchmakingTypeToLabel(type, t)}
                checked={hiddenTypes.has(type) || selectedTypes.has(type)}
                disabled={disabled || hiddenTypes.has(type)}
                inputProps={{ tabIndex: 0 }}
                onChange={event => {
                  const updated = new Set(selectedTypes)
                  if (event.target.checked) {
                    updated.add(type)
                  } else {
                    updated.delete(type)
                  }
                  setSelectedTypes(updated)
                }}
              />
            ))}
          </ModeCheckBoxes>
          <TextField
            value={reason}
            onChange={event => setReason(event.target.value)}
            label='Reason (optional, admin-only)'
            floatingLabel={true}
            allowErrors={false}
            maxLength={LADDER_HIDE_REASON_MAX_LENGTH}
            disabled={disabled}
            inputProps={{
              tabIndex: 0,
              autoCapitalize: 'off',
              autoComplete: 'off',
              autoCorrect: 'off',
              spellCheck: false,
            }}
          />
          <HideButton
            label='Hide from ladder'
            type='submit'
            disabled={!canHide}
            testName='hide-from-ladder-button'
          />
        </HideForm>
      )}
    </>
  )
}
