/** SnowLuma 多帧 Stream API 动作的适配：收齐帧、拼接 file_chunk 并落到工作区 downloads/。
 *
 * 5 个 defineStreamAction 中：
 *   - `upload_file_stream` 每次调用只回一帧（status/file_complete），走普通 invoke；
 *   - `download_file_stream` / `download_file_image_stream` / `download_file_record_stream`
 *     返回 file_info → file_chunk* → file_complete，需要收齐多帧再合并；
 *   - `test_download_stream` 返回 10 个 data_chunk → data_complete（不落盘，直接返回帧）。
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { atomicWriteFile } from '../../adapters/fs-store/atomic.js'
import type { SnowlumaActionDoc } from '../../adapters/onebot/snowluma-catalog.js'
import type { QQApi } from '../../ports/platform.js'

const MAX_STREAM_SAVE_BYTES = 100 * 1024 * 1024
const SINGLE_FRAME_STREAM = new Set(['upload_file_stream'])

/** 该动作是否需要 callStream 多帧收齐（upload_file_stream 每调用一帧，走普通 call）。 */
export function usesStreamApi(doc: SnowlumaActionDoc): boolean {
  const canonical = doc.names[0] ?? ''
  return doc.stream === true && !SINGLE_FRAME_STREAM.has(canonical)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

/** 调用一个多帧流动作：有 file_chunk 时合并保存到 downloads/，否则原样返回帧摘要。 */
export async function runStreamAction(
  api: QQApi,
  doc: SnowlumaActionDoc,
  params: Record<string, unknown>,
  workspacePath: () => string | undefined,
): Promise<unknown> {
  const canonical = doc.names[0] ?? ''
  const rawFrames = await api.invokeSnowlumaStream(canonical, params)
  const frames = Array.isArray(rawFrames) ? rawFrames : []
  const records = frames.map(asRecord).filter((f): f is Record<string, unknown> => f !== null)
  const chunks = records.filter((f) => f.data_type === 'file_chunk' && typeof f.data === 'string')
  const terminal = asRecord(frames.at(-1)) ?? {}
  if (chunks.length === 0) {
    return { stream: true, action: canonical, frameCount: frames.length, terminal, frames }
  }
  const info = records.find((f) => f.data_type === 'file_info') ?? {}
  const sorted = [...chunks].sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0))
  const buffers: Buffer[] = []
  let total = 0
  for (const chunk of sorted) {
    const buf = Buffer.from(String(chunk.data), 'base64')
    total += buf.length
    if (total > MAX_STREAM_SAVE_BYTES) throw new Error(`流式下载超过上限 ${MAX_STREAM_SAVE_BYTES} 字节`)
    buffers.push(buf)
  }
  const bytes = Buffer.concat(buffers)
  const rawName = typeof info.file_name === 'string' && info.file_name !== '' ? info.file_name : `stream_${Date.now()}.bin`
  const ws = workspacePath()
  if (ws === undefined || ws === '') {
    return {
      stream: true, action: canonical, frameCount: frames.length, terminal,
      note: '未配置 workspacePath，流式内容未落盘',
    }
  }
  const dir = path.join(ws, 'downloads')
  await fs.mkdir(dir, { recursive: true })
  const safeName = path.basename(rawName).replace(/[\\/:*?"<>|]/g, '_')
  const target = path.join(dir, safeName)
  await atomicWriteFile(target, bytes)
  return {
    stream: true, action: canonical, saved: target, file_name: rawName,
    size: bytes.length, chunks: chunks.length, terminal,
  }
}
