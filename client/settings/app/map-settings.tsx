import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TypedIpcRenderer } from '../../../common/ipc'
import { LocalMapRootFolder } from '../../../common/map-library'
import logger from '../../logging/logger'
import { starcraftMapFolderLabel } from '../../maps/local-map-folders'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import { mergeLocalSettings } from '../action-creators'
import { FormContainer, SectionContainer, SettingsSectionHeader } from '../settings-content'
import { FolderList } from './folder-list'

const ipcRenderer = new TypedIpcRenderer()

export function AppMapSettings() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const starcraftPath = useAppSelector(s => s.settings.local.starcraftPath)
  const addedFolders = useAppSelector(s => s.settings.local.mapLibraryFolders) ?? []

  // Only the main process knows where the OS keeps the user's documents
  const [starcraftFolders, setStarcraftFolders] = useState<ReadonlyArray<LocalMapRootFolder>>([])
  useEffect(() => {
    let active = true
    ipcRenderer
      .invoke('settingsGetStarcraftMapFolders')!
      .then(folders => {
        if (active) {
          setStarcraftFolders(folders)
        }
      })
      .catch(err => {
        logger.error(`Failed to get StarCraft's map folders: ${err?.stack ?? err}`)
      })
    return () => {
      active = false
    }
  }, [starcraftPath])

  return (
    <FormContainer>
      <SectionContainer>
        <SettingsSectionHeader>
          {t('settings.app.maps.foldersTitle', 'Map folders')}
        </SettingsSectionHeader>
        <FolderList
          folders={addedFolders}
          fixedFolders={starcraftFolders.map(({ key, path }) => ({
            name: starcraftMapFolderLabel(key, t) ?? path,
            path,
          }))}
          browseTitle={t('settings.app.maps.addFolderTitle', 'Select a map folder')}
          browsePath={addedFolders[0]}
          onChange={folders => {
            dispatch(
              mergeLocalSettings(
                { mapLibraryFolders: folders },
                { onSuccess: () => {}, onError: () => {} },
              ),
            )
          }}
        />
      </SectionContainer>
    </FormContainer>
  )
}
