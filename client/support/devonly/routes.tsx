import { DevSection } from '../../debug/dev-section'
import { FundingGoalsAdminTest } from './funding-goals-admin-test'
import { FundingGoalsTest } from './funding-goals-test'
import { SupportCardTest } from './support-card-test'

export function DevSupport() {
  return (
    <DevSection
      baseUrl='/dev/support'
      routes={[
        ['Support card', 'card', SupportCardTest],
        ['Funding goals', 'funding-goals', FundingGoalsTest],
        ['Funding goals admin', 'funding-goals-admin', FundingGoalsAdminTest],
      ]}
    />
  )
}
