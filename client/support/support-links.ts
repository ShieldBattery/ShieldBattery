import GithubIcon from '../icons/brands/github.svg?react'
import KofiIcon from '../icons/brands/kofi-color.svg?react'
import PatreonIcon from '../icons/brands/patreon.svg?react'

/** Services other than the Support page's own checkout that people can support ShieldBattery on. */
export const OTHER_SUPPORT_LINKS = [
  { name: 'GitHub Sponsors', url: 'https://github.com/sponsors/ShieldBattery', Icon: GithubIcon },
  { name: 'Patreon', url: 'https://patreon.com/tec27', Icon: PatreonIcon },
  { name: 'Ko-fi', url: 'https://ko-fi.com/tec27', Icon: KofiIcon },
] as const
