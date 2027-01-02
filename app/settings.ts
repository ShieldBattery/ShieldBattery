import fs, { promises as fsPromises } from 'fs'
import debounce from 'lodash/debounce'
import { EventEmitter } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import { ConditionalKeys } from 'type-fest'
import swallowNonBuiltins from '../common/async/swallow-non-builtins'
import { timeoutPromise } from '../common/async/timeout-promise'
import { DEV_INDICATOR } from '../common/flags'
import {
  applyScrHotkeySettings,
  parseScrHotkeySettings,
  resolveScrHotkeys,
  SCR_HOTKEYS_SETTING,
  ScrHotkeyKeys,
} from '../common/hotkeys/scr-hotkeys'
import {
  Announcer,
  ConsoleSkin,
  SCR_GAMMA_DEFAULT,
  SCR_GAMMA_MAX,
  SCR_GAMMA_MIN,
} from '../common/settings/blizz-settings'
import { DEFAULT_LOCAL_SETTINGS } from '../common/settings/default-settings'
import {
  BlizzardScrSettings,
  BlizzardScrSettingsCopy,
  FfaColorPreset,
  GameDefaultsPreset,
  LocalSettings,
  ScrSettings,
  StartingFog,
} from '../common/settings/local-settings'
import {
  cloneCustomTeamColors,
  DEFAULT_FFA_COLORS,
  neutralColorForCustomFfaColors,
  neutralColorForCustomTeamColors,
} from '../common/settings/team-colors'
import { findInstallPath } from './find-install-path'
import { pickValidScrSettings } from './game/in-game-settings'
import log from './logger'
import { applyLaunchOverrides, dropLaunchOverriddenSettings } from './scr-launch-overrides'

const VERSION = 34
const SCR_VERSION = 8

/**
 * The `ffaColorPreset` value of the removed `Classic` preset. Settings files written before version
 * 21 can still hold it, so the migrations below name it explicitly rather than going through
 * {@link FfaColorPreset}, which no longer has a member for it.
 */
const REMOVED_CLASSIC_FFA_PRESET = 'classic'

async function findStarcraftPath() {
  let starcraftPath = await findInstallPath()
  if (!starcraftPath) {
    log.warning('No Starcraft path found in search, defaulting to standard install location')
    starcraftPath = process.env['ProgramFiles(x86)']
      ? `${process.env['ProgramFiles(x86)']}\\Starcraft`
      : `${process.env.ProgramFiles}\\Starcraft`
  }

  return starcraftPath
}

function jsonify(settings: unknown) {
  return JSON.stringify(settings, null, 2)
}

type SettingsEvents<T> = {
  change: [settings: Readonly<Partial<T>>]
}

// A general class that the local settings and SC:R settings can both use to handle their respective
// logic.
abstract class SettingsManager<T> extends EventEmitter<SettingsEvents<T>> {
  protected abstract settings: Partial<T>
  protected initialized: Promise<void>
  protected settingsDirty = false

  constructor(
    private settingsName: string,
    protected filepath: string,
    initializeFunc: () => Promise<void>,
  ) {
    super()

    this.initialized = initializeFunc.apply(this).catch(err => {
      log.error(`Error initializing the ${this.settingsName} settings file: ${err.stack ?? err}`)
    })
    this.initialized
      .then(() => {
        this.emitChange()
      })
      .catch(swallowNonBuiltins)
  }

  untilInitialized(): Promise<void> {
    return this.initialized
  }

  async get(): Promise<Partial<T>> {
    await this.initialized
    return this.settings
  }

  debouncedFileWrite = debounce(() => {
    if (this.settingsDirty) {
      this.settingsDirty = false
      fsPromises
        .writeFile(this.filepath, jsonify(this.settings), { encoding: 'utf8' })
        .catch(err => {
          this.settingsDirty = true
          log.error(`Error saving the ${this.settingsName} settings file: ${err.stack ?? err}`)
        })
    }
  }, 400)

  saveSettingsToDiskSync() {
    if (this.settingsDirty) {
      this.settingsDirty = false
      try {
        fs.writeFileSync(this.filepath, jsonify(this.settings), { encoding: 'utf8' })
      } catch (err: any) {
        this.settingsDirty = true
        log.error(`Error saving the ${this.settingsName} settings file: ${err.stack ?? err}`)
      }
    }
  }

  async merge(settings: Readonly<Partial<T>>): Promise<void> {
    await this.initialized
    const merged = { ...this.settings, ...settings }
    if (!isDeepStrictEqual(merged, this.settings)) {
      this.settings = merged
      this.emitChange()

      this.settingsDirty = true
      this.debouncedFileWrite()
    }
  }

  protected onFileChange(event: 'change' | 'rename'): void {
    if (event === 'change') {
      this.readFile().catch(err => {
        log.error(
          `Error reading/parsing the ${this.settingsName} settings file: ${err.stack ?? err}`,
        )
      })
    }
  }

