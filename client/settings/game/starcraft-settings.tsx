import { useAtom } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { DEV_INDICATOR } from '../../../common/flags'
import { TypedIpcRenderer } from '../../../common/ipc'
import { useForm, useFormCallbacks } from '../../forms/form-hook'
import { MaterialIcon } from '../../icons/material/material-icon'
import logger from '../../logging/logger'
import { FilledButton, TextButton } from '../../material/button'
import { OnOffSegmentedButtons } from '../../material/segmented-button'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import { starcraftPathValid, starcraftVersionValid } from '../../starcraft/health-state'
import { selectableTextContainer } from '../../styles/text-selection'
import { bodyMedium, labelMedium, titleMedium } from '../../styles/typography'
import { mergeLocalSettings } from '../action-creators'
import {
  SettingsRow,
  SettingsRowGroup,
  SettingsRowNote,
  SettingsSection,
  SettingsSections,
} from '../settings-rows'

const ipcRenderer = new TypedIpcRenderer()

function normalizePath(path: string) {
  return path?.replace(/\\(x86|x86_64)\\?$/, '')
}

const InstallationRoot = styled.div<{ $healthy: boolean }>`
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 12px 16px;

  /*
    A working installation is a plain line of status. One that needs fixing becomes a card with an
    error edge, the thing on the page to deal with first.
  */
  ${props =>
    props.$healthy
      ? 'padding: 4px 0;'
      : `
        padding: 16px;
        border-radius: 6px;
        background-color: var(--theme-container-low);
        box-shadow: inset 0 0 0 1px rgb(from var(--theme-error) r g b / 0.5);
      `}
`

const StatusChip = styled.span<{ $healthy: boolean }>`
  --_status-color: ${props => (props.$healthy ? 'var(--theme-success)' : 'var(--theme-error)')};
  flex-shrink: 0;
  width: 44px;
  height: 44px;

  display: flex;
  align-items: center;
  justify-content: center;

  border-radius: 50%;
  background-color: rgb(from var(--_status-color) r g b / 0.16);
  color: var(--_status-color);
`

const InstallationText = styled.div`
  flex: 1 1 260px;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 2px;
`

const InstallationTitle = styled.div`
  ${titleMedium};
  color: var(--theme-on-surface);
`

const PathText = styled.div`
  ${selectableTextContainer};
  color: var(--theme-on-surface-variant);
  overflow-wrap: anywhere;
`

const InstallationPath = styled(PathText)`
  ${bodyMedium};
`

const InstallationHelp = styled.div`
  ${bodyMedium};
  margin-top: 8px;
  color: var(--theme-on-surface);
`

const InstallationActions = styled.div<{ $beside: boolean; $textOnly: boolean }>`
  /* Beside the text, the buttons sit level with the two lines of text and the chip. */
  ${props => (props.$beside ? 'align-self: center;' : 'margin-top: 12px;')}
  /* Text buttons under the text line their labels up with it, rather than their padding. */
  ${props => (!props.$beside && props.$textOnly ? 'margin-left: -12px;' : '')}

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
`

export interface StarcraftInstallationProps {
  /** The folder StarCraft is expected to be installed in, if one has been set. */
  path?: string
  /** Whether `path` holds a StarCraft installation. */
  pathValid: boolean
  /** Whether that installation is a version ShieldBattery can launch. */
  versionValid: boolean
  /** Whether the last attempt to detect the installation found nothing. */
  detectionFailed: boolean
  onDetect: () => void
  /**
   * Lets the user choose the folder themselves, resolving once they're done choosing. A rejection
   * is logged.
   */
  onChooseFolder: () => Promise<void>
}

/**
 * Says whether a usable StarCraft installation was found and where, with the ways to point
 * ShieldBattery at a different one. A working installation needs nothing from the user, so its
 * actions stay quiet; a missing or outdated one puts detecting it up front.
 */
