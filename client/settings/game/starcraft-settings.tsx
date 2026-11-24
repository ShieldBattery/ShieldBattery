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
import { CheckBox } from '../../material/check-box'
import { Tooltip } from '../../material/tooltip'
import { useStableCallback } from '../../react/state-hooks'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import { starcraftHealthy } from '../../starcraft/health-state'
import { styledWithAttrs } from '../../styles/styled-with-attrs'
import { selectableTextContainer } from '../../styles/text-selection'
import { BodyLarge, bodyLarge, bodyMedium, LabelMedium, titleMedium } from '../../styles/typography'
import { mergeLocalSettings } from '../action-creators'
import { FormContainer, SectionContainer, SectionOverline } from '../settings-content'

const ipcRenderer = new TypedIpcRenderer()

function normalizePath(path: string) {
  return path?.replace(/\\(x86|x86_64)\\?$/, '')
}

const Layout = styled.div`
  display: flex;
  align-items: flex-start;
  flex-direction: column;
  gap: 16px;
`

const CurrentPath = styled.div`
  display: flex;

  line-height: 24px;
  align-items: center;
  gap: 8px;
`

const CurrentPathValueContainer = styled.div`
  ${selectableTextContainer};
`

const CurrentPathValue = styled.div`
  ${titleMedium};
  padding: 8px 12px;
  background-color: var(--theme-container-highest);
  border-radius: 4px;
`

const ValidIcon = styledWithAttrs(MaterialIcon, { icon: 'check' })`
  color: var(--theme-success);
`

const InvalidIcon = styledWithAttrs(MaterialIcon, { icon: 'error' })`
  color: var(--theme-error);
`

const Instructions = styled.div`
  ${bodyMedium};
`

const DetectionFailure = styled.div`
  ${bodyLarge};
  color: var(--theme-error);
`

const AdvancedOverline = styled(LabelMedium)`
  margin-top: 48px;
`

const CheckBoxWithInfo = styled.div`
  margin-top: 32px;
  display: flex;
  align-items: center;
  gap: 4px;
`

const InfoIcon = styled.span`
  display: flex;
  color: var(--theme-on-surface-variant);
`

const BattleNetPathSection = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  padding-left: 40px;
`

const ButtonRow = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
`

interface StarcraftSettingsModel {
  starcraftPath: string
  launch32Bit?: boolean
  keepReplaysAlongsideGames?: boolean
  launchThroughBattleNet?: boolean
  disableHd?: boolean
}

/**
 * Shows which Battle.net app games launch through, and lets the user pick it themselves when it
 * isn't where Battle.net normally installs itself.
 */
function BattleNetPathSettings() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const chosenPath = useAppSelector(s => s.settings.local.battleNetPath)
  // `null` while the lookup hasn't finished, `undefined` when it found nothing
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

  const onBrowseClick = () => {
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

  const shownPath = chosenPath ?? foundPath
  return (
    <BattleNetPathSection>
      {shownPath ? (
        <CurrentPath>
          <BodyLarge>
            {t('settings.game.starcraft.battleNetPathLabel', 'Battle.net app:')}
          </BodyLarge>
          <CurrentPathValueContainer>
            <CurrentPathValue>{shownPath}</CurrentPathValue>
          </CurrentPathValueContainer>
        </CurrentPath>
      ) : null}
      {foundPath === undefined && !chosenPath ? (
        <DetectionFailure>
          {t(
            'settings.game.starcraft.battleNetNotFound',
            "The Battle.net app wasn't found. Choose Battle.net.exe to launch games through it.",
          )}
        </DetectionFailure>
      ) : null}
      <ButtonRow>
        <FilledButton
          label={t('settings.game.starcraft.chooseBattleNet', 'Choose Battle.net.exe')}
          onClick={onBrowseClick}
        />
        {chosenPath ? (
          <TextButton
            label={t('settings.game.starcraft.findBattleNet', 'Find automatically')}
            onClick={() => setChosenPath(undefined)}
          />
        ) : null}
      </ButtonRow>
    </BattleNetPathSection>
  )
}

