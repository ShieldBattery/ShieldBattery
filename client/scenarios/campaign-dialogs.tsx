import { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { filterColorCodes } from '../../common/maps'
import {
  CampaignErrorCode,
  CampaignInfoJson,
  CampaignReportId,
  MAX_CAMPAIGN_DESCRIPTION_LENGTH,
  MAX_CAMPAIGN_NAME_LENGTH,
  MAX_CAMPAIGN_SCENARIOS,
  SbCampaignId,
} from '../../common/sandbox/campaign-api'
import {
  ALL_SCENARIO_REPORT_KINDS,
  GetScenariosQueryParams,
  MAX_SCENARIO_DELIST_NOTE_LENGTH,
  MAX_SCENARIO_REPORT_NOTE_LENGTH,
  SbScenarioId,
  ScenarioInfoJson,
  ScenarioReportKind,
  ScenarioReportStatus,
  ScenarioVisibility,
} from '../../common/sandbox/scenario-api'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { MaterialIcon } from '../icons/material/material-icon'
import { RoomChip } from '../lobbies/room/room-parts'
import { MapInfoImage } from '../maps/map-image'
import { MapRowThumbnail } from '../maps/map-row-parts'
import { useAutoFocusRef } from '../material/auto-focus'
import { OutlinedButton, TextButton } from '../material/button'
import { CheckBox } from '../material/check-box'
import { Dialog } from '../material/dialog'
import { RadioButton, RadioGroup } from '../material/radio'
import { SegmentedButtonGroup } from '../material/segmented-button'
import { TextField } from '../material/text-field'
import { Tooltip } from '../material/tooltip'
import { isFetchError } from '../network/fetch-errors'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { bodyLarge, bodyMedium, bodySmall, singleLine, titleSmall } from '../styles/typography'
import {
  createCampaign,
  deleteCampaign,
  reportCampaign,
  setCampaignDelisted,
  setCampaignReportStatus,
  setCampaignScenarios,
  setCampaignVisibility,
  updateCampaign,
} from './campaign-actions'
import { ListPlaceholder, LoadMoreRow } from './scenario-browse'
import { reportKindLabel } from './scenario-dialogs'
import { useScenarioList } from './scenario-lists'
import { visibilityLabel } from './scenario-text'
import { ScenarioMatchup } from './scenario-tile'

const StyledDialog = styled(Dialog)`
  max-width: 560px;
`

const Layout = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const Body = styled.div`
  ${bodyLarge};
  overflow-wrap: anywhere;
`

const Intro = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const ErrorText = styled.div`
  ${bodyLarge};
  color: var(--theme-error);
`

/** The words for an error a campaign request failed with, for a viewer to read. */
export function campaignErrorText(err: unknown, t: TFunction): string {
  const code = isFetchError(err) ? err.code : undefined
  switch (code) {
    case CampaignErrorCode.Empty:
      return t('campaigns.errors.empty', 'Add a scenario first: an empty campaign stays unlisted.')
    case CampaignErrorCode.PublishingRestricted:
      return t('scenarios.errors.publishingRestricted', "You're restricted from publishing.")
    case CampaignErrorCode.DelistedByStaff:
      return t(
        'campaigns.errors.delistedByStaff',
        'Staff took this campaign out of the listings, so only staff can list it again.',
      )
    case CampaignErrorCode.ReportingRestricted:
      return t('scenarios.errors.reportingRestricted', "You're restricted from reporting.")
    case CampaignErrorCode.ScenarioNotAddable:
      return t(
        'campaigns.errors.scenarioNotAddable',
        'Only your own scenarios and public or official ones can be added.',
      )
    case CampaignErrorCode.DuplicateScenario:
      return t('campaigns.errors.duplicate', 'That scenario is in the campaign already.')
    case CampaignErrorCode.TooManyScenarios:
      return t('campaigns.errors.tooMany', {
        defaultValue: 'A campaign holds at most {{max}} scenarios.',
        max: MAX_CAMPAIGN_SCENARIOS,
      })
    case CampaignErrorCode.Deleted:
      return t('campaigns.errors.deleted', 'This campaign was deleted.')
    case CampaignErrorCode.NotFound:
      return t('campaigns.errors.notFound', 'This campaign could not be found.')
    case CampaignErrorCode.NotAuthor:
      return t('campaigns.errors.notAuthor', 'Only its author can change this campaign.')
    default:
      if (isFetchError(err) && err.status === 429) {
        return t(
          'scenarios.errors.rateLimited',
          "You've done that too often recently. Please try again later.",
        )
      }
      return t('scenarios.errors.generic', 'Something went wrong. Please try again later.')
  }
}

function tooLong(text: string, max: number): boolean {
  return [...text].length > max
}

export interface CampaignCreateDialogProps extends CommonDialogProps {
  onCreated: (campaign: CampaignInfoJson) => void
}

/** Makes a new, empty, unlisted campaign for the viewer, from a name and a description. */
export function CampaignCreateDialog({ onCreated, onCancel, close }: CampaignCreateDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const inputRef = useAutoFocusRef<HTMLInputElement>()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const nameTooLong = tooLong(name, MAX_CAMPAIGN_NAME_LENGTH)
  const descriptionTooLong = tooLong(description, MAX_CAMPAIGN_DESCRIPTION_LENGTH)
  const canSave = !!name.trim() && !nameTooLong && !descriptionTooLong && !sending

  const onSave = () => {
    if (!canSave) {
      return
    }
    setSending(true)
    setError(undefined)
    dispatch(
      createCampaign(
        { name: name.trim(), description: description.trim() || undefined },
        {
          onSuccess: ({ campaign }) => {
            close()
            onCreated(campaign)
          },
          onError: err => {
            setSending(false)
            setError(campaignErrorText(err, t))
          },
        },
      ),
    )
  }

  return (
    <StyledDialog
      title={t('campaigns.create.title', 'New campaign')}
      buttons={[
        <TextButton
          key='cancel'
          label={t('common.actions.cancel', 'Cancel')}
          disabled={sending}
          onClick={onCancel}
        />,
        <TextButton
          key='create'
          label={t('campaigns.create.confirm', 'Create')}
          disabled={!canSave}
          testName='campaign-create-confirm'
          onClick={onSave}
        />,
      ]}
      onCancel={onCancel}>
      <Layout>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <Intro>
          {t(
            'campaigns.create.intro',
            'A campaign is a series of scenarios to play in order. Only you can see it until ' +
              'you make it public.',
          )}
        </Intro>
        <form
          noValidate={true}
          onSubmit={e => {
            e.preventDefault()
            onSave()
          }}>
          <TextField
            label={t('campaigns.create.nameLabel', 'Campaign name')}
            floatingLabel={true}
            value={name}
            ref={inputRef}
            disabled={sending}
            errorText={
              nameTooLong
                ? t('campaigns.create.nameTooLong', {
                    defaultValue: 'Keep it under {{max}} characters.',
                    max: MAX_CAMPAIGN_NAME_LENGTH,
                  })
                : undefined
            }
            inputProps={{ tabIndex: 0 }}
            onChange={e => setName(e.target.value)}
          />
        </form>
        <TextField
          label={t('campaigns.create.descriptionLabel', 'Description (optional)')}
          multiline={true}
          rows={3}
          maxRows={8}
          value={description}
          disabled={sending}
          errorText={
            descriptionTooLong
              ? t('campaigns.create.descriptionTooLong', {
                  defaultValue: 'Keep it under {{max}} characters.',
                  max: MAX_CAMPAIGN_DESCRIPTION_LENGTH,
                })
              : undefined
          }
          onChange={e => setDescription(e.target.value)}
        />
      </Layout>
    </StyledDialog>
  )
}

export interface CampaignEditDialogProps extends CommonDialogProps {
  campaignId: SbCampaignId
  /** Which of the campaign's details the dialog changes. */
  field: 'name' | 'description'
  value: string
  onSaved: (campaign: CampaignInfoJson) => void
}

/** Renames one of the viewer's campaigns, or changes its description. */
export function CampaignEditDialog({
  campaignId,
  field,
  value: initialValue,
  onSaved,
  onCancel,
  close,
}: CampaignEditDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const inputRef = useAutoFocusRef<HTMLInputElement>()
  const [value, setValue] = useState(initialValue)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const max = field === 'name' ? MAX_CAMPAIGN_NAME_LENGTH : MAX_CAMPAIGN_DESCRIPTION_LENGTH
  const isTooLong = tooLong(value, max)
  const canSave = !isTooLong && !sending && (field === 'description' || !!value.trim())

  const onSave = () => {
    if (!canSave) {
      return
    }
    setSending(true)
    setError(undefined)
    dispatch(
      updateCampaign(
        campaignId,
        { [field]: value.trim() },
        {
          onSuccess: ({ campaign }) => {
            close()
            onSaved(campaign)
          },
          onError: err => {
            setSending(false)
            setError(campaignErrorText(err, t))
          },
        },
      ),
    )
  }

  const errorText = isTooLong
    ? t('campaigns.create.nameTooLong', {
        defaultValue: 'Keep it under {{max}} characters.',
        max,
      })
    : undefined

  return (
    <StyledDialog
      title={
        field === 'name'
          ? t('campaigns.rename.title', 'Rename campaign')
          : t('campaigns.description.title', 'Edit description')
      }
      buttons={[
        <TextButton
          key='cancel'
          label={t('common.actions.cancel', 'Cancel')}
          disabled={sending}
          onClick={onCancel}
        />,
        <TextButton
          key='save'
          label={t('common.actions.save', 'Save')}
          disabled={!canSave}
          onClick={onSave}
        />,
      ]}
      onCancel={onCancel}>
      <Layout>
        {error ? <ErrorText>{error}</ErrorText> : null}
        {field === 'name' ? (
          <form
            noValidate={true}
            onSubmit={e => {
              e.preventDefault()
              onSave()
            }}>
            <TextField
              label={t('campaigns.create.nameLabel', 'Campaign name')}
              floatingLabel={true}
              value={value}
              ref={inputRef}
              disabled={sending}
              errorText={errorText}
              inputProps={{ tabIndex: 0 }}
              onChange={e => setValue(e.target.value)}
            />
          </form>
        ) : (
          <>
            <Intro>
              {t(
                'campaigns.description.intro',
                'Say what the campaign teaches and who it is for. Players see this on its page.',
              )}
            </Intro>
            <TextField
              label={t('campaigns.description.label', 'Description')}
              multiline={true}
              rows={4}
              maxRows={12}
              value={value}
              disabled={sending}
              errorText={errorText}
              onChange={e => setValue(e.target.value)}
            />
          </>
        )}
      </Layout>
    </StyledDialog>
  )
}

export interface CampaignDeleteDialogProps extends CommonDialogProps {
  campaignId: SbCampaignId
  name: string
  onDeleted: () => void
}

/** Deletes one of the viewer's campaigns. Its scenarios stay as they are. */
export function CampaignDeleteDialog({
  campaignId,
  name,
  onDeleted,
  onCancel,
  close,
}: CampaignDeleteDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()

  const onDelete = () => {
    setSending(true)
    setError(undefined)
    dispatch(
      deleteCampaign(campaignId, {
        onSuccess: () => {
          close()
          onDeleted()
        },
        onError: err => {
          setSending(false)
          setError(campaignErrorText(err, t))
        },
      }),
    )
  }

  return (
    <StyledDialog
      title={t('campaigns.delete.title', 'Delete campaign?')}
      buttons={[
        <TextButton
          key='cancel'
          label={t('common.actions.cancel', 'Cancel')}
          disabled={sending}
          onClick={onCancel}
        />,
        <TextButton
          key='delete'
          label={t('common.actions.delete', 'Delete')}
          disabled={sending}
          onClick={onDelete}
        />,
      ]}
      onCancel={onCancel}>
      <Layout>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <Body>
          {t(
            'campaigns.delete.body',
            'Delete “{{name}}”? Links to it stop working. Its scenarios stay as they are. ' +
              "This can't be undone.",
            { name },
          )}
        </Body>
      </Layout>
    </StyledDialog>
  )
}

export interface CampaignPublishDialogProps extends CommonDialogProps {
  campaignId: SbCampaignId
  name: string
  onPublished: (campaign: CampaignInfoJson) => void
}

/** Makes one of the viewer's campaigns public, once they confirm who will see it. */
export function CampaignPublishDialog({
  campaignId,
  name,
  onPublished,
  onCancel,
  close,
}: CampaignPublishDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()

  const onPublish = () => {
    setSending(true)
    setError(undefined)
    dispatch(
      setCampaignVisibility(campaignId, ScenarioVisibility.Public, {
        onSuccess: ({ campaign }) => {
          close()
          onPublished(campaign)
        },
        onError: err => {
          setSending(false)
          setError(campaignErrorText(err, t))
        },
      }),
    )
  }

  return (
    <StyledDialog
      title={t('campaigns.publish.title', 'Make “{{name}}” public?', { name })}
      buttons={[
        <TextButton
          key='cancel'
          label={t('common.actions.cancel', 'Cancel')}
          disabled={sending}
          onClick={onCancel}
        />,
        <TextButton
          key='publish'
          label={t('scenarios.publish.confirm', 'Make public')}
          disabled={sending}
          onClick={onPublish}
        />,
      ]}
      onCancel={onCancel}>
      <Layout>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <Body>
          {t(
            'campaigns.publish.body',
            "It's listed on the Scenarios tab, where everyone can find, play and copy it.",
          )}
        </Body>
        <Intro>
          {t(
            'campaigns.publish.unlistedScenarios',
            'Players can open every scenario in it, your unlisted ones too.',
          )}
        </Intro>
      </Layout>
    </StyledDialog>
  )
}

export interface CampaignReportDialogProps extends CommonDialogProps {
  campaignId: SbCampaignId
}

/** Tells staff something is wrong with someone else's campaign. */
export function CampaignReportDialog({ campaignId, onCancel, close }: CampaignReportDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const [kind, setKind] = useState<ScenarioReportKind>()
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const isTooLong = tooLong(note, MAX_SCENARIO_REPORT_NOTE_LENGTH)

  const onSubmit = () => {
    if (!kind) {
      return
    }
    setSending(true)
    setError(undefined)
    dispatch(
      reportCampaign(
        campaignId,
        { kind, note: note.trim() || undefined },
        {
          onSuccess: () => {
            snackbarController.showSnackbar(
              t('scenarios.report.sent', 'Thanks! Staff will take a look.'),
            )
            close()
          },
          onError: err => {
            setSending(false)
            setError(campaignErrorText(err, t))
          },
        },
      ),
    )
  }

  return (
    <StyledDialog
      title={t('scenarios.report.title', 'Report a problem')}
      buttons={[
        <TextButton
          key='cancel'
          label={t('common.actions.cancel', 'Cancel')}
          disabled={sending}
          onClick={onCancel}
        />,
        <TextButton
          key='send'
          label={t('scenarios.report.send', 'Send to staff')}
          disabled={sending || !kind || isTooLong}
          onClick={onSubmit}
        />,
      ]}
      onCancel={onCancel}
      showCloseButton={true}>
      <Layout>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <RadioGroup
          value={kind}
          dense={true}
          onChange={e => setKind(e.target.value as ScenarioReportKind)}>
          {ALL_SCENARIO_REPORT_KINDS.map(k => (
            <RadioButton key={k} value={k} label={reportKindLabel(k, t)} disabled={sending} />
          ))}
        </RadioGroup>
        <TextField
          label={t('scenarios.report.note', 'Anything staff should know? (optional)')}
          multiline={true}
          rows={2}
          maxRows={6}
          value={note}
          disabled={sending}
          errorText={
            isTooLong
              ? t('scenarios.report.noteTooLong', {
                  defaultValue: 'Keep it under {{max}} characters.',
                  max: MAX_SCENARIO_REPORT_NOTE_LENGTH,
                })
              : undefined
          }
          onChange={e => setNote(e.target.value)}
        />
      </Layout>
    </StyledDialog>
  )
}

// Only staff delist campaigns, so this dialog isn't translated.

export interface CampaignDelistDialogProps extends CommonDialogProps {
  campaignId: SbCampaignId
  name: string
  /** A campaign report to resolve once the campaign is delisted. */
  reportId?: CampaignReportId
  onDelisted: (campaign: CampaignInfoJson) => void
}

/**
 * Takes a campaign out of the listings as staff, with an optional note for its author, who keeps
 * it (unlisted, its links still work). Only staff can list it again. When opened for a report,
 * delisting also resolves the report.
 */
export function CampaignDelistDialog({
  campaignId,
  name,
  reportId,
  onDelisted,
  onCancel,
  close,
}: CampaignDelistDialogProps) {
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const isTooLong = tooLong(note, MAX_SCENARIO_DELIST_NOTE_LENGTH)

  const onDelist = () => {
    setSending(true)
    setError(undefined)
    dispatch(
      setCampaignDelisted(
        campaignId,
        { delisted: true, note: note.trim() || undefined },
        {
          onSuccess: ({ campaign }) => {
            const done = (message: string) => {
              close()
              snackbarController.showSnackbar(message)
              onDelisted(campaign)
            }
            if (!reportId) {
              done('Delisted')
              return
            }
            dispatch(
              setCampaignReportStatus(reportId, ScenarioReportStatus.Resolved, {
                onSuccess: () => done('Delisted and resolved the report'),
                onError: err => done(`Delisted, but couldn't resolve the report: ${err.message}`),
              }),
            )
          },
          onError: err => {
            setSending(false)
            setError(isFetchError(err) ? `${err.status}: ${err.code ?? err.message}` : err.message)
          },
        },
      ),
    )
  }

  return (
    <StyledDialog
      title={`Delist ${name}?`}
      buttons={[
        <TextButton key='cancel' label='Cancel' disabled={sending} onClick={onCancel} />,
        <TextButton
          key='delist'
          label='Delist'
          disabled={sending || isTooLong}
          onClick={onDelist}
        />,
      ]}
      onCancel={onCancel}
      showCloseButton={true}>
      <Layout>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <Intro>
          Takes this campaign out of the listings. Its author keeps it and its links still work.
          Only staff can list it again.
        </Intro>
        <TextField
          label='Note for the author (optional)'
          multiline={true}
          rows={2}
          maxRows={6}
          value={note}
          disabled={sending}
          errorText={
            isTooLong ? `Keep it under ${MAX_SCENARIO_DELIST_NOTE_LENGTH} characters.` : undefined
          }
          onChange={e => setNote(e.target.value)}
        />
      </Layout>
    </StyledDialog>
  )
}

/** The lists the scenario picker offers scenarios from. */
enum PickerSource {
  Yours = 'yours',
  Official = 'official',
  Public = 'public',
}

const PickerDialog = styled(Dialog)`
  max-width: 640px;
`

const PickerLayout = styled.div`
  display: flex;
  flex-direction: column;
  gap: 12px;
`

const PickerList = styled.ul`
  height: min(360px, 50vh);
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;

  display: flex;
  flex-direction: column;
  gap: 4px;
`

const PickerRow = styled.li<{ $disabled: boolean }>`
  min-height: 56px;
  padding: 4px 8px 4px 0;

  display: flex;
  align-items: center;
  gap: 12px;

  border-radius: 6px;
  opacity: ${props => (props.$disabled ? 0.6 : 1)};
  cursor: ${props => (props.$disabled ? 'default' : 'pointer')};

  &:hover {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.04);
  }
`

const PickerCheck = styled(CheckBox)`
  flex-shrink: 0;
`

const PickerText = styled.div`
  flex: 1 1 auto;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 2px;
`

const PickerName = styled.span`
  ${titleSmall};
  ${singleLine};
  color: var(--theme-on-surface);
`

const PickerMeta = styled.span`
  ${bodySmall};
  ${singleLine};
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--color-grey-blue80);
`

const PickerChip = styled(RoomChip)`
  flex-shrink: 0;
  padding-block: 2px;
`

const SelectedCount = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

/** One scenario the picker offers, with whether it is picked, or in the campaign already. */
function PickerScenarioRow({
  scenario,
  inCampaign,
  picked,
  showVisibility,
  onToggle,
}: {
  scenario: ScenarioInfoJson
  inCampaign: boolean
  /** Whether the row names the scenario's visibility and leaves out its (the viewer's) name. */
  showVisibility: boolean
  picked: boolean
  onToggle: () => void
}) {
  const { t } = useTranslation()
  const map = useAppSelector(s => s.maps.byId.get(scenario.mapId))
  const authorName = useAppSelector(s => s.users.byId.get(scenario.authorId)?.name)
  const row = (
    <PickerRow
      $disabled={inCampaign}
      onClick={event => {
        // The check box's own clicks change it through its onChange
        if (!inCampaign && !(event.target instanceof HTMLInputElement)) {
          onToggle()
        }
      }}>
      <PickerCheck checked={inCampaign || picked} disabled={inCampaign} onChange={onToggle} />
      <MapRowThumbnail>
        {map ? (
          <MapInfoImage map={map} size={48} forceAspectRatio={1} noImageElem={<span />} />
        ) : null}
      </MapRowThumbnail>
      <PickerText>
        <PickerName>{scenario.name}</PickerName>
        <PickerMeta>
          <ScenarioMatchup race={scenario.race} opponentRaces={scenario.opponentRaces} />
          {map ? <span>· {filterColorCodes(map.name)}</span> : null}
          {authorName && !showVisibility ? (
            <span>· {t('scenarios.tile.byAuthor', 'by {{author}}', { author: authorName })}</span>
          ) : null}
        </PickerMeta>
      </PickerText>
      {showVisibility ? <PickerChip>{visibilityLabel(scenario.visibility, t)}</PickerChip> : null}
    </PickerRow>
  )
  return inCampaign ? (
    <Tooltip text={t('campaigns.picker.inCampaign', 'In this campaign already')} position='top'>
      {row}
    </Tooltip>
  ) : (
    row
  )
}

export interface CampaignAddScenariosDialogProps extends CommonDialogProps {
  campaignId: SbCampaignId
  /** The scenarios the campaign holds now, in order. */
  scenarioIds: ReadonlyArray<SbScenarioId>
  onAdded: (campaign: CampaignInfoJson) => void
}

/**
 * Picks scenarios to add to the end of one of the viewer's campaigns, from their own scenarios and
 * the official and public ones, searched by name.
 */
export function CampaignAddScenariosDialog({
  campaignId,
  scenarioIds,
  onAdded,
  onCancel,
  close,
}: CampaignAddScenariosDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const searchRef = useAutoFocusRef<HTMLInputElement>()
  const [source, setSource] = useState(PickerSource.Yours)
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<SbScenarioId[]>([])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()

  const q = search.trim() || undefined
  let params: GetScenariosQueryParams
  switch (source) {
    case PickerSource.Yours:
      params = { mine: true, q }
      break
    case PickerSource.Official:
      params = { visibility: ScenarioVisibility.Official, q }
      break
    case PickerSource.Public:
      params = { visibility: ScenarioVisibility.Public, q }
      break
    default:
      params = source satisfies never
  }
  const list = useScenarioList(params)
  const room = MAX_CAMPAIGN_SCENARIOS - scenarioIds.length

  const toggle = (id: SbScenarioId) =>
    setPicked(old => {
      if (old.includes(id)) {
        return old.filter(p => p !== id)
      }
      return old.length < room ? [...old, id] : old
    })

  const onAdd = () => {
    if (!picked.length) {
      return
    }
    setSending(true)
    setError(undefined)
    dispatch(
      setCampaignScenarios(campaignId, [...scenarioIds, ...picked], {
        onSuccess: ({ campaign }) => {
          close()
          onAdded(campaign)
        },
        onError: err => {
          setSending(false)
          setError(campaignErrorText(err, t))
        },
      }),
    )
  }

  let emptyText: string
  if (q) {
    emptyText = t('campaigns.picker.noMatches', 'No scenarios match your search.')
  } else if (source === PickerSource.Yours) {
    emptyText = t('campaigns.picker.yoursEmpty', "You haven't saved a scenario yet.")
  } else {
    emptyText = t('campaigns.picker.listedEmpty', 'There are no scenarios here yet.')
  }

  return (
    <PickerDialog
      title={t('campaigns.picker.title', 'Add scenarios')}
      buttons={[
        <TextButton
          key='cancel'
          label={t('common.actions.cancel', 'Cancel')}
          disabled={sending}
          onClick={onCancel}
        />,
        <TextButton
          key='add'
          label={
            picked.length
              ? t('campaigns.picker.addCount', {
                  defaultValue: 'Add {{count}}',
                  count: picked.length,
                })
              : t('campaigns.picker.add', 'Add')
          }
          disabled={sending || !picked.length}
          testName='campaign-picker-add'
          onClick={onAdd}
        />,
      ]}
      onCancel={onCancel}>
      <PickerLayout>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <SegmentedButtonGroup
          segments={[
            { value: PickerSource.Yours, label: t('campaigns.picker.yours', 'Yours') },
            { value: PickerSource.Official, label: t('scenarios.visibility.official', 'Official') },
            { value: PickerSource.Public, label: t('scenarios.tab.public', 'From players') },
          ]}
          value={source}
          onChange={setSource}
          fullWidth={true}
        />
        <TextField
          label={t('scenarios.filters.search', 'Search scenarios')}
          dense={true}
          allowErrors={false}
          hasClearButton={true}
          value={search}
          ref={searchRef}
          leadingIcons={[<MaterialIcon key='search' icon='search' />]}
          onChange={e => setSearch(e.target.value)}
        />
        <PickerList>
          {list.scenarios?.length ? (
            <>
              {list.scenarios.map(s => (
                <PickerScenarioRow
                  key={s.id}
                  scenario={s}
                  inCampaign={scenarioIds.includes(s.id)}
                  picked={picked.includes(s.id)}
                  showVisibility={source === PickerSource.Yours}
                  onToggle={() => toggle(s.id)}
                />
              ))}
              {list.loading ? <LoadingDotsArea /> : null}
              {list.hasMore && !list.loading ? (
                <LoadMoreRow>
                  <OutlinedButton
                    label={t('scenarios.browse.loadMore', 'Load more')}
                    onClick={list.loadMore}
                  />
                </LoadMoreRow>
              ) : null}
            </>
          ) : (
            <ListPlaceholder
              failed={list.failed}
              loaded={!!list.scenarios}
              onRetry={list.loadMore}
              emptyText={emptyText}
              quiet={true}
            />
          )}
        </PickerList>
        <SelectedCount>
          {picked.length >= room
            ? t('campaigns.picker.full', {
                defaultValue: 'A campaign holds at most {{max}} scenarios.',
                max: MAX_CAMPAIGN_SCENARIOS,
              })
            : t(
                'campaigns.picker.addsToEnd',
                'Picked scenarios go at the end, in the order picked.',
              )}
        </SelectedCount>
      </PickerLayout>
    </PickerDialog>
  )
}
