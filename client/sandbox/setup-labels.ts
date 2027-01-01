import { TFunction } from 'i18next'
import { SandboxCheat } from '../../common/sandbox/sandbox-cheats'
import { ResourceChoice } from './remembered-setup'

export function cheatLabel(cheat: SandboxCheat, t: TFunction) {
  switch (cheat) {
    case 'revealMap':
      return t('sandbox.page.cheat.revealMap', 'Map revealed')
    case 'invincible':
      return t('sandbox.page.cheat.invincible', 'Invincible units')
    case 'fastBuild':
      return t('sandbox.page.cheat.fastBuild', 'Fast build')
    case 'noSupplyLimit':
      return t('sandbox.page.cheat.noSupplyLimit', 'No supply limit')
    case 'noTechRequirements':
      return t('sandbox.page.cheat.noTechRequirements', 'No tech requirements')
    case 'unlimitedEnergy':
      return t('sandbox.page.cheat.unlimitedEnergy', 'Unlimited energy')
    default:
      return cheat satisfies never
  }
}

export function resourcesLabel(resources: ResourceChoice, t: TFunction) {
  switch (resources) {
    case undefined:
      return t('sandbox.page.resourcesNormal', 'Normal')
    case 10_000:
      return t('sandbox.page.resources10k', '10,000')
    case 100_000:
      return t('sandbox.page.resources100k', '100,000')
    default:
      return resources satisfies never
  }
}
