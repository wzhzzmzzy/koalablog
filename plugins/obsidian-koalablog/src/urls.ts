import type { FileMetadata } from './protocol'

function articleUrl(base: string, file: Pick<FileMetadata, 'id' | 'path'>, editor: boolean) {
  const url = new URL('/', base)
  if (editor) {
    url.pathname = '/dashboard/edit'
    url.searchParams.set('id', String(file.id))
  }
  else {
    url.pathname = file.path.split('/').map(encodeURIComponent).join('/')
  }
  return url.href
}

function decoded(value: string) {
  try {
    return decodeURIComponent(value)
  }
  catch {
    return value
  }
}

export { articleUrl, decoded }
