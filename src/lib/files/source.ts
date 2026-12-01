export enum MarkdownSource {
  Post = 10,
  Memo = 30,
}

export function getSourceFromPath(path: string): MarkdownSource {
  const relativePath = path.startsWith('/') ? path.slice(1) : path
  return relativePath.startsWith('post/') ? MarkdownSource.Post : MarkdownSource.Memo
}
