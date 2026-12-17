import { PermissionName } from '../../../common/users/permissions'

/** The names staff see for each permission. */
export const PERMISSION_LABELS: Readonly<Record<PermissionName, string>> = {
  editPermissions: 'Edit permissions',
  debug: 'Debug',
  useDevelopmentClient: 'Use development clients',
  banUsers: 'Ban users',
  manageLeagues: 'Manage leagues',
  manageMaps: 'Manage maps',
  manageMapPools: 'Manage matchmaking map pools',
  manageMatchmaking: 'Manage matchmaking config',
  manageMatchmakingTimes: 'Manage matchmaking times',
  manageMatchmakingSeasons: 'Manage matchmaking seasons',
  massDeleteMaps: 'Mass delete maps',
  moderateChatChannels: 'Moderate chat channels',
  manageNews: 'Manage news',
  manageBugReports: 'Manage bug reports',
  manageGameReports: 'Manage game reports',
  manageRestrictedNames: 'Manage restricted names',
  manageSignupCodes: 'Manage signup codes',
  manageLiveStreams: 'Manage live streams',
  manageSupport: 'Manage support and funding goals',
}
