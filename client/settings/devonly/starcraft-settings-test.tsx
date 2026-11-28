import styled from 'styled-components'
import { labelMedium } from '../../styles/typography'
import { BattleNetAppRow, StarcraftInstallation } from '../game/starcraft-settings'
import { SettingsRowGroup } from '../settings-rows'

const Container = styled.div`
  max-width: 736px;
  padding: 16px;

  display: flex;
  flex-direction: column;
  gap: 24px;
`

const Entry = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const EntryLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const GAME_PATH = 'C:\\Program Files (x86)\\StarCraft'
const LONG_GAME_PATH =
  'D:\\Games\\Blizzard Entertainment\\Battle.net Library\\Real-Time Strategy\\StarCraft Remastered'
const BATTLE_NET_PATH = 'C:\\Program Files (x86)\\Battle.net\\Battle.net.exe'

const noop = () => {}
const chooseFolder = () => Promise.resolve()

export function StarcraftSettingsTest() {
  return (
    <Container>
      <Entry>
        <EntryLabel>Installation: found</EntryLabel>
        <StarcraftInstallation
          path={GAME_PATH}
          pathValid={true}
          versionValid={true}
          detectionFailed={false}
          onDetect={noop}
          onChooseFolder={chooseFolder}
        />
      </Entry>
      <Entry>
        <EntryLabel>Installation: found, long path</EntryLabel>
        <StarcraftInstallation
          path={LONG_GAME_PATH}
          pathValid={true}
          versionValid={true}
          detectionFailed={false}
          onDetect={noop}
          onChooseFolder={chooseFolder}
        />
      </Entry>
      <Entry>
        <EntryLabel>Installation: nothing at the path</EntryLabel>
        <StarcraftInstallation
          path={GAME_PATH}
          pathValid={false}
          versionValid={false}
          detectionFailed={false}
          onDetect={noop}
          onChooseFolder={chooseFolder}
        />
      </Entry>
      <Entry>
        <EntryLabel>Installation: detection failed</EntryLabel>
        <StarcraftInstallation
          path={GAME_PATH}
          pathValid={false}
          versionValid={false}
          detectionFailed={true}
          onDetect={noop}
          onChooseFolder={chooseFolder}
        />
      </Entry>
      <Entry>
        <EntryLabel>Installation: out of date</EntryLabel>
        <StarcraftInstallation
          path={GAME_PATH}
          pathValid={true}
          versionValid={false}
          detectionFailed={false}
          onDetect={noop}
          onChooseFolder={chooseFolder}
        />
      </Entry>
      <Entry>
        <EntryLabel>Installation: no path set</EntryLabel>
        <StarcraftInstallation
          pathValid={false}
          versionValid={false}
          detectionFailed={false}
          onDetect={noop}
          onChooseFolder={chooseFolder}
        />
      </Entry>

      <Entry>
        <EntryLabel>Battle.net app: still looking</EntryLabel>
        <SettingsRowGroup>
          <BattleNetAppRow foundPath={null} onChoose={noop} onFindAutomatically={noop} />
        </SettingsRowGroup>
      </Entry>
      <Entry>
        <EntryLabel>Battle.net app: found</EntryLabel>
        <SettingsRowGroup>
          <BattleNetAppRow foundPath={BATTLE_NET_PATH} onChoose={noop} onFindAutomatically={noop} />
        </SettingsRowGroup>
      </Entry>
      <Entry>
        <EntryLabel>Battle.net app: chosen by the user</EntryLabel>
        <SettingsRowGroup>
          <BattleNetAppRow
            chosenPath={'D:\\Launchers\\Battle.net\\Battle.net.exe'}
            foundPath={null}
            onChoose={noop}
            onFindAutomatically={noop}
          />
        </SettingsRowGroup>
      </Entry>
      <Entry>
        <EntryLabel>Battle.net app: not found</EntryLabel>
        <SettingsRowGroup>
          <BattleNetAppRow foundPath={undefined} onChoose={noop} onFindAutomatically={noop} />
        </SettingsRowGroup>
      </Entry>
    </Container>
  )
}