  private async readFile(): Promise<void> {
    await this.initialized
    const contents = await fsPromises.readFile(this.filepath, { encoding: 'utf8' })
    const newData = JSON.parse(contents) as T
    if (!isDeepStrictEqual(newData, this.settings)) {
      this.settings = newData
      this.emitChange()
      log.verbose(
        `Got new ${this.settingsName} settings from file change: ${JSON.stringify(this.settings)}`,
      )
    }
  }

  private emitChange(): void {
    this.emit('change', this.settings)
  }
}

function migrateV1MouseSensitivity(oldSens: number | undefined) {
  if (oldSens === undefined) {
    return undefined
  }

  switch (oldSens) {
    case 0:
      return 0
    case 1:
      return 3
    case 2:
      return 5
    case 3:
      return 8
    case 4:
      return 10
    default:
      return 0
  }
}

export class LocalSettingsManager extends SettingsManager<LocalSettings> {
  protected settings!: Partial<LocalSettings>

  constructor(filepath: string) {
    const initializeFunc = async function (this: LocalSettingsManager) {
      try {
        this.settings = JSON.parse(await fsPromises.readFile(this.filepath, { encoding: 'utf8' }))
      } catch (err) {
        log.error('Error reading/parsing local settings file: ' + err + ', creating')
        try {
          await fsPromises.unlink(this.filepath)
        } catch (err) {
          // Ignored, probably just due to the file not existing
        }
      }

      if (!this.settings) {
        this.settings = await this.createDefaults()
        await fsPromises.writeFile(this.filepath, jsonify(this.settings), { encoding: 'utf8' })
      } else if (this.settings.version !== VERSION) {
        this.settings = await this.migrateOldSettings(this.settings)
        await fsPromises.writeFile(this.filepath, jsonify(this.settings), { encoding: 'utf8' })
      }

      fs.watch(this.filepath, event => this.onFileChange(event))
    }

    super('local', filepath, initializeFunc)
  }

  private async createDefaults(): Promise<LocalSettings> {
    return {
      ...DEFAULT_LOCAL_SETTINGS,
      customTeamColors: cloneCustomTeamColors(DEFAULT_LOCAL_SETTINGS.customTeamColors),
      customFfaColors: [...DEFAULT_LOCAL_SETTINGS.customFfaColors],
      gameWinSetSize: { ...DEFAULT_LOCAL_SETTINGS.gameWinSetSize },
      version: VERSION,
      starcraftPath: await findStarcraftPath(),
      winX: -1,
      winY: -1,
      winWidth: -1,
      winHeight: -1,
      winMaximized: false,
    }
  }

  override async get(): Promise<Partial<LocalSettings>> {
    const settings = await super.get()
    // Remove settings gated by flags, so that you don't have to start a dev client to reset them if
    // they were left on.
    if (!DEV_INDICATOR) {
      delete settings.visualizeNetworkStalls
      delete settings.disableHd
    }
    return settings
  }

