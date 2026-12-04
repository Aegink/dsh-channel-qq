/** 掉线诊断：连不上时日志/后台要能说清"为什么"。
 *
 * 2026-10-31 的事故：QQ 从 04:24 起就没登录（机器正常关机重启后卡在扫码页），
 * 而插件日志只有一句接一句的 `reconnecting in 60000ms`——看不出是"没启动"还是
 * "没登录"，人只能靠猜。现在两种情形各有各的说法，后台面板也会亮红字。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

const { outageHint, OneBotClient } = await import('../src/onebot.js')
const { errorRawOf } = await import('../src/adapters/dsh-host/agent.js')
const { classifyFailure } = await import('../src/core/retry-policy.js')
const { isFutileToResend } = await import('../src/core/retry-policy.js')

test('掉线诊断：连接被拒 = 协议端没在监听', () => {
  assert.match(outageHint('connect ECONNREFUSED 127.0.0.1:3001'), /没有在监听/)
  assert.match(outageHint('getaddrinfo ENOTFOUND napcat'), /没有在监听/)
})

test('掉线诊断：端口有人接但马上被关 = 多半是 QQ 未登录', () => {
  // docker-proxy 占着宿主端口时，客户端能连上、随即被关；这才是"未登录"的形状。
  assert.match(outageHint(null), /未登录/)
  assert.match(outageHint('socket hang up'), /未登录/)
})

test('掉线诊断：刚起来还没断过 → outage() 为 null', () => {
  const client = new OneBotClient(
    { mode: 'forward', url: 'ws://127.0.0.1:3001' },
    undefined,
    () => {},
  )
  assert.equal(client.outage(), null, '没断线就不该报离线')
})

test('失败分类：Error 的 message 必须进 raw——否则认不出「欠费」', () => {
  const err = Object.assign(new Error('403: {"code":"insufficient_quota","message":"您的账户已欠费"}'), {
    name: 'LlmError',
  })
  // 旧写法：JSON.stringify 丢掉非可枚举的 message，只剩 {"name":"LlmError"}
  assert.equal(JSON.stringify(err).includes('insufficient_quota'), false, '这就是 2026-11-02 的 bug')
  const raw = errorRawOf(err, null)
  assert.ok(raw.includes('insufficient_quota'), 'raw 必须带上 message')
  assert.equal(isFutileToResend(raw), true, '欠费属于「重发也无用」')
})

test('失败分类：不是 Error 的对象仍按原样序列化', () => {
  const raw = errorRawOf({ code: 'insufficient_quota' }, null)
  assert.equal(isFutileToResend(raw), true)
})

test('失败分类：供应商侧故障（无适配器 / 空响应 / 网关超时）也算「重发无用」', () => {
  for (const message of [
    'no adapter registered for provider "x"',
    'model "gpt-6.1-sol" returned a completed response with no content',
    '504 Gateway Time-out',
  ]) {
    assert.equal(isFutileToResend(JSON.stringify({ name: 'LlmError', message })), true, message)
  }
})

test('失败分类：超时是暂时性的 → 值得重试（原来被当成永久失败）', () => {
  for (const message of ['Request timed out.', 'read ETIMEDOUT', 'gateway timeout']) {
    const raw = JSON.stringify({ name: 'LlmError', message })
    assert.equal(classifyFailure(raw, { hadImages: false, textOnlyRetryDone: false }).kind, 'retry', message)
  }
})
