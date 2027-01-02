import { Link, Route, Switch } from 'wouter'
import { FinalRanksPendingTest } from './final-ranks-pending-test'
import { SeasonStripTest } from './season-strip-test'
import { TableTest } from './table-test'

export function DevLadder() {
  return (
    <Switch>
      <Route path='/dev/ladder/final-ranks-pending' component={FinalRanksPendingTest} />
      <Route path='/dev/ladder/season-strip' component={SeasonStripTest} />
      <Route path='/dev/ladder/table' component={TableTest} />
      <Route>
        <ul>
          <li>
            <Link href='/dev/ladder/final-ranks-pending'>Final ranks pending</Link>
          </li>
          <li>
            <Link href='/dev/ladder/season-strip'>Season strip</Link>
          </li>
          <li>
            <Link href='/dev/ladder/table'>Table</Link>
          </li>
        </ul>
      </Route>
    </Switch>
  )
}
