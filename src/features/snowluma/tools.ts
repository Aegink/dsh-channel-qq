/** SnowLuma 全量动作目录与调用工具（200 个 action 的单一入口）。
 *
 * 两个工具共用同一份目录（`adapters/onebot/snowluma-catalog.ts`）：
 *   - `qq_snowluma`：所有回合可用，可 list/describe，call 仅允许 access=read；
 *   - `qq_snowluma_admin`：主人回合专用（策略 gate），call 可调用全部 200 个 action。
 *
 * 已有专用 qq_* 工具的高频动作优先走专用工具；本工具补齐其余全部 SnowLuma 原生动作。
 */

import { params, type ToolSpec } from '../../adapters/dsh-host/tools.js'
import { SNOWLUMA_ACTION_COUNT, SNOWLUMA_ACTIONS, findSnowlumaAction } from '../../adapters/onebot/snowluma-catalog.js'
import type { QQApi } from '../../ports/platform.js'
import { runStreamAction, usesStreamApi } from './stream.js'

const CATEGORIES = [...new Set(SNOWLUMA_ACTIONS.map((action) => action.category))]
const CATALOG_LINE = `覆盖 SnowLuma 2.0.3 全部 ${SNOWLUMA_ACTION_COUNT} 个 action（类别：${CATEGORIES.join('、')}）。`

const TOOL_PARAMETERS = params({
  action: { type: 'string', enum: ['list', 'describe', 'call'], description: 'list=浏览目录；describe=看某动作完整参数；call=调用动作' },
  name: { type: 'string', description: 'describe/call：SnowLuma 动作名（可传 canonical 名或别名）' },
  params: { type: 'object', description: 'call：传给 SnowLuma 的 JSON 参数对象（字段见 describe 结果）' },
  category: { type: 'string', description: 'list：按类别过滤（可选）' },
  keyword: { type: 'string', description: 'list：按动作名/说明关键字过滤（可选）' },
  limit: { type: 'number', description: 'list：最多返回条数（默认 50）' },
  offset: { type: 'number', description: 'list：跳过条数（分页用，默认 0）' },
}, ['action'])

function compactAction(doc: (typeof SNOWLUMA_ACTIONS)[number]): Record<string, unknown> {
  return {
    name: doc.names[0],
    ...(doc.names.length > 1 ? { aliases: doc.names.slice(1) } : {}),
    category: doc.category,
    summary: doc.summary,
    readOnly: doc.readOnly,
    access: doc.access,
    required: doc.params.filter((p) => p.required).map((p) => p.name),
    optional: doc.params.filter((p) => !p.required).map((p) => p.name),
  }
}

function listActions(args: Record<string, unknown>): Record<string, unknown> {
  const category = typeof args.category === 'string' ? args.category.trim() : ''
  const keyword = typeof args.keyword === 'string' ? args.keyword.trim().toLowerCase() : ''
  const filtered = SNOWLUMA_ACTIONS.filter((doc) => {
    if (category !== '' && doc.category !== category) return false
    if (keyword === '') return true
    return doc.names.some((name) => name.toLowerCase().includes(keyword))
      || doc.summary.toLowerCase().includes(keyword)
      || doc.category.toLowerCase().includes(keyword)
  })
  const limitRaw = Number(args.limit)
  const limit = Number.isFinite(limitRaw) && limitRaw >= 0 ? Math.floor(limitRaw) : 50
  const offsetRaw = Number(args.offset)
  const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0
  const page = filtered.slice(offset, offset + limit)
  return {
    total: filtered.length,
    shown: page.length,
    offset,
    categories: CATEGORIES,
    actions: page.map(compactAction),
  }
}