export function StarcraftInstallation({
  path,
  pathValid,
  versionValid,
  detectionFailed,
  onDetect,
  onChooseFolder,
}: StarcraftInstallationProps) {
  const { t } = useTranslation()
  const chooseFolderRef = useRef<HTMLButtonElement>(null)
  const healthy = pathValid && versionValid

  const chooseFolderButton = (
    <TextButton
      ref={chooseFolderRef}
      label={t('settings.game.starcraft.installation.chooseFolder', 'Choose folder')}
      onClick={() => {
        onChooseFolder()
          // The button would otherwise keep its focused look after the folder picker closes.
          .finally(() => chooseFolderRef.current?.blur())
          .catch(err => {
            logger.error(`Failed to choose a StarCraft folder: ${err?.stack ?? err}`)
          })
      }}
      testName='starcraft-choose-folder'
    />
  )

  const detectAgainButton = (
    <TextButton
      label={t('settings.game.starcraft.installation.detectAgain', 'Detect again')}
      onClick={onDetect}
      testName='starcraft-detect'
    />
  )

  let title: string
  let help: string | undefined
  if (healthy) {
    title = t('settings.game.starcraft.installation.ready', 'Installed and up to date')
  } else if (pathValid) {
    title = t('settings.game.starcraft.installation.outdated', 'This installation is out of date')
    help = t(
      'settings.game.starcraft.installation.outdatedHelp',
      'Update StarCraft: Remastered in the Battle.net app, then restart ShieldBattery.',
    )
  } else {
    title = t('settings.game.starcraft.installation.notFound', 'StarCraft: Remastered not found')
    help = detectionFailed
      ? t(
          'settings.game.starcraft.installation.detectionFailed',
          'No installation was detected. Make sure StarCraft: Remastered is installed, or choose ' +
            'its folder yourself.',
        )
      : t(
          'settings.game.starcraft.installation.notFoundHelp',
          'ShieldBattery needs an up-to-date installation of StarCraft: Remastered. Detect it ' +
            "automatically, or choose the folder it's installed in.",
        )
  }

  return (
    <InstallationRoot $healthy={healthy} data-testid='starcraft-installation'>
      <StatusChip $healthy={healthy}>
        <MaterialIcon icon={healthy ? 'check' : 'priority_high'} />
      </StatusChip>
      <InstallationText>
        <InstallationTitle>{title}</InstallationTitle>
        {path ? (
          <InstallationPath>
            <span>{path}</span>
          </InstallationPath>
        ) : null}
        {help ? <InstallationHelp>{help}</InstallationHelp> : null}
        {healthy ? null : (
          <InstallationActions $beside={false} $textOnly={pathValid}>
            {pathValid ? (
              // Detecting again won't fix an outdated installation, so it isn't offered as the fix.
              detectAgainButton
            ) : (
              <FilledButton
                label={t('settings.game.starcraft.detectPath', 'Detect installation')}
                onClick={onDetect}
                testName='starcraft-detect'
              />
            )}
            {chooseFolderButton}
          </InstallationActions>
        )}
      </InstallationText>
      {healthy ? (
        <InstallationActions $beside={true} $textOnly={true}>
          {detectAgainButton}
          {chooseFolderButton}
        </InstallationActions>
      ) : null}
    </InstallationRoot>
  )
}

const BattleNetNotFound = styled.div`
  ${bodyMedium};
  padding-top: 2px;

  display: flex;
  align-items: flex-start;
  gap: 6px;

  color: var(--theme-error);
`

const BattleNetNotFoundIcon = styled(MaterialIcon).attrs({ icon: 'error', size: 18 })`
  flex-shrink: 0;
  margin-top: 1px;
`

/** A row that belongs to the setting in the row above it, indented under that row's label. */
const NestedRow = styled(SettingsRow)`
  padding-left: 40px;
`

const RowButtons = styled.div`
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
`

export interface BattleNetAppRowProps {
  /** The Battle.net.exe the user picked themselves, if they did. */
  chosenPath?: string
  /**
   * The Battle.net.exe found on this computer: `null` while still looking, `undefined` when there
   * isn't one.
   */
  foundPath: string | undefined | null
  onChoose: () => void
  /** Drops the user's own choice, going back to the Battle.net.exe found on this computer. */
  onFindAutomatically: () => void
}

/**
 * The settings row for which Battle.net app games launch through. One that was found needs nothing
 * more than a way to change it, and a missing one asks for it to be chosen.
 */
export function BattleNetAppRow({
  chosenPath,
  foundPath,
  onChoose,
  onFindAutomatically,
}: BattleNetAppRowProps) {
  const { t } = useTranslation()
  const shownPath = chosenPath || foundPath
  const notFound = !chosenPath && foundPath === undefined

  let description: React.ReactNode
  if (notFound) {
    description = (
      <BattleNetNotFound>
        <BattleNetNotFoundIcon />
        <span>
          {t(
            'settings.game.starcraft.battleNetNotFound',
            "The Battle.net app wasn't found. Choose Battle.net.exe to launch games through it.",
          )}
        </span>
      </BattleNetNotFound>
    )
  } else if (shownPath) {
    description = (
      <PathText>
        <span>{shownPath}</span>
      </PathText>
    )
  }

  return (
    <NestedRow
      label={t('settings.game.starcraft.battleNetApp', 'Battle.net app')}
      description={description}
      testName='battle-net-app-row'>
      <RowButtons>
        {chosenPath ? (
          <TextButton
            label={t('settings.game.starcraft.findBattleNet', 'Find automatically')}
            onClick={onFindAutomatically}
          />
        ) : null}
        {notFound ? (
          <FilledButton
            label={t('settings.game.starcraft.chooseBattleNet', 'Choose Battle.net.exe')}
            onClick={onChoose}
          />
        ) : (
          <TextButton
            label={t('settings.game.starcraft.changeBattleNet', 'Change')}
            onClick={onChoose}
          />
        )}
      </RowButtons>
    </NestedRow>
  )
}

