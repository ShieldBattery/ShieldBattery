import { useTranslation } from 'react-i18next'
import { TypedIpcRenderer } from '../../common/ipc'
import { makeServerUrl } from '../network/server-url'
import { useSnackbarController } from '../snackbars/snackbar-overlay'

const ipcRenderer = new TypedIpcRenderer()

/**
 * Returns a function that copies the link to one of the map browser's pages, given the page's URL
 * path, and says how that went.
 */
export function useCopyMapLink(): (urlPath: string) => void {
  const { t } = useTranslation()
  const snackbarController = useSnackbarController()

  return urlPath => {
    const url = new URL(makeServerUrl(urlPath), location.origin).toString()
    // A link copied once an upload finishes may come when the user has switched to another window
    Promise.resolve(
      IS_ELECTRON
        ? ipcRenderer.invoke('clipboardWriteText', url)
        : navigator.clipboard.writeText(url),
    )
      .then(() => snackbarController.showSnackbar(t('maps.page.linkCopied', 'Link copied')))
      .catch(() =>
        snackbarController.showSnackbar(t('maps.page.linkCopyError', "Couldn't copy link")),
      )
  }
}
