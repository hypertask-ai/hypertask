import { randomUUID } from 'node:crypto'
import type { AgentId } from "@/lib/ids";
import { MCP_ATTACHMENT_MAX_INLINE_BYTES, normalizeMime } from '@/lib/mcp/attachments/constants'
import { bufferMatchesDeclaredMime } from '@/lib/mcp/attachments/magicBytes'
import { MCP_ATTACHMENT_MAX_BASE64_CHARACTERS, decodeBase64Data } from '@/lib/mcp/attachments/validateBody'
import { formatUploadBytes } from '@/lib/storage/uploadLimits'
import { getHypertasksStoragePublicUrl } from '@/lib/storage/hypertasksS3'
import { TASK_ATTACHMENT_PREFIX, deleteTaskAttachmentObjectByKey, uploadTaskAttachmentToS3 } from '@/lib/storage/uploadTaskAttachmentToS3'

const PICTURE_EXTENSIONS = new Map([['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp']])

export type AgentPicture = { contentType: string; buffer: Buffer }

export type AgentPictureParse =
  | { ok: true; picture: AgentPicture }
  | { ok: false; field: string; message: string }

const invalid = (field: string, message: string): AgentPictureParse => ({ ok: false, field, message })

export function parseAgentPicture(value: unknown): AgentPictureParse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return invalid('picture', 'picture must be an object with content_type and data')
  }
  const { content_type, data } = value as { content_type?: unknown; data?: unknown }
  const contentType = typeof content_type === 'string' ? normalizeMime(content_type) : ''
  if (!PICTURE_EXTENSIONS.has(contentType)) {
    return invalid('picture.content_type', 'picture.content_type must be image/png, image/jpeg, image/gif or image/webp')
  }
  if (typeof data !== 'string') {
    return invalid('picture.data', 'picture.data must be a base64 string')
  }
  const encoded = data.replace(/[\t\n\f\r ]/g, '')
  if (encoded.length > MCP_ATTACHMENT_MAX_BASE64_CHARACTERS) {
    return invalid('picture.data', `picture must be ${formatUploadBytes(MCP_ATTACHMENT_MAX_INLINE_BYTES)} or smaller`)
  }
  let buffer: Buffer
  try {
    buffer = decodeBase64Data(encoded, 0)
  } catch {
    return invalid('picture.data', 'picture.data must be raw base64, not a data: URL')
  }
  if (!bufferMatchesDeclaredMime(buffer, contentType)) {
    return invalid('picture.content_type', 'picture bytes do not match picture.content_type')
  }
  return { ok: true, picture: { contentType, buffer } }
}

const agentPictureKeyPrefix = (agentId: AgentId | string) => `${TASK_ATTACHMENT_PREFIX}/agent-pictures/${agentId}/`

export function storeAgentPicture(agentId: AgentId | string, picture: AgentPicture): Promise<string> {
  const extension = PICTURE_EXTENSIONS.get(picture.contentType)
  const key = `${agentPictureKeyPrefix(agentId)}${randomUUID()}.${extension}`
  return uploadTaskAttachmentToS3(picture.buffer, key, picture.contentType, key)
}

export async function deleteAgentPicture(agentId: AgentId | string, photoURL: string | null) {
  const prefix = agentPictureKeyPrefix(agentId)
  const managedUrl = getHypertasksStoragePublicUrl(prefix)
  const name = photoURL?.startsWith(managedUrl) ? photoURL.slice(managedUrl.length) : ''
  if (/^[\w-]+\.[a-z]+$/.test(name)) await deleteTaskAttachmentObjectByKey(`${prefix}${name}`)
}
