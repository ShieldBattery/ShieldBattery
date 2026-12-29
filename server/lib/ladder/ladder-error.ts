import { assertUnreachable } from '../../../common/assert-unreachable'
import { LadderErrorCode } from '../../../common/ladder/ladder'
import { CodedError, makeErrorConverterMiddleware } from '../errors/coded-error'
import { asHttpError } from '../errors/error-with-payload'

export class LadderApiError extends CodedError<LadderErrorCode> {}

export const convertLadderApiErrors = makeErrorConverterMiddleware(err => {
  if (!(err instanceof LadderApiError)) {
    throw err
  }

  switch (err.code) {
    case LadderErrorCode.NotFound:
      throw asHttpError(404, err)
    case LadderErrorCode.OnlyAllowedOnSelf:
    case LadderErrorCode.NotAllowedOnSelf:
      throw asHttpError(403, err)

    default:
      assertUnreachable(err.code)
  }
})
