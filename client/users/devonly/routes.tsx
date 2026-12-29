import { Link, Route, Switch } from 'wouter'
import { BanFormTest } from './ban-form-test'
import { LadderVisibilityTest } from './ladder-visibility-test'
import { ProfilePartsTest } from './profile-parts-test'
import { PunishmentContextTest } from './punishment-context-test'
import { StaffActionsTest } from './staff-actions-test'
import { StatsPageTest } from './stats-page-test'
import { UsernameFieldTest } from './username-field-test'

export function DevUsers() {
  return (
    <Switch>
      <Route path='/dev/users/profile-parts' component={ProfilePartsTest} />
      <Route path='/dev/users/stats' component={StatsPageTest} />
      <Route path='/dev/users/ban-form' component={BanFormTest} />
      <Route path='/dev/users/punishment-context' component={PunishmentContextTest} />
      <Route path='/dev/users/staff-actions' component={StaffActionsTest} />
      <Route path='/dev/users/ladder-visibility' component={LadderVisibilityTest} />
      <Route path='/dev/users/username-field' component={UsernameFieldTest} />
      <Route>
        <ul>
          <li>
            <Link href='/dev/users/profile-parts'>Profile parts</Link>
          </li>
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
            <Link href='/dev/users/ladder-visibility'>Ladder visibility</Link>
          </li>
          <li>
            <Link href='/dev/users/username-field'>Username field</Link>
          </li>
        </ul>
      </Route>
    </Switch>
  )
}
