import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import {
  DEFAULT_TITLE_ID,
  getTitleDefinition,
  TitleDefinition,
  TitleId,
  TITLES,
} from '../../common/titles'
import { GetSelfTitlesResponse } from '../../common/titles-network'
import { useSelfUser } from '../auth/auth-utils'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { useFormatLocale } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { buttonReset } from '../material/button-reset'
import { Dialog } from '../material/dialog'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import {
  bodyLarge,
  bodyMedium,
  labelMedium,
  singleLine,
  titleLarge,
  titleSmall,
} from '../styles/typography'
import { equipTitle, getSelfTitles } from './action-creators'
import { getTitleGroupLabel, groupHeldTitles } from './title-groups'
import { TITLES_NARROW_QUERY } from './title-picker-layout'
import { TitleProgressBar } from './title-progress-bar'
import { getOpenProgressions } from './title-progressions'
import { TitleShowcase } from './title-showcase'
import { getCountedProgress, getTitleRequirement, useTitleProgressText } from './title-strings'
import { UserTitle } from './user-title'

/** Titles handed out by hand aren't something a player can work toward, so they aren't counted. */
const EARNABLE_COUNT = TITLES.filter(t => t.requirement.kind !== 'granted').length

/**
 * How many titles to show as goals. The rest are only counted, so that unlocking them is a surprise.
 */
const SHOWN_GOALS = 4

// NOTE: The dialog is centered in the whole window, so the vertical margins have to leave room for the
// system bar at the top.
const StyledDialog = styled(Dialog)`
  width: min(920px, 100% - 64px);
  max-width: none;
  height: min(680px, 100% - 96px);
  max-height: none;
  overflow: hidden;

  background-color: var(--theme-surface);

  @media ${TITLES_NARROW_QUERY} {
    width: calc(100% - 32px);
    height: auto;
    max-height: calc(100% - 80px);
    overflow-y: auto;
  }
`

const Columns = styled.div`
  min-height: 0;
  flex-grow: 1;
  padding-inline: 20px;

  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 24px;

  @media ${TITLES_NARROW_QUERY} {
    padding-inline: 8px;
    display: block;
  }
`

const Column = styled.section`
  min-width: 0;
  min-height: 0;

  display: flex;
  flex-direction: column;
`

const ColumnHeader = styled.div`
  flex-shrink: 0;
  padding: 18px 12px 8px;

  display: flex;
  align-items: baseline;
  gap: 8px;
`

const ColumnTitle = styled.h2`
  ${titleLarge};
  margin: 0;
`

const ColumnCount = styled.div`
  ${bodyMedium};
  color: var(--color-grey-blue80);
  font-variant-numeric: tabular-nums;
`

const ColumnBody = styled.div`
  min-height: 0;
  padding-bottom: 16px;
  overflow-y: auto;

  @media ${TITLES_NARROW_QUERY} {
    overflow-y: visible;
  }
`

const Group = styled.div`
  & + & {
    margin-top: 16px;
  }
`

const GroupLabel = styled.div`
  ${labelMedium};
  padding: 0 12px 4px;
  color: var(--color-grey-blue80);
`

const selectableRow = css<{ $selected: boolean }>`
  ${buttonReset};
  width: 100%;

  border-radius: 6px;
  color: var(--theme-on-surface);
  text-align: left;

  background-color: ${props =>
    props.$selected ? 'var(--theme-container-highest)' : 'transparent'};

  &:hover {
    background-color: ${props =>
      props.$selected
        ? 'var(--theme-container-highest)'
        : 'rgb(from var(--theme-on-surface) r g b / 0.06)'};
  }

  &:focus-visible {
    outline: 2px solid var(--theme-primary);
    outline-offset: -2px;
  }
`

const HeldTitleRow = styled.button<{ $selected: boolean }>`
  ${selectableRow};
  min-height: 40px;
  padding: 6px 12px;

  display: flex;
  align-items: center;
  gap: 8px;

  @media ${TITLES_NARROW_QUERY} {
    flex-wrap: wrap;
    row-gap: 0;
  }
`

const RowTitle = styled(UserTitle)`
  ${titleSmall};
  min-width: 0;
  flex-shrink: 0;
  font-size: 18px;
  line-height: 24px;
`

