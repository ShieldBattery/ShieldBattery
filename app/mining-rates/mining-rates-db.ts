import type { Database as SqliteDatabase, Statement } from 'better-sqlite3'
// The win32-x64 subpath pins the N-API prebuild the app ships (see `replay-db.ts`).
import Database from 'better-sqlite3/win32-x64'
import { RaceMining } from '../../common/mining-rates'
import { AssignedRaceChar } from '../../common/races'

const SCHEMA_VERSION = 1

/**
 * Keeps what was measured of bases, by base key and race. This is not a cache of anything on the PC
 * that is quick to read again, so it lives in a file of its own rather than in the map index.
 */
export class MiningRatesDb {
  private readonly db: SqliteDatabase
  private readonly findStmt: Statement
  private readonly saveStmt: Statement

  /**
   * @param resultsVersion the version of what the engine measures. Results of another version are
   *   not found, and are replaced once the base is measured again.
   */
  constructor(
    dbPath: string,
    private readonly resultsVersion: number,
  ) {
    this.db = new Database(dbPath)
    try {
      this.db.pragma('journal_mode = WAL')
      this.migrate()
      this.findStmt = this.db.prepare(
        'SELECT race, rates FROM mining_rates WHERE base_key = ? AND results_version = ?',
      )
      this.saveStmt = this.db.prepare(`
        INSERT INTO mining_rates (base_key, race, results_version, rates) VALUES (?, ?, ?, ?)
        ON CONFLICT (base_key, race) DO UPDATE SET
          results_version = excluded.results_version, rates = excluded.rates
      `)
    } catch (err) {
      // Closed before rethrowing so the caller can delete the file, which Windows keeps locked
      // while it's open.
      this.db.close()
      throw err
    }
  }

  private migrate(): void {
    const version = Number(this.db.pragma('user_version', { simple: true }))
    if (version === SCHEMA_VERSION) {
      return
    }
    this.db.exec(`
      DROP TABLE IF EXISTS mining_rates;
      CREATE TABLE mining_rates (
        base_key TEXT NOT NULL,
        race TEXT NOT NULL,
        results_version INTEGER NOT NULL,
        -- A \`RaceMining\` as JSON
        rates TEXT NOT NULL,
        PRIMARY KEY (base_key, race)
      ) WITHOUT ROWID;
    `)
    this.db.pragma(`user_version = ${SCHEMA_VERSION}`)
  }

  /** What was measured of a base, by race. */
  find(baseKey: string): Partial<Record<AssignedRaceChar, RaceMining>> {
    const rows = this.findStmt.all(baseKey, this.resultsVersion) as Array<{
      race: AssignedRaceChar
      rates: string
    }>
    return Object.fromEntries(rows.map(row => [row.race, JSON.parse(row.rates) as RaceMining]))
  }

  save(baseKey: string, race: AssignedRaceChar, rates: RaceMining): void {
    this.saveStmt.run(baseKey, race, this.resultsVersion, JSON.stringify(rates))
  }
}
