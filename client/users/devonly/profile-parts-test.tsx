import styled from 'styled-components'
import { RaceChar } from '../../../common/races'
import { getRaceTheme } from '../../styles/colors'
import { bodyMedium, labelMedium, sofiaSans, titleMedium } from '../../styles/typography'
import { FittedName } from '../fitted-name'
import { ladderFigureFormat } from '../ladder-figure-format'
import { ProfileRecord } from '../profile-record'
import { ProfileSectionHeader, ProfileSectionLink } from '../profile-section-header'
import { RacePattern } from '../race-art/race-pattern'

const RACES: ReadonlyArray<[RaceChar | undefined, string]> = [
  ['z', 'Zerg'],
  ['t', 'Terran'],
  ['p', 'Protoss'],
  ['r', 'Random'],
  [undefined, 'Neutral'],
]

const NAMES = [
  'N',
  'Nighthawk',
  'NightHawkSong16!',
  'S',
  'Sunrise',
  'SunriseSunset163',
  'x',
  'xXx_Slayer_xXx1',
  'V',
  'Vortexxxxxxxxxxx',
  'Oscar',
  'OOOOOOOOOOOOOOOO',
  'WWWWWWWWWWWWWWWW',
]

const WIDTHS = [320, 640, 1280]

const Root = styled.div`
  ${bodyMedium};
  padding: 16px;

  display: flex;
  flex-direction: column;
  gap: 48px;
`

const Heading = styled.h2`
  ${titleMedium};
  margin: 0 0 16px;
`

const Sub = styled.div`
  ${labelMedium};
  margin: 16px 0 8px;
  color: var(--theme-on-surface-variant);
`

const Swatches = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
`

const SwatchSet = styled.div`
  display: flex;
  gap: 4px;
`

const Swatch = styled.div<{ $color: string }>`
  ${labelMedium};
  width: 96px;
  height: 64px;
  padding: 4px;

  display: flex;
  flex-direction: column;
  justify-content: flex-end;

  border: 1px solid var(--theme-outline-variant);
  background-color: ${props => props.$color};
  color: var(--theme-on-surface);
`

const PatternRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 24px;
`

const PatternBox = styled.div<{ $race: RaceChar | undefined }>`
  padding: 0;
  background-color: ${props => getRaceTheme(props.$race).hero};
  outline: 1px dashed var(--theme-outline-variant);
`

const NameBox = styled.div<{ $race: RaceChar | undefined; $width: number }>`
  width: ${props => props.$width}px;
  max-width: 100%;
  padding: 0;
  margin-bottom: 8px;

  background-color: ${props => getRaceTheme(props.$race).hero};
  color: ${props => getRaceTheme(props.$race).light};
  outline: 1px dashed var(--theme-outline-variant);
`

const NameCaption = styled.div`
  ${sofiaSans};
  font-size: 22px;
  font-weight: 600;
  line-height: 28px;
`

const HeaderBox = styled.div`
  max-width: 720px;
  margin-bottom: 16px;
`

const Record = styled.div`
  ${sofiaSans};
  font-size: 56px;
  font-weight: 700;
  line-height: 1.1;
`

const InlineRecord = styled.p`
  ${bodyMedium};
  margin: 8px 0;
`

export function ProfilePartsTest() {
  return (
    <Root>
      <section>
        <Heading>Race tones</Heading>
        <Swatches>
          {RACES.map(([race, label]) => {
            const theme = getRaceTheme(race)
            return (
              <div key={label}>
                <Sub>{label}</Sub>
                <SwatchSet>
                  <Swatch $color={theme.hero}>hero</Swatch>
                  <Swatch $color={theme.avatar}>avatar</Swatch>
                  <Swatch $color={theme.light} style={{ color: 'black' }}>
                    light
                  </Swatch>
                  <Swatch $color={theme.pattern}>pattern</Swatch>
                </SwatchSet>
              </div>
            )
          })}
        </Swatches>
      </section>

      <section>
        <Heading>Pattern art</Heading>
        {RACES.map(([race, label]) => (
          <div key={label}>
            <Sub>{label}</Sub>
            <PatternRow>
              <PatternBox $race={race}>
                <RacePattern race={race} size={640} />
              </PatternBox>
              <PatternBox $race={race}>
                <RacePattern race={race} size={340} />
              </PatternBox>
            </PatternRow>
          </div>
        ))}
      </section>

      <section>
        <Heading>Fitted name</Heading>
        {RACES.map(([race, label]) => (
          <div key={label}>
            <Sub>{label}</Sub>
            {WIDTHS.map(width =>
              NAMES.map(name => (
                <NameBox key={`${width}-${name}`} $race={race} $width={width}>
                  <FittedName name={name} maxFontSize={110} alignToFontSize={22} />
                  <NameCaption>{name}</NameCaption>
                </NameBox>
              )),
            )}
          </div>
        ))}
      </section>

      <section>
        <Heading>Section header</Heading>
        <HeaderBox>
          <ProfileSectionHeader title='No links' />
        </HeaderBox>
        <HeaderBox>
          <ProfileSectionHeader title='One link'>
            <ProfileSectionLink label='View all games' href='/dev/users/profile-parts' />
          </ProfileSectionHeader>
        </HeaderBox>
        <HeaderBox>
          <ProfileSectionHeader title='Two links'>
            <ProfileSectionLink label='All maps' href='/dev/users/profile-parts' />
            <ProfileSectionLink label='Full stats' href='/dev/users/profile-parts' />
          </ProfileSectionHeader>
        </HeaderBox>
        <HeaderBox style={{ maxWidth: 390 }}>
          <ProfileSectionHeader title='Mobile' mobile={true}>
            <ProfileSectionLink label='View all' href='/dev/users/profile-parts' />
          </ProfileSectionHeader>
        </HeaderBox>
      </section>

      <section>
        <Heading>Record</Heading>
        <Sub>Display</Sub>
        <Record>
          <ProfileRecord wins={58} losses={41} variant='display' />
        </Record>
        <Record>
          <ProfileRecord wins={1204} losses={987} variant='display' />
        </Record>
        <Sub>Inline</Sub>
        <InlineRecord>
          Record <ProfileRecord wins={58} losses={41} variant='inline' />, grouped{' '}
          <ProfileRecord
            wins={1204}
            losses={987}
            variant='inline'
            formatNumber={value => value.toLocaleString()}
          />
        </InlineRecord>
        <Sub>Ladder figures (no grouping)</Sub>
        <InlineRecord>
          {[1234, 12345, 7].map(value => ladderFigureFormat.current().format(value)).join(', ')}
        </InlineRecord>
      </section>
    </Root>
  )
}
