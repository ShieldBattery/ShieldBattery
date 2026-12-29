import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { folderName, folderPathKey } from '../../../common/folder-paths'
import { TypedIpcRenderer } from '../../../common/ipc'
import { MaterialIcon } from '../../icons/material/material-icon'
import logger from '../../logging/logger'
import { IconButton, OutlinedButton } from '../../material/button'
import { EllipsizedText } from '../../material/ellipsized-text'
import { Tooltip } from '../../material/tooltip'
import { bodySmall, titleSmall } from '../../styles/typography'

const ipcRenderer = new TypedIpcRenderer()

const Rows = styled.div`
  display: flex;
  flex-direction: column;
  gap: 4px;
`

const Row = styled.div`
  min-height: 64px;
  padding: 8px 8px 8px 12px;

  display: flex;
  align-items: center;
  gap: 12px;

  border-radius: 8px;

  &:hover {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
  }
`

const IconTile = styled.div`
  flex-shrink: 0;
  width: 40px;
  height: 40px;

  display: flex;
  align-items: center;
  justify-content: center;

  border-radius: 8px;
  background-color: var(--theme-container-high);
  color: var(--theme-on-surface-variant);
`

const Text = styled.div`
  flex: 1 1 0;
  min-width: 0;

  display: flex;
  flex-direction: column;
`

const Name = styled(EllipsizedText)`
  ${titleSmall};
`

const Path = styled(EllipsizedText)`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

const AddButton = styled(OutlinedButton)`
  align-self: flex-start;
  margin-top: 12px;
`

function FolderListRow({
  name,
  path,
  action,
}: {
  name: string
  path: string
  action?: React.ReactNode
}) {
  return (
    <Row>
      <IconTile>
        <MaterialIcon icon='folder' />
      </IconTile>
      <Text>
        <Name text={name} />
        <Path text={path} />
      </Text>
      {action}
    </Row>
  )
}

/**
 * An editable list of folders on this PC, each by its own name and its full path. Adding a folder
 * that's already in the list, however its path is spelled, changes nothing.
 */
export function FolderList({
  folders,
  fixedFolders = [],
  browseTitle,
  browsePath,
  onChange,
}: {
  folders: ReadonlyArray<string>
  /** Folders shown above the others that can't be removed. */
  fixedFolders?: ReadonlyArray<{ name: string; path: string }>
  /** The title of the dialog a folder to add is picked in. */
  browseTitle: string
  /** The folder that dialog starts in. */
  browsePath: string | undefined
  onChange: (folders: ReadonlyArray<string>) => void
}) {
  const { t } = useTranslation()

  const onAddClick = () => {
    Promise.resolve()
      .then(async () => {
        const selection = await ipcRenderer.invoke('settingsBrowseForFolder', {
          title: browseTitle,
          defaultPath: browsePath,
        })!
        if (selection.canceled || selection.filePaths.length === 0) {
          return
        }
        const added = selection.filePaths[0]
        const listed = [...fixedFolders.map(f => f.path), ...folders]
        if (!listed.some(folder => folderPathKey(folder) === folderPathKey(added))) {
          onChange([...folders, added])
        }
      })
      .catch(err => {
        logger.error(`Failed to browse for a folder: ${err?.stack ?? err}`)
      })
  }

  const removeLabel = t('settings.app.folders.remove', 'Remove folder')

  return (
    <>
      <Rows>
        {fixedFolders.map(({ name, path }) => (
          <FolderListRow key={path} name={name} path={path} />
        ))}
        {folders.map(folder => (
          <FolderListRow
            key={folder}
            name={folderName(folder)}
            path={folder}
            action={
              <Tooltip text={removeLabel}>
                <IconButton
                  icon={<MaterialIcon icon='delete' />}
                  ariaLabel={removeLabel}
                  onClick={() => onChange(folders.filter(f => f !== folder))}
                />
              </Tooltip>
            }
          />
        ))}
      </Rows>
      <AddButton
        label={t('settings.app.folders.add', 'Add folder')}
        iconStart='add'
        onClick={onAddClick}
      />
    </>
  )
}
