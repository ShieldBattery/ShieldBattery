import { Forbidden } from 'http-errors'
import Koa from 'koa'

export default function (canonicalHost: string) {
  return async function checkOrigin(ctx: Koa.Context, next: Koa.Next) {
    // Only requests that may mutate state are checked. GET and HEAD are safe methods (HEAD reaches
    // the same handlers as GET, minus the body), so they're allowed cross-domain (CORS handles
    // content restriction). Everything else, including a bare OPTIONS, needs an allowed origin.
    if (ctx.method !== 'GET' && ctx.method !== 'HEAD') {
      const origin = ctx.get('Origin') || ''
      const allowed = origin.startsWith('shieldbattery://') || origin === canonicalHost

      if (!allowed) {
        throw new Forbidden('Invalid origin for this request')
      }
    }

    return next()
  }
}
