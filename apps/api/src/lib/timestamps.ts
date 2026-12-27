import type { DatabaseDriver } from '../config.js'

// Timestamp columns store as INTEGER ms epochs on libsql and TIMESTAMPTZ on
// postgres, so the runtime row shape diverges per driver. Read paths normalize
// via `toDate`; writes go through `toDbTimestamp`. Never insert or compare a
// raw timestamp.
export type DbTimestamp = number | Date

export const toDate = (v: DbTimestamp): Date => (v instanceof Date ? v : new Date(Number(v)))

export const toDbTimestamp = (driver: DatabaseDriver, ms: number): DbTimestamp =>
  driver === 'postgres' ? new Date(ms) : ms
