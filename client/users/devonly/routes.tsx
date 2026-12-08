import { Link, Route, Switch } from 'wouter'
import { BanFormTest } from './ban-form-test'
import { PunishDialogTest } from './punish-dialog-test'
import { StatsPageTest } from './stats-page-test'
import { UsernameFieldTest } from './username-field-test'

export function DevUsers() {
  return (
    <Switch>
      <Route path='/dev/users/stats' component={StatsPageTest} />
      <Route path='/dev/users/ban-form' component={BanFormTest} />
      <Route path='/dev/users/punish-dialog' component={PunishDialogTest} />
      <Route path='/dev/users/username-field' component={UsernameFieldTest} />
      <Route>
        <ul>
          <li>
            <Link href='/dev/users/stats'>Stats page</Link>
          </li>
          <li>
            <Link href='/dev/users/ban-form'>Ban form</Link>
          </li>
          <li>
            <Link href='/dev/users/punish-dialog'>Punish from report dialog</Link>
          </li>
          <li>
            <Link href='/dev/users/username-field'>Username field</Link>
          </li>
        </ul>
      </Route>
    </Switch>
  )
}
