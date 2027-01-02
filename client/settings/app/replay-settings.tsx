import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TypedIpcRenderer } from '../../../common/ipc'
import logger from '../../logging/logger'
import { CheckBox } from '../../material/check-box'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import { mergeLocalSettings } from '../action-creators'
import {
  FormContainer,
  SectionContainer,
  SettingsSectionDescription,
  SettingsSectionHeader,
} from '../settings-content'
import { FolderList } from './folder-list'
import { ReplayNameTemplateEditor } from './replay-name-template-editor'

const ipcRenderer = new TypedIpcRenderer()

export function AppReplaySettings() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const localSettings = useAppSelector(s => s.settings.local)

  // The renderer can't compute the OS documents directory, so the main process resolves the default
  // replay folder for display (and as the picker's starting location when nothing is configured).
  const [defaultFolder, setDefaultFolder] = useState<string | undefined>(undefined)
  useEffect(() => {
    let active = true
    ipcRenderer
      .invoke('settingsGetDefaultReplayFolder')!
      .then(folder => {
        if (active) {
          setDefaultFolder(folder)
        }
      })
      .catch(err => {
        logger.error(`Failed to get the default replay folder: ${err?.stack ?? err}`)
      })
    return () => {
      active = false
    }
  }, [])

  // A user who has never configured folders has `replayLibraryFolders === undefined`; the
  // fallback shows the resolved default folder as the sole, removable entry. Removing it saves
  // `[]` (nothing indexed); adding a folder appends to whichever list is currently showing.
  const configuredFolders =
    localSettings.replayLibraryFolders ?? (defaultFolder !== undefined ? [defaultFolder] : [])

  const saveFolders = (folders: ReadonlyArray<string>) => {
    dispatch(
      mergeLocalSettings(
        { replayLibraryFolders: folders },
        { onSuccess: () => {}, onError: () => {} },
      ),
    )
  }

  const onQuickOpenChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    dispatch(
      mergeLocalSettings(
        { quickOpenReplays: event.target.checked },
        { onSuccess: () => {}, onError: () => {} },
      ),
    )
  }

  return (
    <FormContainer>
      <SectionContainer>
        <SettingsSectionHeader>
          {t('settings.app.replays.foldersTitle', 'Replay folders')}
        </SettingsSectionHeader>
        <SettingsSectionDescription>
          {t(
            'settings.app.replays.foldersDescription',
            'Folders indexed by your replay library. The default StarCraft replay folder is ' +
              'added automatically. Removing a folder removes its replays from the library, ' +
              'including their bookmarks and playlist entries.',
          )}
        </SettingsSectionDescription>

        <FolderList
          folders={configuredFolders}
          browseTitle={t('settings.app.replays.addFolderTitle', 'Select a replay folder')}
          browsePath={configuredFolders[0] ?? defaultFolder}
          onChange={saveFolders}
        />
      </SectionContainer>
      <SectionContainer>
        <ReplayNameTemplateEditor />
      </SectionContainer>
      <SectionContainer>
        <SettingsSectionHeader>
          {t('settings.app.replays.openingTitle', 'Opening replays')}
        </SettingsSectionHeader>
        <CheckBox
          checked={localSettings.quickOpenReplays}
          onChange={onQuickOpenChange}
          label={t(
            'settings.app.replays.quickOpen',
            'Launch replays opened with ShieldBattery immediately without previewing',
          )}
          inputProps={{ tabIndex: 0 }}
        />
      </SectionContainer>
    </FormContainer>
  )
}
