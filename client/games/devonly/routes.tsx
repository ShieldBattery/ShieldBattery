import { Link, Route, Switch } from 'wouter'
import { GameTimeTest } from './game-time-test'
import { PunishDialogTest } from './punish-dialog-test'
import {
  RefundFromReportTest,
  RefundFromResultsTest,
  RefundTeamGameTest,
} from './refund-game-points-test'
import { ResultsRosterTest } from './results-roster-test'
import { ResultsStatBarsTest } from './results-stat-bars-test'

export function DevGames() {
  return (
    <Switch>
      <Route path='/dev/games/refund-results' component={RefundFromResultsTest} />
      <Route path='/dev/games/refund-team' component={RefundTeamGameTest} />
      <Route path='/dev/games/refund-report' component={RefundFromReportTest} />
      <Route path='/dev/games/punish-report' component={PunishDialogTest} />
      <Route path='/dev/games/game-time' component={GameTimeTest} />
      <Route path='/dev/games/results-roster/:scenario?' component={ResultsRosterTest} />
      <Route path='/dev/games/results-stat-bars/:scenario?' component={ResultsStatBarsTest} />
      <Route>
        <ul>
          <li>
            <Link href='/dev/games/game-time'>Game time and length</Link>
          </li>
          <li>
            <Link href='/dev/games/results-roster'>Results page roster</Link>
          </li>
          <li>
            <Link href='/dev/games/results-stat-bars'>Results page stat bars</Link>
          </li>
          <li>
            <Link href='/dev/games/refund-results'>Refund points (from a game's results)</Link>
          </li>
          <li>
            <Link href='/dev/games/refund-team'>Refund points (team game)</Link>
          </li>
          <li>
            <Link href='/dev/games/refund-report'>Refund points (from a report)</Link>
          </li>
          <li>
            <Link href='/dev/games/punish-report'>Punish from report dialog</Link>
          </li>
        </ul>
      </Route>
    </Switch>
  )
}
