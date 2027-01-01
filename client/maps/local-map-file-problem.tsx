import prettyBytes from 'pretty-bytes'
import { useTranslation } from 'react-i18next'
import { LocalMapFileRead } from '../../common/map-library'
import { MAX_MAP_FILE_SIZE_BYTES } from '../../common/maps'
import { NotFoundText } from './map-page-layout'

/** Says why a map file on this PC couldn't be read, in place of what a page shows of it. */
export function LocalMapFileProblem({
  status,
}: {
  status: Exclude<LocalMapFileRead['status'], 'read'>
}) {
  const { t } = useTranslation()

  let text: string
  switch (status) {
    case 'missing':
      text = t('maps.local.fileMissing', 'This map file was moved or deleted.')
      break
    case 'unreadable':
      text = t('maps.local.fileUnreadable', "Couldn't read this file as a StarCraft map.")
      break
    case 'tooLarge':
      text = t('maps.local.mapFileSizeErrorMessage', {
        defaultValue: 'This map file is too large. The limit is {{fileSize}}.',
        fileSize: prettyBytes(MAX_MAP_FILE_SIZE_BYTES),
      })
      break
    default:
      text = status satisfies never
  }
  return <NotFoundText>{text}</NotFoundText>
}
