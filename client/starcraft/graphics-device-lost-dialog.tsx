import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { openDialog } from '../dialogs/action-creators'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { DialogType } from '../dialogs/dialog-type'
import { TextButton } from '../material/button'
import { Dialog } from '../material/dialog'
import { useAppDispatch } from '../redux-hooks'
import { bodyLarge, bodyMedium } from '../styles/typography'

const StyledDialog = styled(Dialog)`
  width: 560px;
`

const Content = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const Lead = styled.div`
  ${bodyLarge};
  color: var(--theme-on-surface);
`

const Detail = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const Suggestions = styled.ul`
  ${bodyMedium};
  margin: 8px 0 0;
  padding: 0 0 0 20px;

  & > li + li {
    margin-top: 4px;
  }
`

export interface GraphicsDeviceLostDialogProps extends CommonDialogProps {
  /** Whether the system had almost no memory left when it happened. */
  lowMemory: boolean
  /** The names of the GPUs that rendered the game and that its monitor is plugged into. */
  gpus: string[]
}

/** Tells a player that their game was closed because the GPU stopped working for it. */
export function GraphicsDeviceLostDialog({
  lowMemory,
  gpus,
  onCancel,
}: GraphicsDeviceLostDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()

  let updateDrivers: string
  if (gpus.length === 1) {
    updateDrivers = t('starcraft.graphicsDeviceLost.updateDriver', {
      defaultValue:
        "Update the graphics driver for {{gpu}} from the manufacturer's website. Windows Update " +
        "doesn't always have the latest version.",
      gpu: gpus[0],
    })
  } else if (gpus.length === 2) {
    updateDrivers = t('starcraft.graphicsDeviceLost.updateBothDrivers', {
      defaultValue:
        'Update the graphics drivers for both {{firstGpu}} and {{secondGpu}} from each ' +
        "manufacturer's website. Windows Update doesn't always have the latest versions.",
      firstGpu: gpus[0],
      secondGpu: gpus[1],
    })
  } else {
    updateDrivers = t(
      'starcraft.graphicsDeviceLost.updateDrivers',
      "Update your graphics drivers from the manufacturer's website. Windows Update doesn't " +
        'always have the latest versions.',
    )
  }

  return (
    <StyledDialog
      title={t('starcraft.graphicsDeviceLost.title', 'A graphics problem closed your game')}
      onCancel={onCancel}
      showCloseButton={true}
      buttons={[
        <TextButton
          key='report-bug'
          label={t('starcraft.graphicsDeviceLost.reportBug', 'Report a bug')}
          onClick={() => {
            onCancel()
            dispatch(openDialog({ type: DialogType.BugReport }))
          }}
        />,
        <TextButton key='ok' label={t('common.actions.okay', 'Okay')} onClick={onCancel} />,
      ]}>
      <Content>
        <Lead>
          {lowMemory
            ? t(
                'starcraft.graphicsDeviceLost.lowMemoryLead',
                "Your PC was almost out of memory, which likely caused the game's graphics to " +
                  "fail. StarCraft can't recover from that, so the game had to close.",
              )
            : t(
                'starcraft.graphicsDeviceLost.lead',
                "Your graphics driver stopped responding or was reset. StarCraft can't recover " +
                  'from that, so the game had to close.',
              )}
        </Lead>
        {lowMemory ? (
          <Detail>
            {t('starcraft.graphicsDeviceLost.lowMemoryIntro', 'To keep it from happening again:')}
            <Suggestions>
              <li>
                {t(
                  'starcraft.graphicsDeviceLost.closePrograms',
                  'Close other programs before you play, especially browsers and other games.',
                )}
              </li>
              <li>
                {t(
                  'starcraft.graphicsDeviceLost.pageFile',
                  'Make sure your Windows drive has free space. If you changed your virtual memory ' +
                    '(paging file) settings, let Windows manage it automatically.',
                )}
              </li>
              <li>{updateDrivers}</li>
            </Suggestions>
          </Detail>
        ) : (
          <Detail>
            {t('starcraft.graphicsDeviceLost.intro', 'If it happens more than once, try these:')}
            <Suggestions>
              <li>{updateDrivers}</li>
              <li>
                {t(
                  'starcraft.graphicsDeviceLost.closeGpuPrograms',
                  'Close other programs that use your graphics card, such as recording software, ' +
                    'overlays, and other games.',
                )}
              </li>
              <li>
                {t(
                  'starcraft.graphicsDeviceLost.overheating',
                  "Check that your PC isn't overheating.",
                )}
              </li>
              <li>
                {t(
                  'starcraft.graphicsDeviceLost.overclock',
                  'If you overclock or undervolt your graphics card, reset it to its default ' +
                    'settings.',
                )}
              </li>
            </Suggestions>
          </Detail>
        )}
        <Detail>
          {t(
            'starcraft.graphicsDeviceLost.report',
            'If this keeps happening, send a bug report. It includes logs that help us look into it.',
          )}
        </Detail>
      </Content>
    </StyledDialog>
  )
}
