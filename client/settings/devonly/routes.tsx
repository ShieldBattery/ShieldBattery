import { Link, Route, Switch } from 'wouter'
import { GameDefaultsTest } from './game-defaults-test'
import { StarcraftSettingsTest } from './starcraft-settings-test'

export function DevSettings() {
  return (
    <Switch>
      <Route path='/dev/settings/game-defaults' component={GameDefaultsTest} />
      <Route path='/dev/settings/starcraft' component={StarcraftSettingsTest} />
      <Route>
        <ul>
          <li>
            <Link href='/dev/settings/game-defaults'>Game defaults</Link>
          </li>
          <li>
            <Link href='/dev/settings/starcraft'>StarCraft settings</Link>
          </li>
        </ul>
      </Route>
    </Switch>
  )
}