  // TODO(tec27): Type the old settings files
  private async migrateOldSettings(settings: Partial<LocalSettings>) {
    const newSettings = { ...settings }
    if (!settings.starcraftPath) {
      log.verbose('Migrating old local settings, finding starcraft path')
      newSettings.starcraftPath = await findStarcraftPath()
    }
    if (!settings.version || settings.version < 2) {
      log.verbose('Found settings version 1, migrating to version 2')
      delete (newSettings as any).bwPort
      ;(newSettings as any).mouseSensitivity = migrateV1MouseSensitivity(
        (this.settings as any).mouseSensitivity,
      )
    }
    if (!settings.version || settings.version < 3) {
      log.verbose('Found settings version 2, migrating to version 3')
      newSettings.winX = -1
      newSettings.winY = -1
      newSettings.winWidth = -1
      newSettings.winHeight = -1
      newSettings.winMaximized = false
    }
    if (!settings.version || settings.version < 4) {
      log.verbose('Found settings version 3, migrating to version 4')
      delete (newSettings as any).renderer
    }
    if (!settings.version || settings.version < 5) {
      log.verbose('Found settings version 4, migrating to version 5')
      newSettings.masterVolume = 50
    }
    if (!settings.version || settings.version < 6) {
      log.verbose('Found settings version 5, migrating to version 6')
      newSettings.gameWinWidth = (settings as any).width
      newSettings.gameWinHeight = (settings as any).height

      delete (newSettings as any).width
      delete (newSettings as any).height
      delete (newSettings as any).displayMode
      delete (newSettings as any).maintainAspectRatio
      delete (newSettings as any).mouseSensitivity
    }

    if (!settings.version || settings.version < 7) {
      log.verbose('Found settings version 6, migrating to version 7')
      newSettings.runAppAtSystemStart = true
    }

    if (!settings.version || settings.version < 8) {
      log.verbose('Found settings version 7, migrating to version 8')
      newSettings.runAppAtSystemStartMinimized = false
    }

    // NOTE(tec27): Settings version 9 was reverted in 10, so there's no migration from 8 to 10
    if (settings.version === 9) {
      log.verbose('Found settings version 9, migrating to version 10')
      delete (newSettings as any).trustedDomains
    }

    if (!settings.version || settings.version < 11) {
      log.verbose('Found settings version 10, migrating to version 11')
      newSettings.quickOpenReplays = false
    }

    if (!settings.version || settings.version < 12) {
      log.verbose('Found settings version 11, migrating to version 12')
      newSettings.startingFog = StartingFog.ShowTerrainAndResources
    }

    if (!settings.version || settings.version < 13) {
      log.verbose('Found settings version 12, migrating to version 13')
      // NOTE(tec27): These settings still exist, but the tracking for them before this version
      // was not good, and tracked fullscreen positions as well, so we clear them out now that the
      // tracking is improved.
      delete newSettings.gameWinX
      delete newSettings.gameWinY
      delete newSettings.gameWinWidth
      delete newSettings.gameWinHeight
    }

    if (!settings.version || settings.version < 14) {
      log.verbose('Found settings version 13, migrating to version 14')
      newSettings.legacyCursorSizing = false
      newSettings.useCustomCursorSize = false
      newSettings.customCursorSize = 0.25
    }

    if (!settings.version || settings.version < 15) {
      log.verbose('Found settings version 14, migrating to version 15')
      newSettings.winX = -1
      newSettings.winY = -1
      newSettings.winWidth = -1
      newSettings.winHeight = -1
    }

    if (!settings.version || settings.version < 16) {
      log.verbose('Found settings version 15, migrating to version 16')
      // `colorPreset`'s only possible value was `legacyDiplomacy`, which the new defaults below
      // reproduce, so there's no old value to carry forward.
      delete (newSettings as any).colorPreset
      newSettings.teamColorPreset = DEFAULT_LOCAL_SETTINGS.teamColorPreset
      newSettings.ffaColorPreset = DEFAULT_LOCAL_SETTINGS.ffaColorPreset
      newSettings.teamColorUsage = DEFAULT_LOCAL_SETTINGS.teamColorUsage
      newSettings.shuffleColors = DEFAULT_LOCAL_SETTINGS.shuffleColors
      newSettings.customTeamColors = cloneCustomTeamColors(DEFAULT_LOCAL_SETTINGS.customTeamColors)
      newSettings.customFfaColors = [...DEFAULT_LOCAL_SETTINGS.customFfaColors]
      delete newSettings.ffaSelfColor
    }

    if (!settings.version || settings.version < 17) {
      log.verbose('Found settings version 16, migrating to version 17')
      // The Pastel FFA preset was removed; anyone who had it selected falls back to Classic (itself
      // removed later -- the version 21 migration below carries these users on to Custom).
      if ((settings.ffaColorPreset as string | undefined) === 'pastel') {
        newSettings.ffaColorPreset = REMOVED_CLASSIC_FFA_PRESET as FfaColorPreset
      }
    }

    if (!settings.version || settings.version < 18) {
      log.verbose('Found settings version 17, migrating to version 18')
      // Builds before this version wrote an empty array to mean "use the default replay folder",
      // so it must not be read as "index nothing" now that an empty array is a durable user
      // choice. Dropping the key falls back to the default folder.
      const { replayLibraryFolders } = newSettings
      if (Array.isArray(replayLibraryFolders) && replayLibraryFolders.length === 0) {
        delete newSettings.replayLibraryFolders
      }
    }

    if (!settings.version || settings.version < 19) {
      log.verbose('Found settings version 18, migrating to version 19')
      newSettings.grabPanSensitivityOn = DEFAULT_LOCAL_SETTINGS.grabPanSensitivityOn
      newSettings.grabPanSensitivity = DEFAULT_LOCAL_SETTINGS.grabPanSensitivity
    }

    if (!settings.version || settings.version < 20) {
      log.verbose('Found settings version 19, migrating to version 20')
      // The 64-bit client is the default now. The old dev-only 64-bit opt-in flag is dropped
      // rather than carried over, so every install starts on the 64-bit path.
      delete (newSettings as any).launch64Bit
      newSettings.launch32Bit = DEFAULT_LOCAL_SETTINGS.launch32Bit
    }

    if (!settings.version || settings.version < 21) {
      log.verbose('Found settings version 20, migrating to version 21')
      // The Classic FFA preset was removed. Move anyone who had it selected onto Custom seeded with
      // Classic's colors, so the colors they actually play with don't change. This overwrites their
      // stored `customFfaColors`, but that pool wasn't in use while Classic was selected, and
      // silently recoloring their games would be the worse trade.
      //
      // Reads `newSettings` rather than `settings` so it also catches the Pastel -> Classic hop the
      // version 17 migration above may have just made.
      if ((newSettings.ffaColorPreset as string | undefined) === REMOVED_CLASSIC_FFA_PRESET) {
        newSettings.ffaColorPreset = FfaColorPreset.Custom
        newSettings.customFfaColors = [...DEFAULT_FFA_COLORS]
      }
    }

    if (!settings.version || settings.version < 22) {
      log.verbose('Found settings version 21, migrating to version 22')
      newSettings.grabPanInverted = DEFAULT_LOCAL_SETTINGS.grabPanInverted
    }

    if (!settings.version || settings.version < 23) {
      log.verbose('Found settings version 22, migrating to version 23')
      // Installs that predate the game defaults preset have been running on the recommended
      // defaults all along, so they keep them rather than being prompted to choose.
      newSettings.gameDefaultsPreset = GameDefaultsPreset.Recommended
    }

    if (!settings.version || settings.version < 24) {
      log.verbose('Found settings version 23, migrating to version 24')
      newSettings.gameWinPlacement = DEFAULT_LOCAL_SETTINGS.gameWinPlacement
      newSettings.gameWinSetSize = { ...DEFAULT_LOCAL_SETTINGS.gameWinSetSize }
    }

    if (!settings.version || settings.version < 25) {
      log.verbose('Found settings version 24, migrating to version 25')
      newSettings.rollbackTarget = DEFAULT_LOCAL_SETTINGS.rollbackTarget
    }

    if (!settings.version || settings.version < 26) {
      log.verbose('Found settings version 25, migrating to version 26')
      newSettings.emulateTurnRate24Delay = DEFAULT_LOCAL_SETTINGS.emulateTurnRate24Delay
    }

    if (!settings.version || settings.version < 27) {
      log.verbose('Found settings version 26, migrating to version 27')
      newSettings.keepReplaysAlongsideGames = DEFAULT_LOCAL_SETTINGS.keepReplaysAlongsideGames
    }

    if (!settings.version || settings.version < 28) {
      log.verbose('Found settings version 27, migrating to version 28')
      newSettings.framePacing = DEFAULT_LOCAL_SETTINGS.framePacing
    }

    if (!settings.version || settings.version < 29) {
      log.verbose('Found settings version 28, migrating to version 29')
      // Custom schemes gained a neutral-unit color. A scheme still identical to the built-in preset
      // it was copied from takes that preset's neutral; anything else gets the usual default.
      const { customTeamColors, customFfaColors } = newSettings
      if (customTeamColors && customTeamColors.neutral === undefined) {
        newSettings.customTeamColors = {
          ...customTeamColors,
          neutral: neutralColorForCustomTeamColors(customTeamColors),
        }
      }
      if (newSettings.customFfaNeutralColor === undefined) {
        newSettings.customFfaNeutralColor = neutralColorForCustomFfaColors(
          customFfaColors ?? DEFAULT_LOCAL_SETTINGS.customFfaColors,
        )
      }
    }

    if (!settings.version || settings.version < 30) {
      log.verbose('Found settings version 29, migrating to version 30')
      newSettings.alwaysStartSd = DEFAULT_LOCAL_SETTINGS.alwaysStartSd
    }

    if (!settings.version || settings.version < 31) {
      log.verbose('Found settings version 30, migrating to version 31')
      newSettings.quitOnClose = DEFAULT_LOCAL_SETTINGS.quitOnClose
    }

    if (!settings.version || settings.version < 32) {
      log.verbose('Found settings version 31, migrating to version 32')
      newSettings.minimizeWhilePlaying = DEFAULT_LOCAL_SETTINGS.minimizeWhilePlaying
    }

    if (!settings.version || settings.version < 33) {
      log.verbose('Found settings version 32, migrating to version 33')
      newSettings.preferHighPerformanceGpu = DEFAULT_LOCAL_SETTINGS.preferHighPerformanceGpu
    }

    if (!settings.version || settings.version < 34) {
      log.verbose('Found settings version 33, migrating to version 34')
      newSettings.launchThroughBattleNet = DEFAULT_LOCAL_SETTINGS.launchThroughBattleNet
    }

    newSettings.version = VERSION
    return newSettings
  }
}