const EquippedIcon = styled(MaterialIcon).attrs({ icon: 'check_circle', size: 20 })`
  flex-shrink: 0;
  color: var(--theme-primary);
`

const RowRequirement = styled.div`
  ${bodyMedium};
  ${singleLine};
  min-width: 0;
  flex-grow: 1;
  padding-left: 16px;

  color: var(--color-grey-blue80);
  text-align: right;

  @media ${TITLES_NARROW_QUERY} {
    flex-basis: 100%;
    padding-left: 0;
    text-align: left;
    white-space: normal;
  }
`

const GoalRow = styled.button<{ $selected: boolean }>`
  ${selectableRow};
  display: block;
  margin-bottom: 4px;
  padding: 8px 12px 12px;
`

const GoalHeader = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
`

const GoalProgress = styled.div`
  ${bodyMedium};
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
  font-variant-numeric: tabular-nums;
`

const GoalRequirement = styled.div`
  ${bodyMedium};
  color: var(--color-grey-blue80);
`

const GoalBar = styled(TitleProgressBar)`
  margin-top: 8px;
  color: var(--theme-primary);
`

const Undiscovered = styled.div`
  ${bodyMedium};
  padding: 8px 12px;
  color: var(--color-grey-blue80);
`

const Message = styled.div`
  ${bodyLarge};
  padding: 32px;
  color: var(--theme-on-surface-variant);
