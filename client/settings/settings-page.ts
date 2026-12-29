export enum UserSettingsPage {
  Account = 'UserAccount',
  Social = 'UserSocial',
  Notifications = 'UserNotifications',
  Chat = 'UserChat',
  Connections = 'UserConnections',
  Language = 'UserLanguage',
}

export enum AppSettingsPage {
  Sound = 'AppSound',
  Replays = 'AppReplays',
  Maps = 'AppMaps',
  System = 'AppSystem',
}

export enum GameSettingsPage {
  StarCraft = 'GameStarCraft',
  Input = 'GameInput',
  Hotkeys = 'GameHotkeys',
  Sound = 'GameSound',
  Video = 'GameVideo',
  Gameplay = 'GameGameplay',
  Network = 'GameNetwork',
  Defaults = 'GameDefaults',
  BattleNet = 'GameBattleNet',
}

export type SettingsPage = UserSettingsPage | AppSettingsPage | GameSettingsPage

export const ALL_SETTINGS_PAGES: ReadonlyArray<SettingsPage> = [
  ...Object.values(UserSettingsPage),
  ...Object.values(AppSettingsPage),
  ...Object.values(GameSettingsPage),
]