/**
 * Mapping of setting names between SB and SC:R, where the names used in SB are the keys, and the
 * names used in SC:R are the values. Used for converting from SB -> SC:R settings (when saving). To
 * convert from SC:R -> SB settings (when fetching) use the inverse map below.
 */
export const sbToScrMapping: ReadonlyMap<Omit<keyof ScrSettings, 'version'>, string> = new Map([
  ['keyboardScrollSpeed', 'm_kscroll'],
  ['mouseScrollSpeed', 'm_mscroll'],
  ['mouseSensitivityOn', 'MouseUseSensitivity'],
  ['mouseSensitivity', 'MouseSensitivity'],
  ['mouseScalingOn', 'MouseScaling'],
  ['hardwareCursorOn', 'MouseHardwareCursor'],
  ['mouseConfineOn', 'MouseConfine'],
  ['musicOn', 'MusicEnabled'],
  ['musicVolume', 'music'],
  ['soundOn', 'SfxEnabled'],
  ['soundVolume', 'sfx'],
  ['unitSpeechOn', 'unitspeech'],
  ['unitAcknowledgementsOn', 'unitnoise'],
  ['backgroundSoundsOn', 'SoundInBackground'],
  ['buildingSoundsOn', 'bldgnoise'],
  ['gameSubtitlesOn', 'trigtext'],
  ['cinematicSubtitlesOn', 'cinematicSubtitlesEnabled'],
  ['originalVoiceOversOn', 'originalUnitVO'],
  ['displayMode', 'WindowMode'],
  ['gamma', 'Gamma'],
  ['fpsLimitOn', 'FPSLimitEnabled'],
  ['fpsLimit', 'FPSLimit'],
  ['sdGraphicsFilter', 'SDFilterMode'],
  ['vsyncOn', 'VSync'],
  ['hdGraphicsOn', 'HDPreferences'],
  ['environmentEffectsOn', 'ShowFoliage'],
  ['realTimeLightingOn', 'RealtimeLightingEnabled'],
  ['smoothUnitTurningOn', 'UseHDRotation'],
  ['shadowStackingOn', 'ShadowStacking'],
  ['pillarboxOn', 'OriginalAspectRatio'],
  ['gameTimerOn', 'GameTimer'],
  ['colorCyclingOn', 'ColorCycle'],
  ['unitPortraits', 'UnitPortraits'],
  ['minimapPosition', 'consoleSplit'],
  ['apmDisplayOn', 'apm_Showing'],
  ['apmAlertOn', 'apm_AlertUser'],
  ['apmAlertValue', 'apm_AlertValue'],
  ['apmAlertColorOn', 'apm_AlertUseColor'],
  ['apmAlertSoundOn', 'apm_AlertUseSound'],
  ['consoleSkin', 'selectedConsole'],
  ['selectedSkin', 'selectedSkin'],
  ['showBonusSkins', 'skinsEnabled'],
  ['selectedAnnouncer', 'selectedAnnouncer'],
  ['showFps', 'ShowFPS'],
  ['showTurnRate', 'ShowTurnRate'],
])