/** Looks up and stores which Battle.net app games launch through, for {@link BattleNetAppRow}. */
function BattleNetAppSettings() {
  const dispatch = useAppDispatch()
  const chosenPath = useAppSelector(s => s.settings.local.battleNetPath)
  const [foundPath, setFoundPath] = useState<string | undefined | null>(null)

  useEffect(() => {
    if (chosenPath) {
      return () => {}
    }
    let canceled = false
    Promise.resolve(ipcRenderer.invoke('settingsFindBattleNetPath'))
      .then(found => {
        if (!canceled) {
          setFoundPath(found)
        }
      })
      .catch(err => {
        logger.error(`Failed to look for Battle.net: ${err?.stack ?? err}`)
        if (!canceled) {
          setFoundPath(undefined)
        }
      })
    return () => {
      canceled = true
    }
  }, [chosenPath])

  const setChosenPath = (battleNetPath: string | undefined) => {
    dispatch(mergeLocalSettings({ battleNetPath }, { onSuccess: () => {}, onError: () => {} }))
  }

  const onChoose = () => {
    Promise.resolve()
      .then(async () => {
        const selection = await ipcRenderer.invoke(
          'settingsBrowseForBattleNet',
          chosenPath ?? foundPath ?? undefined,
        )
        const selectedPath = selection?.filePaths[0]
        if (!selection || selection.canceled || !selectedPath) return
        setChosenPath(selectedPath)
      })
      .catch(err => {
        logger.error(`Failed to browse for Battle.net: ${err?.stack ?? err}`)
      })
  }

  return (
    <BattleNetAppRow
      chosenPath={chosenPath}
      foundPath={foundPath}
      onChoose={onChoose}
      onFindAutomatically={() => setChosenPath(undefined)}
    />
  )
}

/**
 * The line of a setting's description that says who should turn it on, set apart from the rest so
 * the people it's for catch it while scanning the page.
 */
const PcBangHint = styled.div`
  ${labelMedium};
  margin-top: 4px;
  color: var(--theme-on-surface);
`

interface StarcraftSettingsModel {
  starcraftPath: string
  launch32Bit?: boolean
  keepReplaysAlongsideGames?: boolean
  launchThroughBattleNet?: boolean
  disableHd?: boolean
}

type BooleanSetting = {
  [K in keyof StarcraftSettingsModel]-?: StarcraftSettingsModel[K] extends boolean | undefined
    ? K
    : never
}[keyof StarcraftSettingsModel]

