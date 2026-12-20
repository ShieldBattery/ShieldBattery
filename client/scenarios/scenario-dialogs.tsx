import { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { MAX_SANDBOX_SCENARIO_NAME_LENGTH } from '../../common/sandbox/scenario'
import {
  ALL_SCENARIO_REPORT_KINDS,
  MAX_SCENARIO_DELIST_NOTE_LENGTH,
  MAX_SCENARIO_DESCRIPTION_LENGTH,
  MAX_SCENARIO_REPORT_NOTE_LENGTH,
  SbScenarioId,
  ScenarioErrorCode,
  ScenarioInfoJson,
  ScenarioReportId,
  ScenarioReportKind,
  ScenarioReportStatus,
  ScenarioVisibility,
} from '../../common/sandbox/scenario-api'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { useForm, useFormCallbacks } from '../forms/form-hook'
import { composeValidators, maxLength, required } from '../forms/validators'
import { useAutoFocusRef } from '../material/auto-focus'
import { TextButton } from '../material/button'
import { Dialog } from '../material/dialog'
import { RadioButton, RadioGroup } from '../material/radio'
import { TextField } from '../material/text-field'
import { isFetchError } from '../network/fetch-errors'
import { useAppDispatch } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { bodyLarge, bodyMedium } from '../styles/typography'
import {
  deleteScenario,
  reportScenario,
  setScenarioDelisted,
  setScenarioReportStatus,
  setScenarioVisibility,
  updateScenario,
} from './action-creators'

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

/** The words for an error a scenario request failed with, for a viewer to read. */
export function scenarioErrorText(err: unknown, t: TFunction): string {
  const code = isFetchError(err) ? err.code : undefined
  switch (code) {
    case ScenarioErrorCode.NotPassed:
      return t(
        'scenarios.errors.notPassed',
        'Pass the newest version in Try first: a scenario with goals goes public once its author ' +
          'has passed it.',
      )
    case ScenarioErrorCode.PublishingRestricted:
      return t('scenarios.errors.publishingRestricted', "You're restricted from publishing.")
    case ScenarioErrorCode.DelistedByStaff:
      return t(
        'scenarios.errors.delistedByStaff',
        'Staff took this scenario out of the listings, so only staff can list it again.',
      )
    case ScenarioErrorCode.ReportingRestricted:
      return t('scenarios.errors.reportingRestricted', "You're restricted from reporting.")
    case ScenarioErrorCode.Deleted:
      return t('scenarios.errors.deleted', 'This scenario was deleted.')
    case ScenarioErrorCode.NotFound:
      return t('scenarios.errors.notFound', 'This scenario could not be found.')
    case ScenarioErrorCode.NotAuthor:
      return t('scenarios.errors.notAuthor', 'Only its author can change this scenario.')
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

const nameValidator = composeValidators(
  required(t => t('scenarios.rename.nameRequired', 'Enter a scenario name')),
  maxLength(MAX_SANDBOX_SCENARIO_NAME_LENGTH),
)

interface NameModel {
  name: string
}

export interface ScenarioRenameDialogProps extends CommonDialogProps {
  scenarioId: SbScenarioId
  currentName: string
  onRenamed: (scenario: ScenarioInfoJson) => void
}

/** Renames one of the viewer's scenarios. A new name doesn't make a new version. */
export function ScenarioRenameDialog({
  scenarioId,
  currentName,
  onRenamed,
  onCancel,
  close,
}: ScenarioRenameDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const inputRef = useAutoFocusRef<HTMLInputElement>()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()

  const { submit, bindInput, form } = useForm<NameModel>(
    { name: currentName },
    { name: nameValidator },
  )

  useFormCallbacks(form, {
    onSubmit: ({ name }) => {
      setSending(true)
      setError(undefined)
      dispatch(
        updateScenario(
          scenarioId,
          { name: name.trim() },
          {
            onSuccess: ({ scenario }) => {
              close()
              onRenamed(scenario)
            },
            onError: err => {
              setSending(false)
              setError(scenarioErrorText(err, t))
            },
          },
        ),
      )
    },
  })

  return (
    <StyledDialog
      title={t('scenarios.rename.title', 'Rename scenario')}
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
          disabled={sending}
          onClick={submit}
        />,
      ]}
      onCancel={onCancel}>
      <Layout>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <form noValidate={true} onSubmit={submit}>
          <TextField
            {...bindInput('name')}
            label={t('scenarios.rename.nameLabel', 'Scenario name')}
            floatingLabel={true}
            ref={inputRef}
            disabled={sending}
            inputProps={{ tabIndex: 0, maxLength: MAX_SANDBOX_SCENARIO_NAME_LENGTH }}
          />
        </form>
      </Layout>
    </StyledDialog>
  )
}

export interface ScenarioDescriptionDialogProps extends CommonDialogProps {
  scenarioId: SbScenarioId
  description: string
  onSaved: (scenario: ScenarioInfoJson) => void
}

/** Changes the description of one of the viewer's scenarios, without making a new version. */
export function ScenarioDescriptionDialog({
  scenarioId,
  description: initialDescription,
  onSaved,
  onCancel,
  close,
}: ScenarioDescriptionDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [description, setDescription] = useState(initialDescription)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const isTooLong = tooLong(description, MAX_SCENARIO_DESCRIPTION_LENGTH)

  const onSave = () => {
    setSending(true)
    setError(undefined)
    dispatch(
      updateScenario(
        scenarioId,
        { description: description.trim() },
        {
          onSuccess: ({ scenario }) => {
            close()
            onSaved(scenario)
          },
          onError: err => {
            setSending(false)
            setError(scenarioErrorText(err, t))
          },
        },
      ),
    )
  }

  return (
    <StyledDialog
      title={t('scenarios.description.title', 'Edit description')}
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
          disabled={sending || isTooLong}
          onClick={onSave}
        />,
      ]}
      onCancel={onCancel}>
      <Layout>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <Intro>
          {t(
            'scenarios.description.intro',
            'Say what the scenario practises and how to approach it. Players see this on its page.',
          )}
        </Intro>
        <TextField
          label={t('scenarios.description.label', 'Description')}
          multiline={true}
          rows={4}
          maxRows={12}
          value={description}
          disabled={sending}
          errorText={
            isTooLong
              ? t('scenarios.description.tooLong', {
                  defaultValue: 'Keep it under {{max}} characters.',
                  max: MAX_SCENARIO_DESCRIPTION_LENGTH,
                })
              : undefined
          }
          onChange={e => setDescription(e.target.value)}
        />
      </Layout>
    </StyledDialog>
  )
}

