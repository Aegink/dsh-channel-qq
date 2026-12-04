/** 会话日志损坏时把坏目录归档，让房间还能重建出来。
 *
 * 2026-10-29 01:xx：`qq-dm-1000000002` 的 `session.v4.jsonl.zstd` 头部写坏，
 * 宿主报 `stored log is corrupt: first frame is not exactly one header line`。
 * 我们这边的重试链（3 次）全部失败 → 那一包直接抛错、后台 500，等于**这个房间死了**，
 * 只能等重启后人工处理。
 *
 * 这里只做一件小事：把坏目录改名归档（**绝不删除**，坏日志是排查线索），
 * 让接下来的 `create()` 能用同一个 id 建出新会话。历史会丢——但房间能继续用，
 * 而且丢了什么、什么时候丢的，日志里写得清楚。
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { resolveSessionsRoot } from '../../paths.js'

/**
 * 把该会话所有工作区下的目录改名成 `<id>.corrupt-<时间戳>`。
 *
 * @returns 真的动过（至少归档了一个目录）时为 true。
 */
export async function archiveCorruptSession(sessionId: string): Promise<boolean> {
  let roots: string
  try {
    roots = resolveSessionsRoot()
  } catch {
    return false
  }
  const stamp = String(Date.now())
  let moved = false
  let workspaces: string[]
  try {
    workspaces = (await fs.readdir(roots, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(roots, entry.name))
  } catch {
    return false
  }
  for (const workspace of workspaces) {
    const dir = path.join(workspace, sessionId)
    try {
      await fs.access(dir)
    } catch {
      continue
    }
    try {
      await fs.rename(dir, `${dir}.corrupt-${stamp}`)
      moved = true
    } catch {
      // 单个工作区失败不影响别的；调用方只看"到底动没动过"。
    }
  }
  return moved
}
