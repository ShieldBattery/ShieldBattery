import type { NydusClient, RouteInfo } from 'nydus-client'
import { FUNDING_GOALS_PATH, FundingGoalsEvent } from '../../common/support/funding-goals'
import { receiveFundingGoalsEvent } from './funding-goals-atoms'

export default function registerModule({ siteSocket }: { siteSocket: NydusClient }) {
  siteSocket.registerRoute(FUNDING_GOALS_PATH, (_route: RouteInfo, event: FundingGoalsEvent) => {
    receiveFundingGoalsEvent(event)
  })
}
