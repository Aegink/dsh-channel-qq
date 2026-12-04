/** 额度类失败自动处置（方案 A）的测试（2026-11-21 事故落地）：
 *
 * 状态机四条不能少的性质：
 *   1. **counting**：连续 6 次 429 才放血（一次巡逻 9 分钟 × 6 ≈ 1 小时，别抖一次就动手）；
 *   2. **verifying**：放血后 20 分钟窗口内再错 2 次 → 升级通知（供应商真没额度）；
 *      窗口干净 → 回 counting（换血有效）；
 *   3. **escalated**：升级后 24 小时静默（通知只发一次），到期回 counting；
 *   4. **识别边界**：429/quota/insufficient 算额度类；context 类错误不归它（归原 streak）。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

const { QuotaBloodletting, looksLikeQuotaExhaustion } = await import('../src/core/session-reset.js')

const MIN = 60_000
const NOW = new Date(2026, 10, 21, 12, 0).getTime()
const DETAIL = 'LlmError: 429: {"message":"quota exceeded","type":"quota_exceeded"}'

test('识别：429/quota/insufficient 算额度类；context 类与 401 不算', () => {
  assert.equal(looksLikeQuotaExhaustion(DETAIL), true)
  assert.equal(looksLikeQuotaExhaustion('LlmError: 403: {"code":"insufficient_user_quota"}'), true)
  assert.equal(looksLikeQuotaExhaustion('upstream 429: usage exceeds frequency limit'), true)
  assert.equal(looksLikeQuotaExhaustion('LlmError: 400: bad_response_status_code'), false, 'context 类归原 streak')
  assert.equal(looksLikeQuotaExhaustion('LlmError: 400: maximum context length exceeded'), false)
  assert.equal(looksLikeQuotaExhaustion('LlmError: 401: {"message":"invalid_access_key"}'), false, '鉴权错误换血没用')
})

test('状态机：6 次 429 → 放血一次；20 分钟窗口干净 → 回 counting 重新数', () => {
  const q = new QuotaBloodletting()
  for (let i = 1; i <= 5; i++) {
    assert.equal(q.hit('room', NOW + i * MIN).action, 'none', `第 ${i} 次不动手`)
  }
  assert.equal(q.hit('room', NOW + 6 * MIN).action, 'bloodlet', '第 6 次放血')
  assert.equal(q.phaseOf('room'), 'verifying')
  // 20 分钟内没新错误 → 窗口后的第一个错误回 counting 从 1 数起。
  assert.equal(q.hit('room', NOW + 60 * MIN).action, 'none')
  assert.equal(q.phaseOf('room'), 'counting')
})

test('状态机：放血后窗口内再错 2 次 → 升级通知，24 小时静默后回 counting', () => {
  const q = new QuotaBloodletting()
  for (let i = 1; i <= 6; i++) q.hit('room', NOW + i * MIN) // 第 6 次 bloodlet
  // 窗口内第 1 次失败：还在验证。
  assert.equal(q.hit('room', NOW + 7 * MIN).action, 'none')
  // 第 2 次：升级。
  assert.equal(q.hit('room', NOW + 8 * MIN).action, 'escalate')
  assert.equal(q.phaseOf('room'), 'escalated')
  // 静默期：24 小时内的失败不再触发任何动作。
  for (const at of [NOW + 30 * MIN, NOW + 2 * 60 * MIN, NOW + 12 * 60 * MIN]) {
    assert.equal(q.hit('room', at).action, 'none', '升级期内静默')
  }
  // 24 小时后回 counting，从 1 数起。
  assert.equal(q.hit('room', NOW + 25 * 60 * MIN).action, 'none')
  assert.equal(q.phaseOf('room'), 'counting')
})

test('状态机：换血有效（窗口干净）后再次积累 6 次才会第二次放血', () => {
  const q = new QuotaBloodletting()
  for (let i = 1; i <= 5; i++) q.hit('room-a', NOW + i * MIN)
  assert.equal(q.hit('room-a', NOW + 6 * MIN).action, 'bloodlet') // 第 6 次放血
  assert.equal(q.phaseOf('room-a'), 'verifying')
  q.reset('room-a') // 关开关再开：计数清零
  assert.equal(q.phaseOf('room-a'), null)
  assert.equal(q.hit('room-a', NOW + 10 * MIN).action, 'none', '从零数起')
})

test('换血指令解析：self/群/全部/乱参数', async () => {
  const { parseResetCommand } = await import('../src/core/session-reset.js')
  assert.deepEqual(parseResetCommand('/换血'), { kind: 'self' })
  assert.deepEqual(parseResetCommand('重置会话'), { kind: 'self' })
  assert.deepEqual(parseResetCommand('/换血 私聊'), { kind: 'self' })
  assert.deepEqual(parseResetCommand('/换血 群 1000000004'), { kind: 'group', groupId: 1000000004 })
  assert.deepEqual(parseResetCommand('/换血 group 2000000005'), { kind: 'group', groupId: 2000000005 })
  assert.deepEqual(parseResetCommand('/换血 全部'), { kind: 'all' })
  assert.equal(parseResetCommand('/换血 随便说点别的'), null, '乱参数不是指令（交回正常流程）')
  assert.equal(parseResetCommand('今天天气不错'), null)
  assert.deepEqual(parseResetCommand('/reset'), { kind: 'self' })
})
test('状态机：每房间独立（一个房间的验证不影响另一个）', () => {
  const q = new QuotaBloodletting()
  for (let i = 1; i <= 5; i++) q.hit('room-a', NOW + i * MIN)
  assert.equal(q.hit('room-a', NOW + 6 * MIN).action, 'bloodlet')
  assert.equal(q.hit('room-b', NOW + 8 * MIN).action, 'none', 'room-b 从零数起')
  assert.equal(q.phaseOf('room-b'), 'counting')
})