`

function HeldTitle({
  definition,
  created,
  isEquipped,
  isSelected,
  onSelect,
}: {
  definition: TitleDefinition
  created?: number
  isEquipped: boolean
  isSelected: boolean
  onSelect: (id: TitleId) => void
}) {
  const { t } = useTranslation()
  const locale = useFormatLocale()

  return (
    <HeldTitleRow
      type='button'
      aria-pressed={isSelected}
      $selected={isSelected}
      onClick={() => onSelect(definition.id)}>
      <RowTitle titleId={definition.id} created={created} />
      {isEquipped ? <EquippedIcon /> : null}
      <RowRequirement>{getTitleRequirement(definition, t, locale)}</RowRequirement>
    </HeldTitleRow>
  )
}

function Goal({
  definition,
  progressValues,
  created,
  isSelected,
  onSelect,
}: {
  definition: TitleDefinition
  progressValues: GetSelfTitlesResponse['progress']
  created?: number
  isSelected: boolean
  onSelect: (id: TitleId) => void
}) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const progress = getCountedProgress(definition.requirement, progressValues)
  const progressText = useTitleProgressText(progress)

  return (
    <GoalRow
      type='button'
      aria-pressed={isSelected}
      $selected={isSelected}
      onClick={() => onSelect(definition.id)}>
      <GoalHeader>
        <RowTitle titleId={definition.id} created={created} />
        {progressText ? <GoalProgress>{progressText}</GoalProgress> : null}
      </GoalHeader>
      <GoalRequirement>{getTitleRequirement(definition, t, locale)}</GoalRequirement>
      {progress ? <GoalBar progress={progress} /> : null}
    </GoalRow>
  )
}

export interface TitlePickerDialogProps extends CommonDialogProps {
  initialSelection?: TitleId
}

export function TitlePickerDialog({ onCancel, initialSelection }: TitlePickerDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const selfUser = useSelfUser()
  const [titles, setTitles] = useState<GetSelfTitlesResponse>()
  const [loadError, setLoadError] = useState<Error>()
  const [selected, setSelected] = useState<TitleId | undefined>(initialSelection)
  const [isSaving, setIsSaving] = useState(false)
  const heldListRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const abortController = new AbortController()
    dispatch(
      getSelfTitles({
        signal: abortController.signal,
        onSuccess: response => {
          setTitles(response)
          setLoadError(undefined)
        },
        onError: err => setLoadError(err),
      }),
    )
    return () => abortController.abort()
  }, [dispatch])

  const created = selfUser?.created
  // This can be a title this build doesn't know, in which case none of the listed ones is equipped.
  const equipped = selfUser?.title ?? DEFAULT_TITLE_ID
  const shown = getTitleDefinition(selected ?? equipped) ?? getTitleDefinition(DEFAULT_TITLE_ID)!

  const isLoaded = !!titles
  // The default title is last in the list, and showing it would hide the titles worth switching to.
  const scrollToShown = useEffectEvent(() => {
    if (shown.id !== DEFAULT_TITLE_ID) {
      heldListRef.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({
        block: 'nearest',
      })
    }
  })
  useEffect(() => {
    if (isLoaded) {
      scrollToShown()
    }
  }, [isLoaded])

  const unlockTimes = new Map(titles?.unlocked.map(u => [u.id, u.unlockedAt]))
  const heldIds = new Set([DEFAULT_TITLE_ID, equipped, ...unlockTimes.keys()])

  const onEquip = () => {
    setIsSaving(true)
    dispatch(
      equipTitle(shown.id, {
        onSuccess: () => setIsSaving(false),
        onError: () => {
          setIsSaving(false)
          snackbarController.showSnackbar(
            t('titles.picker.saveError', 'There was a problem changing your title'),
          )
        },
      }),
    )
  }

  let content: React.ReactNode
  if (loadError) {
    content = (
      <Message>{t('titles.picker.loadError', 'There was a problem loading your titles.')}</Message>
    )
  } else if (!titles) {
    content = <LoadingDotsArea />
  } else {
    const groups = groupHeldTitles(heldIds)
    const heldTitles = groups.flatMap(g => g.titles)
    const heldEarnable = heldTitles.filter(d => d.requirement.kind !== 'granted').length
    const goals = getOpenProgressions(heldIds, titles.progress).slice(0, SHOWN_GOALS)
    const undiscoveredCount = EARNABLE_COUNT - heldEarnable - goals.length

    content = (
      <Columns>
        <Column>
          <ColumnHeader>
            <ColumnTitle>{t('titles.picker.yourTitles', 'Your titles')}</ColumnTitle>
            <ColumnCount>{heldTitles.length}</ColumnCount>
          </ColumnHeader>
          <ColumnBody ref={heldListRef}>
            {groups.map(group => (
              <Group key={group.id}>
                {heldTitles.length > 1 ? (
                  <GroupLabel>{getTitleGroupLabel(group.id, t)}</GroupLabel>
                ) : null}
                {group.titles.map(definition => (
                  <HeldTitle
                    key={definition.id}
                    definition={definition}
                    created={created}
                    isEquipped={definition.id === equipped}
                    isSelected={definition.id === shown.id}
                    onSelect={setSelected}
                  />
                ))}
              </Group>
            ))}
          </ColumnBody>
        </Column>
        {goals.length || undiscoveredCount > 0 ? (
          <Column>
            <ColumnHeader>
              <ColumnTitle>{t('titles.picker.nextUp', 'Next up')}</ColumnTitle>
            </ColumnHeader>
            <ColumnBody>
              {goals.map(({ next }) => (
                <Goal
                  key={next.id}
                  definition={next}
                  progressValues={titles.progress}
                  created={created}
                  isSelected={next.id === shown.id}
                  onSelect={setSelected}
                />
              ))}
              {undiscoveredCount > 0 ? (
                <Undiscovered>
                  {t('titles.picker.undiscovered', {
                    defaultValue: '{{count}} more titles to discover as you play',
                    defaultValue_one: '{{count}} more title to discover as you play',
                    count: undiscoveredCount,
                  })}
                </Undiscovered>
              ) : null}
            </ColumnBody>
          </Column>
        ) : null}
      </Columns>
    )
  }

  const isHeld = heldIds.has(shown.id)
  let state: 'equipped' | 'held' | 'locked' = 'locked'
  if (shown.id === equipped) {
    state = 'equipped'
  } else if (isHeld) {
    state = 'held'
  }

  return (
    <StyledDialog
      title={t('titles.picker.title', 'Choose a title')}
      onCancel={onCancel}
      bare={true}
      testName='title-picker'>
      <TitleShowcase
        definition={shown}
        unlockedAt={unlockTimes.get(shown.id)}
        progress={
          titles && !isHeld ? getCountedProgress(shown.requirement, titles.progress) : undefined
        }
        created={created}
        state={state}
        isSaving={isSaving}
        onEquip={onEquip}
        onClose={onCancel}
      />
      {content}
    </StyledDialog>
  )
}
