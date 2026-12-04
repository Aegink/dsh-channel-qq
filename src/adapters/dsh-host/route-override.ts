/** 把**当前**该用的 provider/model 压到接回来的会话上。
 *
 * 为什么需要它：会话的请求头是持久化的，里面写着**上一次运行**时的 provider/model。
 * 换了供应商或换掉一个下线的模型之后，那些会话仍在按旧路由发请求——2026-10-30
 * 群会话锁死在 `windhub/grok-4.7`、每轮 `403 insufficient_user_quota` 累计 537 次，
 * 就是"恢复出来的会话没人改它的路由"。
 *
 * 为什么存的是**解析器**而不是 `{provider, model}` 快照：快照只在会话打开那一刻取值，
 * 之后后台换了供应商也不会更新——2026-11-04 群会话因此在 unisound 被移除后仍按它发请求，
 * 每轮 `no adapter registered for provider "maas-api-unisound"`，而私聊（中途重建过）
 * 已经用上新供应商。现在每次请求都重新问一次，换供应商立刻生效、不用重启也不用重建会话。
 *
 * 为什么单独一个文件：`agents.ts` 贴着 400 行的体量棘轮上限（与 `send-loop.ts`
 * 同一个理由）。
 */

import type { Context } from '@deepseek-ai/cordis'
import { onAgentEvent } from './agent.js'

/** 取当前该用的路由。**每次请求都会调用**，所以必须是实时的。 */
export type RouteResolver = () => { provider: string; model: string }

/** agent 上下文 → 路由解析器（同一个上下文只挂一个监听器）。 */
const slots = new WeakMap<object, RouteResolver>()

/** 装（或更新）路由覆盖。重复调用只换解析器，不叠加监听器。 */
export function installModelOverride(
  agentCtx: Context,
  resolve: RouteResolver | { provider: string; model: string },
): void {
  const resolver: RouteResolver = typeof resolve === 'function' ? resolve : () => resolve
  const key = agentCtx as unknown as object
  if (slots.has(key)) {
    slots.set(key, resolver)
    return
  }
  slots.set(key, resolver)
  onAgentEvent(agentCtx, 'agent/request', (_payload, next) => {
    return next().then((resolved) => {
      const target = slots.get(key)?.() ?? resolved
      if (resolved.provider === target.provider && resolved.model === target.model) return resolved
      return { ...resolved, provider: target.provider, model: target.model }
    })
  })
}
