import { DEFAULT_MAX_FILE_SIZE_BYTES, FilesErrorCode } from '../../common/files'
import { MapServiceErrorCode } from '../../common/maps'
import { fetchJson } from '../network/fetch'
import { postFormWithProgress } from '../network/upload-with-progress'

function getExtension(filePath: string) {
  const index = filePath.lastIndexOf('.')
  if (index === -1) {
    return filePath.toLowerCase()
  } else {
    return filePath.slice(index + 1).toLowerCase()
  }
}

export class ClientSideUploadError extends Error {
  code: FilesErrorCode | MapServiceErrorCode

  constructor(code: FilesErrorCode | MapServiceErrorCode, message: string) {
    super(message)
    this.name = 'ClientSideUploadError'
    this.code = code
  }
}

/** A map file on this PC isn't where it was anymore. */
export class LocalMapFileMissingError extends Error {
  override name = 'LocalMapFileMissingError'
}

/**
 * Uploads a file the user picked or dropped (rather than one read from disk by path), so it works
 * outside the app too. `fields` are sent along with the file, and `onProgress` is called with the
 * fraction of it sent so far.
 */
export async function uploadFile<T>(
  file: File,
  apiPath: string,
  {
    maxFileSize = DEFAULT_MAX_FILE_SIZE_BYTES,
    fields = {},
    onProgress,
  }: {
    maxFileSize?: number
    fields?: Readonly<Record<string, string>>
    onProgress?: (fraction: number) => void
  } = {},
): Promise<T> {
  return uploadBlob(file, getExtension(file.name), apiPath, maxFileSize, fields, onProgress)
}

async function uploadBlob<T>(
  blob: Blob,
  extension: string,
  apiPath: string,
  maxFileSize: number,
  fields: Readonly<Record<string, string>>,
  onProgress?: (fraction: number) => void,
): Promise<T> {
  if (blob.size > maxFileSize) {
    throw new ClientSideUploadError(
      FilesErrorCode.MaxFileSizeExceeded,
      'The file size exceeds the maximum allowed size.',
    )
  }

  const formData = new FormData()
  formData.append('extension', extension)
  for (const [name, value] of Object.entries(fields)) {
    formData.append(name, value)
  }
  formData.append('file', blob)

  if (onProgress) {
    return postFormWithProgress<T>(apiPath, formData, onProgress)
  }
  const fetchParams = {
    method: 'post',
    body: formData,
  }
  return fetchJson<T>(apiPath, fetchParams)
}