export const scrToSbMapping: ReadonlyMap<string, Omit<keyof ScrSettings, 'version'>> = new Map(
  Array.from(sbToScrMapping.entries(), ([key, value]) => [value, key]),
)

export function fromBlizzardToSb(blizzardSettings: Record<string, any>): Partial<ScrSettings> {
  const settings = Object.entries(blizzardSettings).reduce((acc, [name, value]) => {
    const sbKeyName = scrToSbMapping.get(name)

    if (sbKeyName) {
      ;(acc as any)[sbKeyName as any] = value
    }

    return acc
  }, {} as Partial<ScrSettings>)
  // Every command's key is in one string, of which only the non-default ones are kept, so hotkeys
  // don't map one-to-one like the rest. A file without that string has no hotkeys of its own to
  // give, like any other setting it's missing.
  if (Object.hasOwn(blizzardSettings, SCR_HOTKEYS_SETTING)) {
    settings.customHotkeys = parseScrHotkeySettings(blizzardSettings)
  }
  return settings
}

export function fromSbToBlizzard(sbSettings: Partial<ScrSettings>): Record<string, any> {
  return Object.entries(sbSettings).reduce(
    (acc, [name, value]) => {
      const scrKeyName = sbToScrMapping.get(name)

      if (scrKeyName) {
        acc[scrKeyName] = value
      }

      return acc
    },
    {} as Record<string, any>,
  )
}

/**
 * How many times a read of Battle.net's settings file is tried. The file often lives in a synced
 * folder (OneDrive), which holds it locked or half-written for moments at a time.
 */
const BLIZZARD_READ_ATTEMPTS = 4
const BLIZZARD_READ_RETRY_DELAY_MS = 250

/**
 * The settings in Battle.net's settings file that ShieldBattery keeps a copy of, as the app stores
 * them, leaving out values it couldn't have chosen itself.
 */
function scrSettingsFromBlizzard(
  blizzardSettings: Record<string, unknown>,
): Partial<Omit<ScrSettings, 'version'>> {
  const settings = fromBlizzardToSb(blizzardSettings)
  if (settings.gamma !== undefined) {
    settings.gamma = normalizeGamma(settings.gamma)
  }
  nameUnsetConsoleSkin(settings)
  const rejected: string[] = []
  const valid = pickValidScrSettings(settings, rejected)
  if (rejected.length > 0) {
    log.warning(
      `Ignoring Battle.net settings with unusable values: ${describeSettings(rejected, settings)}`,
    )
  }
  return valid
}

/**
 * Whether `settings` holds the console skin the way SC:R stores one nobody has picked: an empty
 * string. The game draws the default console for it, and writes it back in place of a skin the
 * account can't use. Its options screen writes the id `Default` when the default console is picked.
 */
function hasUnsetConsoleSkin(settings: Partial<ScrSettings>): boolean {
  return (settings.consoleSkin as string | undefined) === ''
}

/**
 * Gives a console skin that SC:R left unset the default console's id.
 *
 * @returns whether `settings` was changed
 */
function nameUnsetConsoleSkin(settings: Partial<ScrSettings>): boolean {
  if (!hasUnsetConsoleSkin(settings)) {
    return false
  }
  settings.consoleSkin = ConsoleSkin.Default
  return true
}

/** Lists the settings named by `keys` with the values `settings` has for them, for a log line. */
function describeSettings(keys: ReadonlyArray<string>, settings: Record<string, unknown>): string {
  return keys
    .map(key => `${key}=${(JSON.stringify(settings[key]) ?? 'undefined').slice(0, 40)}`)
    .join(', ')
}

