/** 全量 SnowLuma 动作接入测试：200 个 action 目录完整性 + 两个入口工具的权限边界。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'

const {
  SNOWLUMA_ACTIONS, SNOWLUMA_ACTION_COUNT, findSnowlumaAction,
} = await import('../src/adapters/onebot/snowluma-catalog.js')
const { snowlumaTools } = await import('../src/features/snowluma/tools.js')

const VALID_TYPES = new Set([
  'string', 'integer', 'number', 'boolean', 'array', 'object', 'string|array|object', 'any',
])

test('目录：正好 200 个 SnowLuma 2.0.3 action，名称/别名唯一且字段完整', () => {
  assert.equal(SNOWLUMA_ACTION_COUNT, 200)
  assert.equal(SNOWLUMA_ACTIONS.length, 200)
  const canonical = new Set()
  const allNames = new Set()
  for (const doc of SNOWLUMA_ACTIONS) {
    assert.ok(doc.names.length > 0, '至少要有 canonical 名')
    assert.equal(canonical.has(doc.names[0]), false, `重复 canonical：${doc.names[0]}`)
    canonical.add(doc.names[0])
    for (const name of doc.names) {
      assert.equal(allNames.has(name), false, `重复动作名/别名：${name}`)
      allNames.add(name)
    }
    assert.ok(doc.category !== '', `${doc.names[0]} 缺 category`)
    assert.ok(doc.summary !== '', `${doc.names[0]} 缺 summary`)
    assert.equal(typeof doc.readOnly, 'boolean')
    assert.ok(['read', 'sensitive', 'write'].includes(doc.access), `${doc.names[0]} access 非法`)
    for (const p of doc.params) {
      assert.ok(p.name !== '' && p.name !== '...', `${doc.names[0]} 参数名非法：${p.name}`)
      assert.ok(VALID_TYPES.has(p.type), `${doc.names[0]}.${p.name} 类型非法：${p.type}`)
      assert.equal(typeof p.required, 'boolean')
    }
  }
  assert.equal(canonical.size, 200)
  assert.ok([...canonical].includes('set_group_special_title'))
  assert.ok([...canonical].includes('send_qzone_msg'))
  assert.ok([...canonical].includes('get_cookies'))
})

test('目录：别名可查、访问级别与 stream 标记正确', () => {
  assert.equal(findSnowlumaAction('get_ptt_text')?.names[0], 'fetch_ptt_text')
  assert.equal(findSnowlumaAction('.ocr_image')?.names[0], 'ocr_image')
  assert.equal(findSnowlumaAction('set_group_sign')?.names[0], 'set_group_sign')
  assert.equal(findSnowlumaAction('no_such_action'), undefined)
  assert.equal(findSnowlumaAction('get_group_honor_info')?.access, 'read')
  assert.equal(findSnowlumaAction('set_group_special_title')?.access, 'write')
  assert.equal(findSnowlumaAction('get_cookies')?.access, 'sensitive')
  assert.equal(findSnowlumaAction('send_qzone_msg')?.access, 'sensitive')
  assert.equal(SNOWLUMA_ACTIONS.filter((a) => a.stream === true).length, 5)
  assert.equal(findSnowlumaAction('upload_file_stream')?.stream, true)
  assert.equal(findSnowlumaAction('clean_stream_temp_file')?.stream, undefined)
})

function harness() {
  const calls: Array<{ action: string; params: Record<string, unknown>; stream: boolean }> = []
  const api = {
    async invokeSnowluma(action: string, params: Record<string, unknown> = {}) {
      calls.push({ action, params, stream: false })
      return { ok: true, action, params }
    },
    async invokeSnowlumaStream(action: string, params: Record<string, unknown> = {}) {
      calls.push({ action, params, stream: true })
      return []
    },
  }
  const tools = snowlumaTools(() => api as never)
  const read = tools.find((t) => t.name === 'qq_snowluma')!
  const admin = tools.find((t) => t.name === 'qq_snowluma_admin')!
  const wrap = (tool: typeof read) => ({
    run: (args: Record<string, unknown>): Promise<unknown> => Promise.resolve(tool.run(args)),
  })
  return { calls, read: wrap(read), admin: wrap(admin) }
}

test('qq_snowluma：list 过滤/分页与 describe 输出完整参数', async () => {
  const h = harness()
  const all = await h.read.run({ action: 'list', limit: 500 }) as {
    total: number; shown: number; categories: string[]; actions: Array<{ name: string }>
  }
  assert.equal(all.total, 200)
  assert.equal(all.shown, 200)
  assert.ok(all.categories.includes('群文件'))
  assert.ok(all.categories.includes('空间'))
  const groupFiles = await h.read.run({ action: 'list', category: '群文件' }) as { total: number }
  assert.equal(groupFiles.total, 12)
  const page = await h.read.run({ action: 'list', limit: 10, offset: 5 }) as { shown: number; offset: number }
  assert.equal(page.shown, 10)
  assert.equal(page.offset, 5)
  const desc = await h.read.run({ action: 'describe', name: 'set_group_special_title' }) as {
    name: string; params: Array<{ name: string; required: boolean }>; usableBy: string
  }
  assert.equal(desc.name, 'set_group_special_title')
  assert.deepEqual(desc.params.map((p) => p.name), ['group_id', 'user_id', 'special_title'])
  assert.equal(desc.params.find((p) => p.name === 'special_title')?.required, false)
  assert.match(desc.usableBy, /qq_snowluma_admin/)
  const alias = await h.read.run({ action: 'describe', name: 'get_ptt_text' }) as { name: string }
  assert.equal(alias.name, 'fetch_ptt_text')
  await assert.rejects(() => h.read.run({ action: 'describe', name: 'nope' }), /没有 SnowLuma 动作/)
})

test('qq_snowluma 只放行 read；qq_snowluma_admin 放行全部 200 个 action', async () => {
  const h = harness()
  await assert.rejects(
    () => h.read.run({ action: 'call', name: 'set_group_special_title', params: {} }),
    /访问级别是 write/,
  )
  await assert.rejects(
    () => h.read.run({ action: 'call', name: 'get_cookies', params: {} }),
    /访问级别是 sensitive/,
  )
  await h.read.run({ action: 'call', name: 'get_group_honor_info', params: { group_id: 123 } })
  assert.deepEqual(h.calls.at(-1), { action: 'get_group_honor_info', params: { group_id: 123 }, stream: false })
  await assert.rejects(
    () => h.read.run({ action: 'call', name: 'get_status', params: [] }),
    /params 必须是 JSON 对象/,
  )

  const readable = SNOWLUMA_ACTIONS.filter((a) => a.access === 'read')
  const blocked = SNOWLUMA_ACTIONS.filter((a) => a.access !== 'read')
  for (const doc of readable) {
    await h.read.run({ action: 'call', name: doc.names[0], params: {} })
  }
  for (const doc of blocked) {
    await assert.rejects(
      () => h.read.run({ action: 'call', name: doc.names[0], params: {} }),
      /只读入口/,
    )
  }
  for (const doc of SNOWLUMA_ACTIONS) {
    await h.admin.run({ action: 'call', name: doc.names[0], params: { probe: true } })
  }
  assert.equal(h.calls.length, readable.length + 1 + SNOWLUMA_ACTIONS.length)
  const upload = h.calls.find((c) => c.action === 'upload_file_stream')
  assert.equal(upload?.stream, false, 'upload_file_stream 每次调用只回一帧，走普通 invoke')
  const download = h.calls.find((c) => c.action === 'download_file_stream')
  assert.equal(download?.stream, true, 'download_file_stream 走多帧 stream 通道')
  await assert.rejects(() => h.admin.run({ action: 'bad' }), /action 只能是 list \/ describe \/ call/)
})

test('stream 动作：download_file_stream 收齐 chunk 并保存到 downloads/，test_download_stream 返回帧', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sl-stream-'))
  const seen: Array<{ action: string; stream: boolean }> = []
  const frames = [
    { type: 'stream', data_type: 'file_info', file_name: 'a.bin', file_size: 6, chunk_size: 3 },
    { type: 'stream', data_type: 'file_chunk', index: 0, data: Buffer.from('abc').toString('base64') },
    { type: 'stream', data_type: 'file_chunk', index: 1, data: Buffer.from('def').toString('base64') },
    { type: 'response', data_type: 'file_complete', total_chunks: 2, total_bytes: 6 },
  ]
  const api = {
    async invokeSnowluma(action: string) { seen.push({ action, stream: false }); return {} },
    async invokeSnowlumaStream(action: string) {
      seen.push({ action, stream: true })
      return action === 'test_download_stream' ? [{ type: 'response', data: 'Stream transmission complete' }] : frames
    },
  }
  const tools = snowlumaTools(() => api as never, () => dir)
  const admin = tools.find((t) => t.name === 'qq_snowluma_admin')!
  const run = (args: Record<string, unknown>): Promise<unknown> => Promise.resolve(admin.run(args))
  try {
    const saved = await run({ action: 'call', name: 'download_file_stream', params: { file: 'https://x/a.bin' } }) as {
      saved: string; size: number; chunks: number
    }
    assert.equal(saved.size, 6)
    assert.equal(saved.chunks, 2)
    assert.equal(readFileSync(saved.saved, 'utf8'), 'abcdef')
    assert.ok(saved.saved.startsWith(path.join(dir, 'downloads')))
    const test = await run({ action: 'call', name: 'test_download_stream', params: { error: false } }) as {
      frameCount: number; stream: boolean
    }
    assert.equal(test.stream, true)
    assert.equal(test.frameCount, 1)
    assert.deepEqual(seen.map((s) => [s.action, s.stream]), [
      ['download_file_stream', true], ['test_download_stream', true],
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