export interface ScenarioDeleteDialogProps extends CommonDialogProps {
  scenarioId: SbScenarioId
  name: string
  onDeleted: () => void
}

/** Deletes one of the viewer's scenarios from their account and from this computer. */
export function ScenarioDeleteDialog({
  scenarioId,
  name,
  onDeleted,
  onCancel,
  close,
}: ScenarioDeleteDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()

  const onDelete = () => {
    setSending(true)
    setError(undefined)
    dispatch(
      deleteScenario(scenarioId, {
        onSuccess: () => {
          close()
          onDeleted()
        },
        onError: err => {
          setSending(false)
          setError(scenarioErrorText(err, t))
        },
      }),
    )
  }

  return (
    <StyledDialog
      title={t('scenarios.delete.title', 'Delete scenario?')}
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
            'scenarios.delete.body',
            'Delete “{{name}}”? It goes from your account and this computer, and links to it ' +
              "stop working. This can't be undone.",
            { name },
          )}
        </Body>
      </Layout>
    </StyledDialog>
  )
}

export interface ScenarioPublishDialogProps extends CommonDialogProps {
  scenarioId: SbScenarioId
  name: string
  onPublished: (scenario: ScenarioInfoJson) => void
}

/** Makes one of the viewer's scenarios public, once they confirm who will see it. */
export function ScenarioPublishDialog({
  scenarioId,
  name,
  onPublished,
  onCancel,
  close,
}: ScenarioPublishDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()

  const onPublish = () => {
    setSending(true)
    setError(undefined)
    dispatch(
      setScenarioVisibility(scenarioId, ScenarioVisibility.Public, {
        onSuccess: ({ scenario }) => {
          close()
          onPublished(scenario)
        },
        onError: err => {
          setSending(false)
          setError(scenarioErrorText(err, t))
        },
      }),
    )
  }

  return (
    <StyledDialog
      title={t('scenarios.publish.title', 'Make “{{name}}” public?', { name })}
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
            'scenarios.publish.body',
            "It's listed on the Scenarios tab and on its map's page, where everyone can find, " +
              'play and copy it.',
          )}
        </Body>
        <Intro>
          {t(
            'scenarios.publish.versions',
            'Players play the version you last passed. When you change what it asks, they keep ' +
              'that version until you pass the new one.',
          )}
        </Intro>
      </Layout>
    </StyledDialog>
  )
}

export function reportKindLabel(kind: ScenarioReportKind, t: TFunction): string {
  switch (kind) {
    case ScenarioReportKind.Inappropriate:
      return t('scenarios.report.inappropriate', 'Inappropriate name, description or content')
    case ScenarioReportKind.Spam:
      return t('scenarios.report.spam', 'Spam')
    case ScenarioReportKind.Broken:
      return t('scenarios.report.broken', "It doesn't work")
    case ScenarioReportKind.Other:
      return t('scenarios.report.other', 'Something else')
    default:
      return kind satisfies never
  }
}

export interface ScenarioReportDialogProps extends CommonDialogProps {
  scenarioId: SbScenarioId
}

/** Tells staff something is wrong with someone else's scenario. Nothing changes until they look. */
export function ScenarioReportDialog({ scenarioId, onCancel, close }: ScenarioReportDialogProps) {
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
      reportScenario(
        scenarioId,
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
            setError(scenarioErrorText(err, t))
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

// Only staff delist scenarios, so this dialog isn't translated.

export interface ScenarioDelistDialogProps extends CommonDialogProps {
  scenarioId: SbScenarioId
  name: string
  /** A scenario report to resolve once the scenario is delisted. */
  reportId?: ScenarioReportId
  onDelisted: (scenario: ScenarioInfoJson) => void
}

/**
 * Takes a scenario out of the listings as staff, with an optional note for its author, who keeps
 * it (unlisted, its links still work). Only staff can list it again. When opened for a report,
 * delisting also resolves the report.
 */
export function ScenarioDelistDialog({
  scenarioId,
  name,
  reportId,
  onDelisted,
  onCancel,
  close,
}: ScenarioDelistDialogProps) {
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
      setScenarioDelisted(
        scenarioId,
        { delisted: true, note: note.trim() || undefined },
        {
          onSuccess: ({ scenario }) => {
            const done = (message: string) => {
              close()
              snackbarController.showSnackbar(message)
              onDelisted(scenario)
            }
            if (!reportId) {
              done('Delisted')
              return
            }
            dispatch(
              setScenarioReportStatus(reportId, ScenarioReportStatus.Resolved, {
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
          Takes this scenario out of the listings. Its author keeps it and its links still work.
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