function normalizeGamma(value: unknown): number {
  const gamma = Number(value)
  if (!Number.isFinite(gamma)) {
    return SCR_GAMMA_DEFAULT
  }

  return Math.max(SCR_GAMMA_MIN, Math.min(SCR_GAMMA_MAX, Math.round(gamma)))
}

export class ScrSettingsManager extends SettingsManager<ScrSettings> {
  protected settings!: Partial<ScrSettings>
  private blizzardFilepath: string
  private blizzardSettings!: Record<string, any>
  /**
   * Settings changed since the game settings file was last written, by a running game's options
   * screen or by the app. SC:R doesn't write its settings file when a game ends, so the file read
   * back after the last game holds what the games launched with; these are applied over it so no
   * change made while a game ran is undone by that read.
   */
  private changedSinceGameFileWritten: Partial<ScrSettings> = {}

  /**
   * Creates a new ScrSettings.
   *
   * @param filepath the path to store the settings file that gets updated by our settings dialog
   * @param blizzardFilepath the path to the game's normal settings file, which we overlay our
   *   settings on top of.
   * @param gameFilepath the path to the file that the game should load instead of the normal
   *   settings file, which we write out during game launches.
   */
  constructor(
    filepath: string,
    blizzardFilepath: string,
    readonly gameFilepath: string,
  ) {
    const initializeFunc = async function (this: ScrSettingsManager) {
      try {
        this.settings = JSON.parse(await fsPromises.readFile(this.filepath, { encoding: 'utf8' }))
      } catch (err) {
        log.error('Error reading/parsing SCR settings file: ' + err + ', creating')
        try {
          await fsPromises.unlink(this.filepath)
        } catch (err) {
          // Ignored, probably just due to the file not existing
        }
      }

      try {
        const contents = await fsPromises.readFile(this.blizzardFilepath, { encoding: 'utf8' })
        this.blizzardSettings = JSON.parse(contents)
        log.debug('Blizzard settings file loaded successfully')
        // We only attach the watcher if the above doesn't throw, which means the settings exist.
        // TODO(tec27): We should probably be watching the directory if we can't watch the file
        // itself (or create the file empty ourselves?) so that we can monitor any changes SC:R
        // might make to it if launched after SB runs
        fs.watch(this.blizzardFilepath, event => this.onBlizzardFileChange(event))
      } catch (err) {
        log.error(
          'Error reading/parsing the Blizzard settings file: ' + ((err as any).stack ?? err),
        )
        this.blizzardSettings = {}
      }

      let needsWrite = false
      if (!this.settings) {
        this.settings = await this.createDefaults()
        needsWrite = true
      } else if (this.settings.version !== SCR_VERSION) {
        this.settings = this.migrateOldSettings(this.settings)
        needsWrite = true
      }
      // Defaults and migrations copy Battle.net's settings file without checking its values, and
      // files written that way can hold values the app can't show or choose (e.g. an empty
      // announcer). Dropped settings fall back to Battle.net's value at launch, like unset ones.
      const { version, ...stored } = this.settings
      const consoleSkinNamed = nameUnsetConsoleSkin(stored)
      const rejected: string[] = []
      const usable = pickValidScrSettings(stored, rejected)
      if (rejected.length > 0) {
        log.warning(
          `Dropping SC:R settings with unusable values: ${describeSettings(rejected, stored)}`,
        )
      }
      if (consoleSkinNamed || rejected.length > 0) {
        this.settings = { version, ...usable }
        needsWrite = true
      }
      if (needsWrite) {
        await fsPromises.writeFile(this.filepath, jsonify(this.settings), { encoding: 'utf8' })
      }

      fs.watch(this.filepath, event => this.onFileChange(event))
    }

    super('SCR', filepath, initializeFunc)
    log.debug(`Blizzard settings path: ${blizzardFilepath}`)
    this.blizzardFilepath = blizzardFilepath
  }

  private async createDefaults() {
    // NOTE(tec27): This is always called *after* we initialize scrSettings the first time. If the
    // `initialize` function above gets rearranged that may no longer be true  (so don't do that :))
    const blizzSettings = fromBlizzardToSb(this.blizzardSettings)
    return {
      version: SCR_VERSION,
      ...blizzSettings,
      gamma: normalizeGamma(blizzSettings.gamma),
    }
  }

