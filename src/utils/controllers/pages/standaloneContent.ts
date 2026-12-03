import type { PageContentType } from './pageService'

const SELF_CONTAINED_DOCUMENT = /<!doctype[\s>]|<(?:style|html|head|body)[\s>]/i
const INLINE_DATA_IMAGE = /<img\b[^>]*\ssrc\s*=\s*["']?data:/i

export function isSelfContainedDocument(content: string) {
  return SELF_CONTAINED_DOCUMENT.test(content) || INLINE_DATA_IMAGE.test(content)
}

export async function storedPageContentType({
  content,
  contentType,
}: {
  content: string
  contentType: PageContentType
}): Promise<PageContentType> {
  return contentType === 'html' && isSelfContainedDocument(content) ? 'html_canvas' : contentType
}
