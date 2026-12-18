/** SnowLuma 2.0.3 全量对账后的回归：参数/返回形状修复的组件级测试。
 *
 * 覆盖：
 *   1. 合并转发展开读取 SnowLuma 的 `message` 字段（同时兼容旧 `content`）；
 *   2. 自定义表情工具：list 详情形状、send 先按 MD5 发送、未收藏时自动 add 再发；
 *   3. 群文件列表过滤/分页与新增原生动（info / 建夹 / 移动 / 删改文件夹）的 wire 形状。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'

const { expandForwards } = await import('../src/app/inbound/forward-expand.js')
const { capabilitiesPlugin } = await import('../src/features/capabilities/index.js')
const { registerQQTools } = await import('../src/features/qq-tools/register.js')
const { resolveConfig } = await import('../src/config.js')
const { createQQApi } = await import('../src/adapters/onebot/qq-api.js')
const { fakeClient, fakeOut, toolRecorder } = await import('./fakes/host.js')

const SELF = 1705
const GROUP = 107
const MASTER = 280

test('合并转发展开：读取 SnowLuma 返回项的 message 字段', async () => {
  const body = {
    messages: [
      {
        sender: { user_id: 111, nickname: '甲' },
        message: [{ type: 'text', data: { text: '第一条' } }],
      },
      {
        sender: { card: '乙名片', nickname: '乙' },
        message: [{ type: 'text', data: { text: '第二条' } }],
      },
    ],
  }
  const api = { getForwardMsg: async () => body }
  const got = await expandForwards(() => api as never, { forwards: [{ id: 'fwd-1' }] } as never, () => {})
  assert.equal(got, '甲：第一条；乙名片：第二条')
})

test('合并转发展开：兼容旧 content 与 raw_message 兜底', async () => {
  const api = {
    getForwardMsg: async () => ({
      messages: [
        { sender: { nickname: '丙' }, content: [{ type: 'text', data: { text: '旧形状' } }] },
        { sender: { nickname: '丁' }, raw_message: '纯文本兜底' },
      ],
    }),
  }
  const got = await expandForwards(() => api as never, { forwards: [{ id: 'fwd-2' }] } as never, () => {})
  assert.equal(got, '丙：旧形状；丁：纯文本兜底')
})

test('qq_custom_face：list 用详情、send 未收藏时自动 add 再发', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sl-cap-'))
  const emojiDir = path.join(dir, 'emoji')
  mkdirSync(emojiDir, { recursive: true })
  const file = path.join(emojiDir, 'stolen_a.png')
  writeFileSync(file, Buffer.from('fake-png-bytes'))
  const calls: Array<{ name: string; args: unknown[] }> = []
  const api = {
    fetchCustomFace: async (count?: number) => {
      calls.push({ name: 'fetchCustomFace', args: [count] })
      return [{ emoji_id: 'ID-1', md5: 'a'.repeat(32), desc: '笑', url: 'https://x' }]
    },
    sendCustomFace: async (...args: unknown[]) => {
      calls.push({ name: 'sendCustomFace', args })
      if (args[0] !== 'ID-1') throw new Error('custom face is not in the saved sticker list')
      return {}
    },
    addCustomFace: async (arg: unknown) => {
      calls.push({ name: 'addCustomFace', args: [arg] })
      return { emoji_id: 'ID-1' }
    },
    deleteCustomFace: async (arg: unknown) => {
      calls.push({ name: 'deleteCustomFace', args: [arg] })
      return {}
    },
  }
  const { ctx, definitions } = toolRecorder()
  const host = {
    config: { selfId: SELF, emoji: { dir: emojiDir } },
    dshHome: dir,
    log: () => {},
    get: (name: string) => (name === 'platform' ? { api } : undefined),
    bridge: { toolHost: () => ctx },
  }
  await capabilitiesPlugin.apply(host as never)
  const tool = definitions.find((d) => d.name === 'qq_custom_face')
  assert.ok(tool)
  const run = tool!.execute as (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  try {
    const listed = await run({ action: 'list' })
    assert.equal(listed.count, 1)
    assert.deepEqual(listed.faces, [{ id: 'ID-1', md5: 'a'.repeat(32), desc: '笑' }])
    const sent = await run({ action: 'send', file: 'stolen_a.png', target: GROUP, isGroup: true })
    assert.equal(sent.ok, true)
    assert.equal(sent.emojiId, 'ID-1')
    assert.equal(calls.some((c) => c.name === 'addCustomFace' && String(c.args[0]).startsWith('base64://')), true)
    assert.equal(calls.filter((c) => c.name === 'sendCustomFace').length, 2, '先 MD5 试发失败，再按 emoji_id 发')
    await run({ action: 'remove', emojiId: 'ID-1' })
    assert.deepEqual(calls.at(-1), { name: 'deleteCustomFace', args: ['ID-1'] })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('群文件：列表过滤/分页 + 新原生动参数形状', async () => {
  const may = Math.floor(Date.parse('2026-05-10T12:00:00+08:00') / 1000)
  const june = Math.floor(Date.parse('2026-06-01T00:00:00+08:00') / 1000)
  const root = {
    files: [
      { file_id: '/a', file_name: 'old-a', upload_time: may, uploader: 1, file_size: 10 },
      { file_id: '/b', file_name: 'old-b', upload_time: may + 10, uploader: 2, file_size: 20 },
      { file_id: '/c', file_name: 'new-c', upload_time: june, uploader: 1, file_size: 30 },
    ],
    folders: [{ folder_id: '/f', folder_name: '书源' }],
  }
  const client = fakeClient({
    get_group_root_files: root,
    get_group_file_system_info: { file_count: 3, limit_count: 1500, used_space: 60, total_space: 100 },
    get_group_files_by_folder: { files: [], folders: [] },
  })
  const api = createQQApi(client as never)
  const { ctx, definitions } = toolRecorder()
  registerQQTools(ctx, resolveConfig({ selfId: SELF, admins: [MASTER], primaryGroup: GROUP }), api, fakeOut() as never, () => {})
  const tool = (name: string) => {
    const def = definitions.find((d) => d.name === name)
    assert.ok(def, `${name} 未注册`)
    return def!.execute as (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  }
  {
    const unfiltered = await tool('qq_list_group_files')({ groupId: GROUP })
    assert.deepEqual(unfiltered.files, root.files, '无过滤参数时保持原样返回')
    const filtered = await tool('qq_list_group_files')({ groupId: GROUP, untilDate: '2026-05-31' })
    assert.equal(filtered.totalFiles, 2)
    assert.deepEqual((filtered.files as Array<{ file_id: string }>).map((f) => f.file_id), ['/a', '/b'])
    assert.equal(filtered.hasMore, false)
    const bySender = await tool('qq_list_group_files')({ groupId: GROUP, senderId: 1, limit: 1 })
    assert.equal(bySender.totalFiles, 2)
    assert.equal((bySender.files as Array<{ file_id: string }>).length, 1)
    assert.equal(bySender.hasMore, true)

    await tool('qq_get_group_file_info')({ groupId: GROUP })
    await tool('qq_create_file_folder')({ groupId: GROUP, folderName: '旧版本归档' })
    await tool('qq_move_group_file')({
      groupId: GROUP, fileId: '/a', currentParentDirectory: '/', targetParentDirectory: '/f',
    })
    await tool('qq_delete_file_folder')({ groupId: GROUP, folderId: '/f' })
    await tool('qq_rename_file_folder')({ groupId: GROUP, folderId: '/f', newName: '新名' })

    const actions = client.calls.map((c) => c.action)
    assert.deepEqual(actions, [
      'get_group_root_files', 'get_group_root_files', 'get_group_root_files',
      'get_group_file_system_info', 'create_group_file_folder', 'move_group_file',
      'delete_group_file_folder', 'rename_group_file_folder',
    ])
    const create = client.calls.find((c) => c.action === 'create_group_file_folder')!
    assert.equal(create.params.name, '旧版本归档')
    const move = client.calls.find((c) => c.action === 'move_group_file')!
    assert.equal(move.params.parent_directory, '/')
    assert.equal(move.params.target_directory, '/f')
    const renameFolder = client.calls.find((c) => c.action === 'rename_group_file_folder')!
    assert.equal(renameFolder.params.new_folder_name, '新名')
  }
})