  private migrateOldSettings(settings: Partial<ScrSettings>) {
    const newSettings = { ...settings }
    if (!newSettings.version || newSettings.version < 2) {
      // Fix integer settings to not be negative
      const intSettings: Array<ConditionalKeys<ScrSettings, number>> = [
        'keyboardScrollSpeed',
        'mouseScrollSpeed',
        'mouseSensitivity',
        'musicVolume',
        'soundVolume',
        'displayMode',
        'fpsLimit',
        'sdGraphicsFilter',
        'unitPortraits',
        'apmAlertValue',
      ]
      for (const setting of intSettings) {
        const oldSetting = newSettings[setting]
        if (oldSetting !== undefined && oldSetting < 0) {
          newSettings[setting] = 0
        }
      }
      newSettings.version = 2
    }
    if (newSettings.version < 3) {
      // Add settings related to skins (console and ingame), defaulting to whatever people have in
      // their Blizzard file

      // NOTE(tec27): Like `createDefaults` above, this is always called *after* scrSettings has
      // been loaded
      const blizzSettings = fromBlizzardToSb(this.blizzardSettings)
      newSettings.consoleSkin = blizzSettings.consoleSkin
      newSettings.selectedSkin = blizzSettings.selectedSkin
      newSettings.showBonusSkins = blizzSettings.showBonusSkins
      newSettings.version = 3
    }
    if (newSettings.version < 4) {
      // Address previous issues with vsyncOn setting. If not n range, we just reset it to the
      // current blizz setting (or off if the blizz setting is also bad)
      const vsyncOnAsNumber = Number(newSettings.vsyncOn)
      if (vsyncOnAsNumber !== 0 && vsyncOnAsNumber !== 1) {
        const blizzAsNumber = Number(fromBlizzardToSb(this.blizzardSettings).vsyncOn)
        if (blizzAsNumber !== 0 && blizzAsNumber !== 1) {
          newSettings.vsyncOn = 0
        } else {
          newSettings.vsyncOn = blizzAsNumber
        }
      } else {
        newSettings.vsyncOn = vsyncOnAsNumber
      }

      newSettings.version = 4
    }
    if (newSettings.version < 5) {
      // Add new settings that we didn't have before

      // NOTE(tec27): Like `createDefaults` above, this is always called *after* scrSettings has
      // been loaded
      const blizzSettings = fromBlizzardToSb(this.blizzardSettings)
      newSettings.selectedAnnouncer = blizzSettings.selectedAnnouncer
      newSettings.showFps = blizzSettings.showFps
      newSettings.showTurnRate = blizzSettings.showTurnRate
      newSettings.version = 5
    }
    if (newSettings.version < 6) {
      const blizzSettings = fromBlizzardToSb(this.blizzardSettings)
      newSettings.gamma = normalizeGamma(blizzSettings.gamma)
      newSettings.version = 6
    }
    if (newSettings.version < 7) {
      // The game's id for the Hey Jini announcer pack is `HeyJini`; `Jini` is not an id it accepts.
      if ((newSettings.selectedAnnouncer as string | undefined) === 'Jini') {
        newSettings.selectedAnnouncer = Announcer.Jini
      }
      newSettings.version = 7
    }
    if (newSettings.version < 8) {
      // Start from the keys the player set up in SC:R's own editor. Left unset where Battle.net's
      // file has none or couldn't be read, so launches keep passing its hotkeys through.
      newSettings.customHotkeys = fromBlizzardToSb(this.blizzardSettings).customHotkeys
      newSettings.version = 8
    }

    newSettings.version = SCR_VERSION
    return newSettings
  }

  /** Returns the key of every command, as a launched game has them. */
  async getHotkeys(): Promise<ScrHotkeyKeys> {
    await this.initialized
    return resolveScrHotkeys(
      this.settings.customHotkeys ?? parseScrHotkeySettings(this.blizzardSettings),
    )
  }

  private onBlizzardFileChange(event: 'change' | 'rename') {
    if (event === 'change') {
      this.readBlizzardFile().catch(err => {
        log.error('Error reading/parsing the Blizzard settings file: ' + (err.stack ?? err))
      })
    }
  }

  private async readBlizzardFile() {
    await this.initialized
    const contents = await fsPromises.readFile(this.blizzardFilepath, { encoding: 'utf8' })
    const newData = JSON.parse(contents)
    if (!isDeepStrictEqual(newData, this.blizzardSettings)) {
      this.blizzardSettings = newData
    }
  }

  /**
   * Writes out the current SC:R settings to our replacement file, which the game will redirect
   * reads/writes of CSettings.json to. Once the game completes, `syncWithGameSettingsFile` should
   * be called to update our settings with what was changed ingame.
   *
   * @param alwaysStartSd whether the game should start in SD graphics regardless of the saved HD
   *   graphics setting. The saved setting is left alone.
   */
  async writeGameSettingsFile(alwaysStartSd = false) {
    log.debug('Writing ScrSettings to game settings file')
    await this.initialized
    this.changedSinceGameFileWritten = {}
    const blizzardWithHotkeys = this.settings.customHotkeys
      ? applyScrHotkeySettings(this.blizzardSettings, this.settings.customHotkeys)
      : this.blizzardSettings
    const merged = applyLaunchOverrides(
      {
        ...blizzardWithHotkeys,
        ...fromSbToBlizzard(this.settings),
        /**
         * NOTE(tec27): Blizzard uses this to signal they should force Carbot on immediately after
         * purchasing. In cases where our settings file is corrupted in some way, the existence of
         * this setting can make the game launch with Carbot even though it's turned off in SB
         * settings. We add this back explicitly just in case (Carbot can still be enabled
         * directly, it just won't pick it regardless of setting).
         */
        forcedCarbot: true,
        // A game started through Battle.net is signed in online, and SC:R then posts Battle.net
        // friend presence changes (including the player's own) into the game's chat.
        FriendsPresenceNotificationsEnabled: false,
      },
      { alwaysStartSd },
    )
    const contents = jsonify(merged)
    await fsPromises.writeFile(this.gameFilepath, contents, { encoding: 'utf8' })
  }