export function StarcraftSettings() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const localSettings = useAppSelector(s => s.settings.local)
  const [isValidInstall] = useAtom(starcraftHealthy)
  const browseButtonRef = useRef<HTMLButtonElement>(null)
  const [detectionFailed, setDetectionFailed] = useState(false)

  const { bindCheckable, getInputValue, setInputValue, submit, form } =
    useForm<StarcraftSettingsModel>(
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

  const onDetectPathClick = useStableCallback(() => {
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
  })

  const onBrowseClick = useStableCallback(() => {
    setDetectionFailed(false)
    Promise.resolve()
      .then(async () => {
        const currentPath = getInputValue('starcraftPath') || ''

        const selection = await ipcRenderer.invoke('settingsBrowseForStarcraft', currentPath)!
        const selectedPath = selection.filePaths[0]
        browseButtonRef.current?.blur()

        if (selection.canceled || currentPath.toLowerCase() === selectedPath.toLowerCase()) return

        setInputValue('starcraftPath', normalizePath(selectedPath))
      })
      .catch(err => {
        logger.error(`Failed to browse for StarCraft folder: ${err?.stack ?? err}`)
      })
  })

  return (
    <form noValidate={true} onSubmit={submit}>
      <FormContainer>
        <Layout>
          <CurrentPath>
            <BodyLarge>
              {t('settings.game.starcraft.currentPathLabel', 'Current game path:')}
            </BodyLarge>
            {localSettings.starcraftPath ? (
              <>
                <CurrentPathValueContainer>
                  <CurrentPathValue>{localSettings.starcraftPath}</CurrentPathValue>
                </CurrentPathValueContainer>
                {isValidInstall ? (
                  <Tooltip
                    text={t(
                      'settings.game.starcraft.pathValid',
                      'This game path appears to be a valid installation.',
                    )}>
                    <ValidIcon />
                  </Tooltip>
                ) : (
                  <Tooltip
                    text={t(
                      'settings.game.starcraft.pathInvalid',
                      'This path does not point to a valid StarCraft: Remastered installation. ' +
                        'Please ensure your installation is up to date or try a different path.',
                    )}>
                    <InvalidIcon />
                  </Tooltip>
                )}
              </>
            ) : (
              <></>
            )}
          </CurrentPath>

          <Instructions>
            {t(
              'settings.game.starcraft.instructions.description',
              'ShieldBattery requires a valid, up-to-date installation of StarCraft: Remastered. ' +
                'Click the button below to automatically detect the installation folder.',
            )}
          </Instructions>

          {detectionFailed ? (
            <DetectionFailure>
              {t(
                'settings.game.starcraft.detectionFailed',
                'Detecting your installation path failed. Please ensure you have ' +
                  'StarCraft: Remastered installed and try again, or set the path manually.',
              )}
            </DetectionFailure>
          ) : undefined}

          <FilledButton
            onClick={onDetectPathClick}
            label={t('settings.game.starcraft.detectPath', 'Detect installation')}
          />

          <CheckBoxWithInfo>
            <CheckBox
              {...bindCheckable('keepReplaysAlongsideGames')}
              label={t(
                'settings.game.starcraft.keepReplaysAlongsideGames.label',
                'Allow replays to run alongside other games',
              )}
              inputProps={{ tabIndex: 0 }}
            />
            <Tooltip
              text={t(
                'settings.game.starcraft.keepReplaysAlongsideGames.description',
                'Replays stay open when a match or another replay starts, so several can run ' +
                  'at once. Each one is a separate copy of StarCraft, which takes more of your ' +
                  "computer's resources.",
              )}
              position='right'>
              <InfoIcon>
                <MaterialIcon icon='info' size={18} />
              </InfoIcon>
            </Tooltip>
          </CheckBoxWithInfo>

          <CheckBoxWithInfo>
            <CheckBox
              {...bindCheckable('launchThroughBattleNet')}
              label={t(
                'settings.game.starcraft.launchThroughBattleNet.label',
                'Launch games through Battle.net (for PC bang HD)',
              )}
              inputProps={{ tabIndex: 0 }}
            />
            <Tooltip
              text={t(
                'settings.game.starcraft.launchThroughBattleNet.description',
                'Each game starts by having the Battle.net app launch StarCraft, so the game ' +
                  'signs in to Battle.net and gets licenses like the HD graphics a PC bang ' +
                  'provides. Battle.net has to be installed and signed in, and other copies of ' +
                  'StarCraft have to be closed. Launches take a few seconds longer.',
              )}
              position='right'>
              <InfoIcon>
                <MaterialIcon icon='info' size={18} />
              </InfoIcon>
            </Tooltip>
          </CheckBoxWithInfo>
          {localSettings.launchThroughBattleNet ? <BattleNetPathSettings /> : null}

          <AdvancedOverline>Advanced</AdvancedOverline>

          <Instructions>
            {t(
              'settings.game.starcraft.instructions.advanced',
              'If detection fails, you can set the path manually. Click the button below and ' +
                'select the directory that contains your StarCraft: Remastered installation.',
            )}
          </Instructions>

          <FilledButton
            ref={browseButtonRef}
            label={t('settings.game.starcraft.browseManually', 'Browse manually')}
            onClick={onBrowseClick}
          />

          <CheckBox
            {...bindCheckable('launch32Bit')}
            label={t(
              'settings.game.starcraft.launch32Bit',
              'Launch the 32-bit game client (not recommended)',
            )}
            inputProps={{ tabIndex: 0 }}
          />

          {DEV_INDICATOR ? (
            <SectionContainer>
              <SectionOverline>
                {t('settings.game.starcraft.devOnlySettings', 'Dev-only settings')}
              </SectionOverline>
              <CheckBox
                {...bindCheckable('disableHd')}
                label={t(
                  'settings.game.starcraft.disableHd',
                  "Don't load HD graphics (Crashes if switching to HD in game)",
                )}
                inputProps={{ tabIndex: 0 }}
              />
            </SectionContainer>
          ) : null}
        </Layout>
      </FormContainer>
    </form>
  )
}