export function StarcraftSettings() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const localSettings = useAppSelector(s => s.settings.local)
  const [pathValid] = useAtom(starcraftPathValid)
  const [versionValid] = useAtom(starcraftVersionValid)
  const [detectionFailed, setDetectionFailed] = useState(false)

  const { getInputValue, setInputValue, submit, form } = useForm<StarcraftSettingsModel>(
    {
      starcraftPath: localSettings.starcraftPath,
      launch32Bit: localSettings.launch32Bit,
      keepReplaysAlongsideGames: localSettings.keepReplaysAlongsideGames,
      launchThroughBattleNet: localSettings.launchThroughBattleNet,
      disableHd: localSettings.disableHd,
    },
    {},
  )

  useFormCallbacks(form, {
    onValidatedChange: model => {
      dispatch(
        mergeLocalSettings(
          {
            starcraftPath: model.starcraftPath,
            launch32Bit: model.launch32Bit || false,
            keepReplaysAlongsideGames: model.keepReplaysAlongsideGames || false,
            launchThroughBattleNet: model.launchThroughBattleNet || false,
            disableHd: model.disableHd || false,
          },
          {
            onSuccess: () => {},
            onError: () => {},
          },
        ),
      )
    },
  })

  const onDetect = () => {
    setDetectionFailed(false)
    Promise.resolve()
      .then(async () => {
        const pathFound = await ipcRenderer.invoke('settingsAutoPickStarcraftPath')
        if (!pathFound) {
          logger.warning('Failed to detect StarCraft folder')
          setDetectionFailed(true)
        }
      })
      .catch(err => {
        logger.error(`Failed to detect StarCraft folder: ${err?.stack ?? err}`)
        setDetectionFailed(true)
      })
  }

  const onChooseFolder = async () => {
    setDetectionFailed(false)
    const currentPath = getInputValue('starcraftPath') || ''

    const selection = await ipcRenderer.invoke('settingsBrowseForStarcraft', currentPath)
    const selectedPath = selection?.filePaths[0]
    if (
      !selection ||
      selection.canceled ||
      !selectedPath ||
      currentPath.toLowerCase() === selectedPath.toLowerCase()
    ) {
      return
    }

    setInputValue('starcraftPath', normalizePath(selectedPath))
  }

  const onOffRow = (
    name: BooleanSetting,
    label: string,
    description?: React.ReactNode,
    /** Shows the setting as off and unchangeable, leaving its saved value alone. */
    lockedOff = false,
  ) => (
    <SettingsRow label={label} description={description} disabled={lockedOff}>
      {labelId => (
        <OnOffSegmentedButtons
          value={!lockedOff && !!getInputValue(name)}
          onChange={value => setInputValue(name, value)}
          disabled={lockedOff}
          ariaLabelledBy={labelId}
          testName={`starcraft-${name}`}
        />
      )}
    </SettingsRow>
  )
  const launchesThroughBattleNet = !!getInputValue('launchThroughBattleNet')

  return (
    <form noValidate={true} onSubmit={submit}>
      <SettingsSections>
        <SettingsSection title={t('settings.game.starcraft.sections.installation', 'Installation')}>
          <StarcraftInstallation
            path={localSettings.starcraftPath}
            pathValid={pathValid}
            versionValid={versionValid}
            detectionFailed={detectionFailed}
            onDetect={onDetect}
            onChooseFolder={onChooseFolder}
          />
        </SettingsSection>

        <SettingsSection title={t('settings.game.starcraft.sections.replays', 'Replays')}>
          <SettingsRowGroup>
            {onOffRow(
              'keepReplaysAlongsideGames',
              t(
                'settings.game.starcraft.keepReplaysAlongsideGames.label',
                'Allow replays to run alongside other games',
              ),
              t(
                'settings.game.starcraft.keepReplaysAlongsideGames.description',
                'Replays stay open when a match or another replay starts, so several can run ' +
                  'at once. Each one is a separate copy of StarCraft, which takes more of your ' +
                  "computer's resources.",
              ),
              launchesThroughBattleNet,
            )}
            {launchesThroughBattleNet ? (
              <SettingsRowNote icon='info'>
                {t(
                  'settings.game.starcraft.keepReplaysAlongsideGames.lockedByBattleNet',
                  'Off while games launch through Battle.net, which can only run one copy of ' +
                    'StarCraft at a time.',
                )}
              </SettingsRowNote>
            ) : null}
          </SettingsRowGroup>
        </SettingsSection>

        <SettingsSection title={t('settings.game.starcraft.sections.advanced', 'Advanced')}>
          <SettingsRowGroup>
            {onOffRow(
              'launchThroughBattleNet',
              t(
                'settings.game.starcraft.launchThroughBattleNet.title',
                'Launch games through Battle.net',
              ),
              <>
                {t(
                  'settings.game.starcraft.launchThroughBattleNet.summary',
                  'Launches each game through the Battle.net app to pick up current licenses, ' +
                    "such as a PC bang's HD graphics. Needs Battle.net installed and signed in. " +
                    "Each launch closes any other copy of StarCraft that's open and takes a " +
                    'few seconds longer.',
                )}
                <PcBangHint>
                  {t(
                    'settings.game.starcraft.launchThroughBattleNet.pcBangHint',
                    "At a PC bang where HD graphics aren't working? Turn this on.",
                  )}
                </PcBangHint>
              </>,
            )}
            {launchesThroughBattleNet ? <BattleNetAppSettings /> : null}
            {onOffRow(
              'launch32Bit',
              t(
                'settings.game.starcraft.launch32Bit',
                'Launch the 32-bit game client (not recommended)',
              ),
            )}
          </SettingsRowGroup>
        </SettingsSection>

        {DEV_INDICATOR ? (
          <SettingsSection
            title={t('settings.game.starcraft.devOnlySettings', 'Dev-only settings')}>
            <SettingsRowGroup>
              {onOffRow(
                'disableHd',
                t(
                  'settings.game.starcraft.disableHd',
                  "Don't load HD graphics (Crashes if switching to HD in game)",
                ),
              )}
            </SettingsRowGroup>
          </SettingsSection>
        ) : null}
      </SettingsSections>
    </form>
  )
}
