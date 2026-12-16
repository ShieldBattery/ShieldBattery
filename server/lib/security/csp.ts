import crypto from 'crypto'
import Koa from 'koa'
import { container } from 'tsyringe'
import {
  CSP_FRAME_SOURCES,
  CSP_THIRD_PARTY_SCRIPT_SOURCES,
} from '../../../common/content-security-policy'
import isDev from '../env/is-dev'
import { FileStoreType, PublicAssetsConfig } from '../files/public-assets-config'

const CSP_NONCE_VALUE = Symbol('cspNonceValue')

// Get the Content Security Policy nonce for a given Koa context. If a policy has not yet been
// attached, one will be generated and applied.
export function getCspNonce(ctx: Koa.Context): string {
  if ((ctx as any)[CSP_NONCE_VALUE]) {
    return (ctx as any)[CSP_NONCE_VALUE]
  }

  const publicAssetsConfig = container.resolve(PublicAssetsConfig)
  const isFileSystem = publicAssetsConfig.type === FileStoreType.FileSystem

  const nonce = crypto.randomBytes(16).toString('base64')
  // If hot-reloading is on, we have to allow eval so it can work
  const scriptEvalPolicy = isDev ? "'unsafe-eval'" : ''

  const cdnRule = !isFileSystem ? publicAssetsConfig.origin : ''

  const scriptSources = CSP_THIRD_PARTY_SCRIPT_SOURCES.join(' ')
  const frameSources = CSP_FRAME_SOURCES.join(' ')

  const policy =
    `script-src 'self' 'nonce-${nonce}' ${scriptEvalPolicy} ${cdnRule} ${scriptSources};` +
    `style-src 'self' 'nonce-${nonce}' ${cdnRule};` +
    `frame-src ${frameSources};` +
    `font-src 'self' ${cdnRule} ${isDev ? 'data:' : ''};` +
    "object-src 'none';" +
    "form-action 'none';"

  ctx.set('Content-Security-Policy', policy)
  ;(ctx as any)[CSP_NONCE_VALUE] = nonce
  return nonce
}
