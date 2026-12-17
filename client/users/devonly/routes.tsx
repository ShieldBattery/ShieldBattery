import { Link, Route, Switch } from 'wouter'
import { BanFormTest } from './ban-form-test'
import { PunishmentContextTest } from './punishment-context-test'
import { StaffActionsTest } from './staff-actions-test'
import { StatsPageTest } from './stats-page-test'
import { SupporterBadgeTest } from './supporter-badge-test'
import { UsernameFieldTest } from './username-field-test'

export function DevUsers() {
  return (
    <Switch>
      <Route path='/dev/users/stats' component={StatsPageTest} />
      <Route path='/dev/users/ban-form' component={BanFormTest} />
      <Route path='/dev/users/punishment-context' component={PunishmentContextTest} />
      <Route path='/dev/users/staff-actions' component={StaffActionsTest} />
      <Route path='/dev/users/username-field' component={UsernameFieldTest} />
      <Route path='/dev/users/supporter-badge' component={SupporterBadgeTest} />
      <Route>
        <ul>
          <li>
            <Link href='/dev/users/stats'>Stats page</Link>
          </li>
          <li>
            <Link href='/dev/users/ban-form'>Ban form</Link>
          </li>
          <li>
            <Link href='/dev/users/punishment-context'>Punishment context</Link>
          </li>
          <li>
            <Link href='/dev/users/staff-actions'>Staff actions</Link>
          </li>
          <li>
            <Link href='/dev/users/username-field'>Username field</Link>
          </li>
          <li>
            <Link href='/dev/users/supporter-badge'>Supporter badge</Link>
          </li>
        </ul>
      </Route>
    </Switch>
  )
}
