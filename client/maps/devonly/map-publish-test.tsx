import { useState } from 'react'
import styled from 'styled-components'
import { makeSbMapId, MapInfoJson } from '../../../common/maps'
import { DEFAULT_PERMISSIONS } from '../../../common/users/permissions'
import { SelfUserJson } from '../../../common/users/sb-user'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { ReduxAction } from '../../action-types'
import { makeFragmentData } from '../../gql'
import { MapKind, MapPublishBlockedReason } from '../../gql/graphql'
import { IsolatedReduxProvider } from '../../lobbies/devonly/isolated-redux'
import { ScenarioPicker } from '../../lobbies/devonly/scenario-picker'
import { titleMedium } from '../../styles/typography'
import { MapFileImage_FileFragment } from '../map-image'
import {
  MapPublish_FileFragment,
  MapPublish_PreviewFragment,
  MapPublish_SuggestionFragment,
  PublishDialogContents,
} from '../map-publish-dialog'
import { DEV_TAG_LIST } from './map-tags-test'
import { BigGameHunters, FightingSpirit } from './maps-for-testing'

type ScenarioId =
  | 'blocked'
  | 'alreadyListed'
  | 'othersVersion'
  | 'existingMap'
  | 'ownExistingMap'
  | 'unlistedExistingMap'
  | 'noSuggestion'
  | 'oneSuggestion'
  | 'oneLongName'
  | 'threeSuggestions'
  | 'listLongName'
  | 'needsReview'
  | 'ownedMaps'
  | 'ownedNoSuggestion'
  | 'ownedSuggestion'
  | 'error'

const SCENARIOS: ReadonlyArray<{ id: ScenarioId; label: string }> = [
  { id: 'blocked', label: 'Blocked' },
  { id: 'alreadyListed', label: 'Already listed' },
  { id: 'othersVersion', label: "Someone else's version" },
  { id: 'existingMap', label: 'Existing map' },
  { id: 'ownExistingMap', label: 'Existing map is theirs' },
  { id: 'unlistedExistingMap', label: 'Existing map is unpublished' },
  { id: 'noSuggestion', label: 'No suggestion' },
  { id: 'oneSuggestion', label: 'One suggestion' },
  { id: 'oneLongName', label: 'One suggestion, long name' },
  { id: 'threeSuggestions', label: 'Three suggestions' },
  { id: 'listLongName', label: 'Two suggestions, long name' },
  { id: 'needsReview', label: 'Needs review' },
  { id: 'ownedMaps', label: 'Owns maps' },
  { id: 'ownedNoSuggestion', label: 'Owns maps, no suggestion' },
  { id: 'ownedSuggestion', label: 'Suggested map is theirs' },
  { id: 'error', label: 'Publish failed' },
]

/** An id well above the ones a development database hands out. */
const VIEWER = makeSbUserId(90040)

const EXISTING_MAP = { id: 'family-1', name: 'Fighting Spirit 1.3', listed: true }

const FILE_ID = makeSbMapId('f00d0000-0000-4000-8000-000000000001')

function fileImage(map: MapInfoJson, id: string) {
  return {
    id,
    ...makeFragmentData(
      {
        id,
        image256Url: map.image256Url ?? '',
        image512Url: map.image512Url ?? '',
        image1024Url: map.image1024Url ?? '',
        image2048Url: map.image2048Url ?? '',
        imageSpawnsBaked: map.imageSpawnsBaked,
        width: map.mapData.width,
        height: map.mapData.height,
        umsContent: false,
        startLocations: [],
      },
      MapFileImage_FileFragment,
    ),
  }
}

const FILE = makeFragmentData(
  {
    id: FILE_ID,
    name: 'Fighting Spirit 1.4 (fixed ramps)',
    kind: MapKind.Melee,
    family: {
      id: 'f00d-family',
      name: 'Fighting Spirit 1.4 (fixed ramps)',
      current: { id: FILE_ID },
      tags: [],
    },
    file: fileImage(FightingSpirit, 'f00d-file'),
  },
  MapPublish_FileFragment,
)

function suggestion(
  n: number,
  map: MapInfoJson,
  name: string,
  facts: {
    similarity: number
    triggerSimilarity?: number | null
    sameResources?: boolean
  },
) {
  const fileId = makeSbMapId(`5c00000${n}-0000-4000-8000-000000000000`)
  return {
    id: `suggestion-${n}`,
    ...makeFragmentData(
      {
        id: `suggestion-${n}`,
        similarity: facts.similarity,
        triggerSimilarity: facts.triggerSimilarity ?? null,
        sameResources: facts.sameResources ?? false,
        family: { id: `family-${n}`, name },
        file: { id: fileId, file: fileImage(map, `${fileId}-file`) },
      },
      MapPublish_SuggestionFragment,
    ),
  }
}

const FIGHTING_SPIRIT = suggestion(1, FightingSpirit, 'Fighting Spirit 1.3', {
  similarity: 0.973,
  sameResources: true,
})
const LONG_NAME = suggestion(2, FightingSpirit, 'Fighting Spirit (Korean ladder edition)', {
  similarity: 0.999,
})
const HUNTERS = suggestion(3, BigGameHunters, 'Big Game Hunters', {
  similarity: 0.81,
})
const VERY_LONG_NAME = suggestion(
  5,
  FightingSpirit,
  'Fighting Spirit (Korean ladder edition, with the fixed ramps and the 2020 balance patch)',
  { similarity: 0.95 },
)
const UMS = suggestion(4, BigGameHunters, 'Hunters Defense', {
  similarity: 0.72,
  triggerSimilarity: 0.3,
})