  async syncWithGameSettingsFile() {
    log.debug('Syncing ScrSettings with game settings file')
    await this.initialized
    const contents = await fsPromises.readFile(this.gameFilepath, { encoding: 'utf8' })
    const newData = fromBlizzardToSb(JSON.parse(contents))
    // A launch can force HD graphics off in the file, and games launched with and without that can
    // run side by side and share it, so its value is never taken for the player's preference. Their
    // in-game changes arrive through `changedSinceGameFileWritten`.
    dropLaunchOverriddenSettings(newData)
    if (this.settings.hdGraphicsOn === undefined) {
      // With no preference saved, games launch with Battle.net's, as they do for any unset setting.
      const { hdGraphicsOn } = fromBlizzardToSb(this.blizzardSettings)
      if (hdGraphicsOn !== undefined) {
        newData.hdGraphicsOn = hdGraphicsOn
      }
    }
    if (newData.gamma !== undefined) {
      newData.gamma = normalizeGamma(newData.gamma)
    }
    if (hasUnsetConsoleSkin(newData)) {
      if (this.settings.consoleSkin === undefined) {
        nameUnsetConsoleSkin(newData)
      } else {
        // The game was given the player's console skin and didn't keep it, which it does for a
        // skin the account can't use. Their choice stays.
        delete newData.consoleSkin
      }
    }
    const rejected: string[] = []
    const usable = pickValidScrSettings(newData, rejected)
    if (rejected.length > 0) {
      log.warning(
        `Ignoring game settings with unusable values: ${describeSettings(rejected, newData)}`,
      )
    }
    const changed = this.changedSinceGameFileWritten
    this.changedSinceGameFileWritten = {}
    await super.merge({ ...usable, ...changed })
  }

  /** Applies changed settings, noting them so a running game's settings file can't undo them. */
  override async merge(settings: Readonly<Partial<ScrSettings>>): Promise<void> {
    this.changedSinceGameFileWritten = { ...this.changedSinceGameFileWritten, ...settings }
    await super.merge(settings)
  }

  /** Reads Battle.net's settings file as it is now. */
  async getBlizzardSettings(): Promise<BlizzardScrSettings> {
    await this.initialized
    const blizzardSettings = await this.readBlizzardFileWithRetries()
    return blizzardSettings
      ? { found: true, settings: scrSettingsFromBlizzard(blizzardSettings) }
      : { found: false }
  }

  /**
   * Replaces every setting Battle.net's settings file has a value for with that value, as the file
   * is now.
   */
  async copyFromBlizzard(): Promise<BlizzardScrSettingsCopy> {
    await this.initialized
    const blizzardSettings = await this.readBlizzardFileWithRetries()
    if (!blizzardSettings) {
      return { found: false }
    }
    const fromBlizzard = scrSettingsFromBlizzard(blizzardSettings)
    const changed = (Object.keys(fromBlizzard) as Array<keyof typeof fromBlizzard>).filter(
      key => !isDeepStrictEqual(fromBlizzard[key], this.settings[key]),
    )
    if (changed.length > 0) {
      log.info(
        'Copying Battle.net settings: ' +
          changed
            .map(
              key =>
                `${key} ${JSON.stringify(this.settings[key])} -> ${JSON.stringify(fromBlizzard[key])}`,
            )
            .join(', '),
      )
      await this.merge(Object.fromEntries(changed.map(key => [key, fromBlizzard[key]])))
    } else {
      log.info('Copying Battle.net settings: already the same')
    }
    return { found: true, changed }
  }

  /**
   * Reads Battle.net's settings file, keeping what it read as the base game settings files are
   * written over. Returns `undefined` if the file doesn't exist or can't be read.
   */
  private async readBlizzardFileWithRetries(): Promise<Record<string, unknown> | undefined> {
    for (let attempt = 1; ; attempt++) {
      try {
        const contents = await fsPromises.readFile(this.blizzardFilepath, { encoding: 'utf8' })
        const blizzardSettings = JSON.parse(contents)
        this.blizzardSettings = blizzardSettings
        return blizzardSettings
      } catch (err: any) {
        if (err?.code === 'ENOENT') {
          log.warning(`No Battle.net settings file at ${this.blizzardFilepath}`)
          return undefined
        }
        if (attempt >= BLIZZARD_READ_ATTEMPTS) {
          log.error(`Error reading/parsing the Blizzard settings file: ${err?.stack ?? err}`)
          return undefined
        }
      }
      await timeoutPromise(BLIZZARD_READ_RETRY_DELAY_MS)[0]
    }
  }
}
