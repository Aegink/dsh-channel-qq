/** 会话日志损坏时的自愈：坏日志归档、房间重建（不删任何东西）。
 *
 * 2026-10-29 01:xx 线上：`qq-dm-1000000002` 的 zstd 会话日志头部写坏
 * （`first frame is not exactly one header line`）。三条 resume 重试全失败 →
 * 那一包直接抛错、后台 500，等于这个房间死了，只能重启后人工处理。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'

const SESSIONS = mkdtempSync(path.join(tmpdir(), 'sess-recovery-'))
process.env.DSH_SESSIONS_ROOT = SESSIONS
const { archiveCorruptSession } = await import('../src/adapters/dsh-host/session-recovery.js')

function makeSession(workspace: string, id: string): string {
  const dir = path.join(SESSIONS, workspace, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), 'broken')
  return dir
}

test('会话日志损坏：坏目录被归档（改名），不是删除', async () => {
  const dir = makeSession('--ws-a--', 'qq-dm-1')
  assert.equal(await archiveCorruptSession('qq-dm-1'), true)
  assert.equal(readdirSync(path.dirname(dir)).some((name) => name === 'qq-dm-1'), false)
  assert.ok(
    readdirSync(path.dirname(dir)).some((name) => name.startsWith('qq-dm-1.corrupt-')),
    '必须留下归档目录，坏日志是排查线索',
  )
})

test('会话日志损坏：多个工作区下的同名会话都会归档', async () => {
  makeSession('--ws-b--', 'qq-group-2')
  makeSession('--ws-c--', 'qq-group-2')
  assert.equal(await archiveCorruptSession('qq-group-2'), true)
  for (const ws of ['--ws-b--', '--ws-c--']) {
    const names = readdirSync(path.join(SESSIONS, ws))
    assert.ok(names.some((name) => name.startsWith('qq-group-2.corrupt-')), `${ws} 应已归档`)
  }
})

test('会话日志损坏：没有这个会话时什么都不做', async () => {
  assert.equal(await archiveCorruptSession('qq-dm-404'), false)
})

test.after?.(() => { rmSync(SESSIONS, { recursive: true, force: true }) })
