import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { RaceChar } from '../../common/races'
import { TitleDefinition, TitleProgress } from '../../common/titles'
import { dateTimeFormat, useFormat, useFormatLocale } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { DivisionIcon } from '../matchmaking/rank-icon'
import { FilledButton, IconButton } from '../material/button'
import { getRaceTheme } from '../styles/colors'
import { bodyLarge, bodyMedium, labelMedium, titleLarge } from '../styles/typography'
import { RacePattern } from '../users/race-art/race-pattern'
import { TITLES_NARROW_QUERY } from './title-picker-layout'
import { TitleProgressBar } from './title-progress-bar'
import { getTitleName, getTitleRequirement, useTitleProgressText } from './title-strings'
import { getRequiredDivision, getTitleRace, TITLE_DIVISION_ICONS } from './user-title'

const unlockDateFormat = dateTimeFormat({ year: 'numeric', month: 'long', day: 'numeric' })

const Root = styled.div<{ $race: RaceChar | undefined }>`
  position: relative;
  min-height: 208px;
  flex-shrink: 0;
  overflow: hidden;
  padding: 20px 32px;

  background-color: ${props => getRaceTheme(props.$race).hero};
  transition: background-color 125ms linear;

  @media ${TITLES_NARROW_QUERY} {
    padding: 16px 20px 20px;
  }
`

const Pattern = styled(RacePattern)`
  position: absolute;
  top: -18px;
  right: 28px;
  pointer-events: none;

  @media ${TITLES_NARROW_QUERY} {
    right: -72px;
  }
`

const DivisionArt = styled(DivisionIcon)`
  position: absolute;
  top: 36px;
  right: 80px;
  width: 136px;
  height: 136px;
  pointer-events: none;

  @media ${TITLES_NARROW_QUERY} {
    display: none;
  }
`

const CloseButton = styled(IconButton)`
  position: absolute;
  top: 12px;
  right: 12px;
`

const Content = styled.div`
  position: relative;
  max-width: 580px;

  display: flex;
  flex-direction: column;
  align-items: flex-start;

  @media ${TITLES_NARROW_QUERY} {
    /* Leaves room for the close button. */
    padding-right: 40px;
  }
`

const Heading = styled.div<{ $race: RaceChar | undefined }>`
  ${labelMedium};
  color: ${props => getRaceTheme(props.$race).light};
`

const Name = styled.div`
  ${titleLarge};
  margin-top: 4px;

  font-size: 46px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 48px;
  overflow-wrap: anywhere;
  text-wrap: balance;

  @media ${TITLES_NARROW_QUERY} {
    font-size: 34px;
    line-height: 38px;
  }
`

const Requirement = styled.div`
  ${bodyLarge};
  margin-top: 4px;
`

/** Keeps its height when empty, so that the button below doesn't move between titles. */
const Status = styled.div<{ $race: RaceChar | undefined }>`
  ${bodyMedium};
  min-height: 20px;
  margin-top: 4px;

  display: flex;
  align-items: center;
  gap: 12px;

  color: ${props => getRaceTheme(props.$race).light};
  font-variant-numeric: tabular-nums;
`

const StatusBar = styled(TitleProgressBar)`
  width: 184px;
`

const Actions = styled.div`
  margin-top: 16px;
`

export interface TitleShowcaseProps {
  definition: TitleDefinition
  /** When the title was unlocked, if the player holds it and that's known. */
  unlockedAt?: number
  /** The player's progress toward the title, if they don't hold it and it can be counted. */
  progress?: TitleProgress
  /** When the player's account was created, which some titles display. */
  created?: number
  state: 'equipped' | 'held' | 'locked'
  isSaving: boolean
  onEquip: () => void
  onClose: () => void
}

/**
 * The top of the title picker, about whichever title is selected. Its color and art come from what
 * the title is earned with, not from the player's own race.
 */
export function TitleShowcase({
  definition,
  unlockedAt,
  progress,
  created,
  state,
  isSaving,
  onEquip,
  onClose,
}: TitleShowcaseProps) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const unlockDateFormatter = useFormat(unlockDateFormat)
  const progressText = useTitleProgressText(progress)
  const race = getTitleRace(definition)
  const division = getRequiredDivision(definition.requirement)

  let button: React.ReactNode
  if (state === 'locked') {
    button = (
      <FilledButton
        label={t('titles.picker.notEarned', 'Not earned yet')}
        iconStart='lock'
        disabled={true}
      />
    )
  } else if (state === 'equipped') {
    button = (
      <FilledButton
        label={t('titles.picker.equipped', 'Equipped')}
        iconStart='check'
        disabled={true}
      />
    )
  } else {
    button = (
      <FilledButton
        label={t('titles.picker.equip', 'Equip title')}
        disabled={isSaving}
        onClick={onEquip}
        testName='equip-title-button'
      />
    )
  }

  return (
    <Root $race={race}>
      {division !== undefined ? (
        <DivisionArt division={TITLE_DIVISION_ICONS[division]} size={136} />
      ) : (
        <Pattern race={race} size={276} />
      )}
      <Content>
        <Heading $race={race}>{t('titles.picker.title', 'Choose a title')}</Heading>
        <Name>{getTitleName(definition.id, t, created)}</Name>
        <Requirement>{getTitleRequirement(definition, t, locale)}</Requirement>
        <Status $race={race}>
          {unlockedAt !== undefined
            ? t('titles.picker.unlockedOn', {
                defaultValue: 'Unlocked {{date}}',
                date: unlockDateFormatter.format(unlockedAt),
              })
            : null}
          {progress && progressText ? (
            <>
              <StatusBar progress={progress} />
              {progressText}
            </>
          ) : null}
        </Status>
        <Actions>{button}</Actions>
      </Content>
      <CloseButton
        icon={<MaterialIcon icon='close' />}
        title={t('material.dialog.closeDialog', 'Close dialog')}
        onClick={onClose}
      />
    </Root>
  )
}
