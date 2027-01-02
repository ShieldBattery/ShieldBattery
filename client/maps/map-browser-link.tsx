import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import {
  ALL_MAP_CATALOG_TABS,
  MAP_LOCAL_FILE_SEGMENT,
  MapCatalogTab,
  urlForMapCatalog,
} from '../../common/map-url'
import { TextButton } from '../material/button'
import { push } from '../navigation/routing'

function pathSegments(url: string): string[] {
  return new URL(url).pathname.split('/').filter(Boolean)
}

/** Whether `segments` are the path of one of the map browser's tabs or of a collection in it. */
function isMapBrowserPath([root, tab, child]: ReadonlyArray<string>): boolean {
  if (root !== 'maps') {
    return false
  } else if (tab === undefined) {
    return true
  } else if (tab === MapCatalogTab.Local && child === MAP_LOCAL_FILE_SEGMENT) {
    return false
  }
  return ALL_MAP_CATALOG_TABS.includes(tab as MapCatalogTab)
}

/**
 * How far back in the history the map browser is from the page of a map (negative, for
 * `history.go`), if that's where the viewer came from: only pages of maps may lie between, like the
 * other versions of a map they looked at. `undefined` if they came from somewhere else.
 */
export function mapBrowserHistoryDelta(
  entryUrls: ReadonlyArray<string | null>,
  currentIndex: number,
): number | undefined {
  for (let i = currentIndex - 1; i >= 0; i--) {
    const url = entryUrls[i]
    const segments = url ? pathSegments(url) : []
    if (isMapBrowserPath(segments)) {
      return i - currentIndex
    } else if (segments[0] !== 'maps') {
      return undefined
    }
  }
  return undefined
}

const Root = styled.div`
  padding-top: 12px;
`

/**
 * Goes from the page of a map up to the map browser: back to where the viewer was in it if they came
 * from there, otherwise to its front page.
 */
export function MapBrowserLink() {
  const { t } = useTranslation()

  const onClick = () => {
    // Browsers without the Navigation API can't tell where the viewer came from
    const nav = window.navigation
    const delta = nav?.currentEntry
      ? mapBrowserHistoryDelta(
          nav.entries().map(e => e.url),
          nav.currentEntry.index,
        )
      : undefined
    if (delta !== undefined) {
      history.go(delta)
    } else {
      push(urlForMapCatalog(MapCatalogTab.Discover))
    }
  }

  return (
    <Root>
      <TextButton
        label={t('maps.activity.title', 'Maps')}
        iconStart='arrow_back'
        onClick={onClick}
      />
    </Root>
  )
}