function preview({
  blockedReason = null,
  needsReview = false,
  existingMap = null,
  suggestions = [],
}: {
  blockedReason?: MapPublishBlockedReason | null
  needsReview?: boolean
  existingMap?: {
    id: string
    name: string
    listed: boolean
    owner: { id: SbUserId } | null
  } | null
  suggestions?: Array<ReturnType<typeof suggestion>>
}) {
  return makeFragmentData(
    {
      id: 'preview',
      blockedReason,
      needsReview,
      canClaim: !blockedReason && !needsReview && !existingMap?.listed,
      existingMap,
      suggestions,
    },
    MapPublish_PreviewFragment,
  )
}

const PREVIEWS: Record<ScenarioId, ReturnType<typeof preview>> = {
  blocked: preview({ blockedReason: MapPublishBlockedReason.EmailUnverified }),
  alreadyListed: preview({ blockedReason: MapPublishBlockedReason.AlreadyListed }),
  othersVersion: preview({ blockedReason: MapPublishBlockedReason.OthersVersion }),
  existingMap: preview({ existingMap: { ...EXISTING_MAP, owner: null } }),
  ownExistingMap: preview({ existingMap: { ...EXISTING_MAP, owner: { id: VIEWER } } }),
  unlistedExistingMap: preview({ existingMap: { ...EXISTING_MAP, listed: false, owner: null } }),
  noSuggestion: preview({}),
  oneSuggestion: preview({ suggestions: [FIGHTING_SPIRIT] }),
  oneLongName: preview({ suggestions: [LONG_NAME] }),
  threeSuggestions: preview({ suggestions: [FIGHTING_SPIRIT, HUNTERS, UMS] }),
  listLongName: preview({ suggestions: [VERY_LONG_NAME, HUNTERS] }),
  needsReview: preview({ needsReview: true, suggestions: [FIGHTING_SPIRIT] }),
  ownedMaps: preview({ suggestions: [FIGHTING_SPIRIT] }),
  ownedNoSuggestion: preview({}),
  ownedSuggestion: preview({ suggestions: [FIGHTING_SPIRIT] }),
  error: preview({ suggestions: [FIGHTING_SPIRIT, HUNTERS] }),
}

/**
 * Maps the viewer owns. The suggested map among them stays a suggestion, and the file's own map
 * isn't offered.
 */
const OWNED_MAPS = [
  { id: 'family-1', name: 'Fighting Spirit 1.3' },
  { id: 'f00d-family', name: 'Fighting Spirit 1.4 (fixed ramps)' },
  { id: 'owned-1', name: 'Eclipse 1.2' },
  { id: 'owned-2', name: 'Sylphid' },
]

function ownedMapsFor(scenarioId: ScenarioId) {
  switch (scenarioId) {
    case 'ownedMaps':
    case 'ownedNoSuggestion':
      return OWNED_MAPS
    case 'ownedSuggestion':
      return OWNED_MAPS.slice(0, 1)
    default:
      return []
  }
}

function seedActions(): ReduxAction[] {
  const user: SelfUserJson = {
    id: VIEWER,
    name: 'devPublisher',
    created: 0,
    loginName: 'devPublisher',
    email: 'devpublisher@example.com',
    emailVerified: true,
    acceptedPrivacyVersion: 0,
    acceptedTermsVersion: 0,
    acceptedUsePolicyVersion: 0,
    acceptedRulesVersion: 0,
    nameChangeTokens: 0,
  }
  return [
    {
      type: '@auth/loadCurrentSession',
      payload: { user, permissions: DEFAULT_PERMISSIONS, jwt: '' },
    },
  ]
}

const Container = styled.div`
  height: 100%;
  overflow: hidden;

  display: flex;
  flex-direction: column;
`

const Controls = styled.div`
  flex-shrink: 0;
  padding: 16px 0;
`

const ControlsTitle = styled.div`
  ${titleMedium};
  margin: 0 16px 8px;
`

const DialogArea = styled.div`
  position: relative;
  flex-grow: 1;
  min-height: 0;
`

const noop = () => {}

/** Renders the publish dialog's contents for each of the states a publish preview can put it in. */
export function MapPublishTest() {
  const [scenarioId, setScenarioId] = useState<ScenarioId>('oneSuggestion')

  return (
    <Container>
      <Controls>
        <ControlsTitle>Publish dialog</ControlsTitle>
        <ScenarioPicker scenarios={SCENARIOS} active={scenarioId} onChange={setScenarioId} />
      </Controls>
      <DialogArea>
        <IsolatedReduxProvider seedActions={seedActions()}>
          <PublishDialogContents
            key={scenarioId}
            preview={PREVIEWS[scenarioId]}
            file={FILE}
            ownedMaps={ownedMapsFor(scenarioId)}
            tagList={DEV_TAG_LIST}
            sending={false}
            errorMessage={
              scenarioId === 'error' ? 'That map is no longer suggested for this file.' : undefined
            }
            onPublish={noop}
            onCancel={noop}
            close={noop}
          />
        </IsolatedReduxProvider>
      </DialogArea>
    </Container>
  )
}