function describeAction(args: Record<string, unknown>): Record<string, unknown> {
  const name = typeof args.name === 'string' ? args.name.trim() : ''
  const doc = findSnowlumaAction(name)
  if (doc === undefined) throw new Error(`没有 SnowLuma 动作：${name === '' ? '(空)' : name}；先用 action=list 查可用动作`)
  return {
    name: doc.names[0],
    ...(doc.names.length > 1 ? { aliases: doc.names.slice(1) } : {}),
    category: doc.category,
    summary: doc.summary,
    readOnly: doc.readOnly,
    access: doc.access,
    usableBy: doc.access === 'read' ? 'qq_snowluma / qq_snowluma_admin' : 'qq_snowluma_admin（仅主人回合）',
    params: doc.params,
    ...(doc.returns === undefined ? {} : { returns: doc.returns }),
    ...(doc.returnsKeys === undefined ? {} : { returnsKeys: doc.returnsKeys }),
  }
}

async function callAction(
  apiOf: () => QQApi | null, args: Record<string, unknown>, allowAll: boolean,
  workspacePath: () => string | undefined,
): Promise<unknown> {
  const name = typeof args.name === 'string' ? args.name.trim() : ''
  const doc = findSnowlumaAction(name)
  if (doc === undefined) throw new Error(`没有 SnowLuma 动作：${name === '' ? '(空)' : name}；先用 action=list 查可用动作`)
  if (!allowAll && doc.access !== 'read') {
    throw new Error(
      `SnowLuma 动作 ${doc.names[0]} 的访问级别是 ${doc.access}，不能走只读入口；`
      + '请由主人在主人回合用 qq_snowluma_admin。',
    )
  }
  const raw = args.params
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) {
    throw new Error('params 必须是 JSON 对象，例如 {"group_id":123}')
  }
  const api = apiOf()
  if (api === null) return { ok: false, note: '协议端未连接。' }
  const parsed = (raw ?? {}) as Record<string, unknown>
  if (usesStreamApi(doc)) return await runStreamAction(api, doc, parsed, workspacePath)
  return await api.invokeSnowluma(name, parsed)
}

async function runSnowluma(
  apiOf: () => QQApi | null, args: Record<string, unknown>, allowAll: boolean,
  workspacePath: () => string | undefined,
): Promise<unknown> {
  const action = String(args.action ?? '')
  if (action === 'list') return listActions(args)
  if (action === 'describe') return describeAction(args)
  if (action === 'call') return await callAction(apiOf, args, allowAll, workspacePath)
  throw new Error(`qq_snowluma：action 只能是 list / describe / call（收到 ${action === '' ? '(空)' : action}）`)
}

/** 组装全量 SnowLuma 工具（只读入口 + 主人控制入口）。 */
export function snowlumaTools(
  apiOf: () => QQApi | null,
  workspacePath: () => string | undefined = () => undefined,
): ToolSpec[] {
  const readDescription = 'SnowLuma 全量动作目录与只读调用。'
    + CATALOG_LINE
    + ' action=list 浏览（可按 category/keyword 过滤、limit/offset 分页）；'
    + 'action=describe 用 name 查某动作的完整参数与返回；'
    + 'action=call 用 name + params 调用 access=read 的只读动作。'
    + '写操作/敏感动作（access=write/sensitive）请由主人在主人回合用 qq_snowluma_admin。'
    + '常用功能已有专用 qq_* 工具时优先用专用工具，本工具补齐其余全部原生动作。'
  const adminDescription = '主人专用：SnowLuma 全量控制入口。'
    + CATALOG_LINE
    + ' action=list/describe/call 同 qq_snowluma；call 可调用全部 200 个 action'
    + '（含写操作、敏感/凭据/空间/群管/群相册/文件/流式接口）。只有主人回合能执行，其余回合会被策略拦下。'
  return [
    {
      name: 'qq_snowluma',
      description: readDescription,
      parameters: TOOL_PARAMETERS,
      run: async (args) => await runSnowluma(apiOf, args, false, workspacePath),
    },
    {
      name: 'qq_snowluma_admin',
      description: adminDescription,
      parameters: TOOL_PARAMETERS,
      run: async (args) => await runSnowluma(apiOf, args, true, workspacePath),
    },
  ]
}
