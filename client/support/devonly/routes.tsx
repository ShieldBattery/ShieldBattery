import { DevSection } from '../../debug/dev-section'
import { SupportCardTest } from './support-card-test'

export function DevSupport() {
  return <DevSection baseUrl='/dev/support' routes={[['Support card', 'card', SupportCardTest]]} />
}
