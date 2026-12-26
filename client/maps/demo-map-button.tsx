import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { SbMapId } from '../../common/maps'
import { MaterialIcon } from '../icons/material/material-icon'
import { OutlinedButton } from '../material/button'
import { Divider } from '../material/menu/divider'
import { MenuItem } from '../material/menu/item'
import { SplitButton } from '../material/split-button'
import { DemoOptions } from '../sandbox/demo-options'
import { StartingEndIcon, StartingLabel } from '../sandbox/starting-label'
import { useMapDemoAction, useOpenSandboxSetup } from './map-host-action'

/**
 * What the button that tries a map out shows and does. From when it's clicked until the game is
 * playing, it shows that it's working on it and can't be clicked.
 */
function useDemoButtonProps(mapId: SbMapId) {
  const { t } = useTranslation()
  const { start, starting } = useMapDemoAction()

  const props = {
    label: <StartingLabel starting={starting}>{t('maps.page.demoMap', 'Demo map')}</StartingLabel>,
    iconEnd: <StartingEndIcon starting={starting} />,
    disabled: starting,
    testName: 'demo-map-button',
    onClick: () => start(mapId),
  }
  return { props, starting }
}

const RelatedActions = styled.div`
  display: flex;
  flex-direction: column;
  padding-bottom: 8px;
`

/**
 * Starts a game alone on a map to try it out, set up like the last one. The arrow next to it opens
 * how it's set up.
 */
export function DemoMapButton({
  mapId,
  isUms,
  setupUrl,
}: {
  mapId: SbMapId
  isUms: boolean
  /** The URL of the page with every option of the game. */
  setupUrl: string
}) {
  const { t } = useTranslation()
  const openSetup = useOpenSandboxSetup()
  const { props, starting } = useDemoButtonProps(mapId)

  if (!IS_ELECTRON) {
    // The options are for a game that only the app can start.
    return <OutlinedButton {...props} />
  }

  return (
    <SplitButton
      {...props}
      popoverLabel={t('maps.page.demoOptions', 'Demo options')}
      popoverDisabled={starting}
      popoverTestName='demo-map-options-button'>
      {close => (
        <>
          <DemoOptions mapId={mapId} isUms={isUms} />
          <Divider />
          <RelatedActions>
            <MenuItem
              icon={<MaterialIcon icon='tune' />}
              text={t('maps.page.demoSetup', 'All options')}
              testName='demo-map-setup'
              onClick={() => {
                close()
                openSetup(setupUrl)
              }}
            />
          </RelatedActions>
        </>
      )}
    </SplitButton>
  )
}

const TileOverlay = styled.div<{ $raised: boolean }>`
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  aspect-ratio: 1;
  padding: ${props => (props.$raised ? '8px 8px 32px' : '8px')};

  display: flex;
  align-items: flex-end;

  pointer-events: none;
`

const TileButton = styled(OutlinedButton)<{ $shown: boolean }>`
  padding-inline: 16px 12px;
  background-color: var(--theme-container-low);
  opacity: ${props => (props.$shown ? 1 : 0)};
  pointer-events: ${props => (props.$shown ? 'auto' : 'none')};

  *:hover > ${TileOverlay} > &, &:focus-visible {
    opacity: 1;
    pointer-events: auto;
  }

  &:disabled {
    background-color: var(--theme-container-low);
    /* Keeps the second click of a double click off the link to the map, which lies under it. */
    pointer-events: auto;
  }
`

/**
 * Tries out the map of the tile it's in, set up like the last one. It lies over the bottom of the
 * tile's image and only shows while the tile is hovered, it is focused, or its game is starting.
 */
export function MapTileDemoButton({
  mapId,
  aboveChips,
}: {
  mapId: SbMapId
  /** Whether the bottom of the image has a line of chips, which the button then stays above. */
  aboveChips: boolean
}) {
  const { props, starting } = useDemoButtonProps(mapId)
  return (
    <TileOverlay $raised={aboveChips}>
      <TileButton {...props} $shown={starting} />
    </TileOverlay>
  )
}
