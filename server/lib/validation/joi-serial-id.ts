import Joi from 'joi'

/** The largest value a Postgres `integer` column holds, which is what serial IDs are stored in. */
export const MAX_SERIAL_ID = 2147483647

/**
 * The ID of a row keyed by a Postgres serial: a whole number from 1 up to what an `integer` column
 * holds. Nothing else can name a row, and a value outside of that fails inside the query it is
 * handed to instead of being refused as a bad request.
 */
export const joiSerialId = () => Joi.number().integer().min(1).max(MAX_SERIAL_ID)
