import { createStore, Provider, useAtom } from 'jotai'
import { useState } from 'react'
import styled from 'styled-components'
import { FilledButton } from '../../material/button'
import { CheckBox } from '../../material/check-box'
import { CenteredContentContainer } from '../../styles/centered-container'
import { TitleMedium } from '../../styles/typography'
import { GameVerificationFailedDialog } from '../game-verification-failed-dialog'
import { GraphicsDeviceLostDialog } from '../graphics-device-lost-dialog'
import {
  gameConnectionAvailable,
  shieldBatteryFilesState,
  starcraftPathValid,
  starcraftVersionValid,
} from '../health-state'
import { ShieldBatteryHealthDialog } from '../shieldbattery-health'
import { StarcraftHealthCheckupDialog } from '../starcraft-health'

const Root = styled(CenteredContentContainer)`
  padding-block: 16px;

  display: flex;
  gap: 40px;
`

const fakeStore = createStore()

export function HealthChecksDev() {
  return (
    <Provider store={fakeStore}>
      <Root>
        <StarcraftContent />
        <ShieldBatteryContent />
        <VerificationContent />
        <GraphicsDeviceLostContent />
      </Root>
    </Provider>
  )
}

function StarcraftContent() {
  const [pathValid, setPathValid] = useAtom(starcraftPathValid)
  const [versionValid, setVersionValid] = useAtom(starcraftVersionValid)
  const [shown, setShown] = useState(false)

  return (
    <div>
      <TitleMedium>StarCraft</TitleMedium>
      <CheckBox
        label='StarCraft path valid'
        checked={pathValid}
        onChange={e => setPathValid(e.target.checked)}
      />
      <CheckBox
        label='StarCraft version valid'
        checked={versionValid}
        onChange={e => setVersionValid(e.target.checked)}
      />
      <FilledButton
        label='Show StarCraft Health Dialog'
        onClick={() => {
          setShown(true)
        }}
      />
      {shown && (
        <StarcraftHealthCheckupDialog
          onCancel={() => {
            setShown(false)
          }}
          close={() => {
            setShown(false)
          }}
        />
      )}
    </div>
  )
}

function ShieldBatteryContent() {
  const [files, setFiles] = useAtom(shieldBatteryFilesState)
  const [connectionAvailable, setConnectionAvailable] = useAtom(gameConnectionAvailable)
  const [shown, setShown] = useState(false)

  return (
    <div>
      <TitleMedium>ShieldBattery</TitleMedium>
      <CheckBox
        label='sb_init.dll'
        checked={files.init}
        onChange={e => setFiles({ ...files, init: e.target.checked })}
      />
      <CheckBox
        label='shieldbattery.dll'
        checked={files.main}
        onChange={e => setFiles({ ...files, main: e.target.checked })}
      />
      <CheckBox
        label='Game connection available'
        checked={connectionAvailable}
        onChange={e => setConnectionAvailable(e.target.checked)}
      />
      <FilledButton
        label='Show ShieldBattery Health Dialog'
        onClick={() => {
          setShown(true)
        }}
      />
      {shown && (
        <ShieldBatteryHealthDialog
          onCancel={() => {
            setShown(false)
          }}
          close={() => {
            setShown(false)
          }}
        />
      )}
    </div>
  )
}

function VerificationContent() {
  const [matchmaking, setMatchmaking] = useState(true)
  const [shown, setShown] = useState(false)

  return (
    <div>
      <TitleMedium>Game verification</TitleMedium>
      <CheckBox
        label='Matchmaking game'
        checked={matchmaking}
        onChange={e => setMatchmaking(e.target.checked)}
      />
      <FilledButton
        label='Show Verification Failed Dialog'
        onClick={() => {
          setShown(true)
        }}
      />
      {shown && (
        <GameVerificationFailedDialog
          matchmaking={matchmaking}
          onCancel={() => {
            setShown(false)
          }}
          close={() => {
            setShown(false)
          }}
        />
      )}
    </div>
  )
}

function GraphicsDeviceLostContent() {
  const [lowMemory, setLowMemory] = useState(false)
  const [nvidiaGpu, setNvidiaGpu] = useState(true)
  const [intelGpu, setIntelGpu] = useState(true)
  const [shown, setShown] = useState(false)

  return (
    <div>
      <TitleMedium>Graphics device</TitleMedium>
      <CheckBox
        label='Low memory'
        checked={lowMemory}
        onChange={e => setLowMemory(e.target.checked)}
      />
      <CheckBox
        label='NVIDIA GPU'
        checked={nvidiaGpu}
        onChange={e => setNvidiaGpu(e.target.checked)}
      />
      <CheckBox
        label='Intel GPU'
        checked={intelGpu}
        onChange={e => setIntelGpu(e.target.checked)}
      />
      <FilledButton
        label='Show Graphics Device Lost Dialog'
        onClick={() => {
          setShown(true)
        }}
      />
      {shown && (
        <GraphicsDeviceLostDialog
          lowMemory={lowMemory}
          gpus={[
            ...(nvidiaGpu ? ['NVIDIA GeForce RTX 3050 Laptop GPU'] : []),
            ...(intelGpu ? ['Intel(R) Iris(R) Xe Graphics'] : []),
          ]}
          onCancel={() => {
            setShown(false)
          }}
          close={() => {
            setShown(false)
          }}
        />
      )}
    </div>
  )
}
