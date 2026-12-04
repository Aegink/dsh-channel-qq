/** 会话体积看门狗：什么时候该给会话「换血」。
 *
 * 纯函数，方便在测试里把边界钉死。阈值来自**模型声明的窗口**（不是估算的
 * 默认值）：窗口没声明时不做判断——宁可不换，也不要在错误的尺寸上误杀历史。
 */

/** 阈值比例的合法范围：太低会频繁换血，太高来不及。 */
export const MIN_RATIO = 0.1
export const MAX_RATIO = 0.95

/**
 * 这个会话是不是该换血了？
 *
 * @param tokens 当前会话的请求 token 估算（tokenMeter 的结果）
 * @param contextWindow 路由模型声明的上下文窗口；未知时传 null
 * @param ratio 触发比例（`sessionReset.thresholdRatio`）
 */
export function shouldResetSession(
  tokens: number,
  contextWindow: number | null,
  ratio: number,
): boolean {
  if (contextWindow === null || !Number.isFinite(contextWindow) || contextWindow <= 0) return false
  if (!Number.isFinite(tokens) || tokens <= 0) return false
  const clamped = Number.isFinite(ratio) ? Math.min(Math.max(ratio, MIN_RATIO), MAX_RATIO) : 0.7
  return tokens >= contextWindow * clamped
}

/** 错误文本是不是「上下文/请求被上游拒绝」这一类（网关会把它包成 bad_response_status_code）。 */
export function looksLikeOverflow(detail: string): boolean {
  return /bad_response_status_code|context[ _-]?length|maximum context|too many tokens|CONTEXT_WINDOW_EXCEEDED/i.test(detail)
}

/**
 * 额度类错误（429 / quota / insufficient）是不是"可能因请求太大"。
 *
 * 与 `looksLikeOverflow` 的分工：context 类错误明确指向会话体积；额度类错误
 * 两种可能都有（供应商真没额度 / 大请求先撞限频线）——后者换血有用、前者没用，
 * 所以额度类走**单独的状态机**（见 `QuotaBloodletting`）：换血试一次，
 * 救不了就升级通知，绝不循环丢上下文。
 */
export function looksLikeQuotaExhaustion(detail: string): boolean {
  if (looksLikeOverflow(detail)) return false
  return /\b429\b|quota|insufficient/i.test(detail)
}

/** 额度类错误的处置阶段（每房间独立）。 */
export type QuotaPhase = 'counting' | 'verifying' | 'escalated'

/** 状态机的一次裁决：要不要自动换血 / 要不要升级通知主人。 */
export type QuotaDecision = { readonly action: 'none' } | { readonly action: 'bloodlet' } | { readonly action: 'escalate' }

/**
 * 额度类故障的自动处置状态机（方案 A，2026-11-21 事故落地）。
 *
 *   - **counting**：连续 `limit` 次（默认 6 ≈ 1 小时的巡逻周期）→ **bloodlet**
 *     （自动换血一次，带备份），进入 verifying；
 *   - **verifying**（20 分钟窗口）：换血后 2 次内又 429 → **escalate**（判定
 *     供应商额度耗尽，通知主人，24 小时静默）——换血救不了的问题，绝不能
 *     循环丢上下文；窗口内没有新错误 → 换血有效，回 counting；
 *   - **escalated**：24 小时内静默（告知已发，人才能解决），之后回 counting。
 *
 * R8：不读时钟，`now` 每次注入；每房间独立。
 */
export class QuotaBloodletting {
  private readonly state = new Map<string, {
    phase: QuotaPhase
    count: number
    at: number
    verifyUntil: number
    escalatedAt: number
  }>()

  constructor(
    private readonly limit = 6,
    private readonly verifyMs = 20 * 60_000,
    private readonly escalateMs = 24 * 60 * 60_000,
  ) {}

  hit(room: string, now: number): QuotaDecision {
    const row = this.state.get(room)
    if (row === undefined) {
      this.state.set(room, { phase: 'counting', count: 1, at: now, verifyUntil: 0, escalatedAt: 0 })
      return { action: 'none' }
    }
    // escalated 静默期：通知已发，24 小时内不再动；到期回 counting 重新计数。
    if (row.phase === 'escalated') {
      if (now - row.escalatedAt < this.escalateMs) return { action: 'none' }
      this.state.set(room, { phase: 'counting', count: 1, at: now, verifyUntil: 0, escalatedAt: row.escalatedAt })
      return { action: 'none' }
    }
    // verifying：窗口内的失败是在验证换血效果。
    if (row.phase === 'verifying') {
      if (now > row.verifyUntil) {
        // 窗口干净地过去（这条是窗口后的第一个错误）→ 换血有效，从头数。
        this.state.set(room, { phase: 'counting', count: 1, at: now, verifyUntil: 0, escalatedAt: 0 })
        return { action: 'none' }
      }
      row.count += 1
      if (row.count >= 2) {
        row.phase = 'escalated'
        row.escalatedAt = now
        return { action: 'escalate' }
      }
      return { action: 'none' }
    }
    // counting：累计到 limit 次就放一次血。
    row.count += 1
    row.at = now
    if (row.count >= this.limit) {
      row.phase = 'verifying'
      row.verifyUntil = now + this.verifyMs
      row.count = 0
      return { action: 'bloodlet' }
    }
    return { action: 'none' }
  }

  /** 换血成功落地的当下复位（调用方在换血完成后调；状态进 verifying）。 */
  bloodletDone(room: string, now: number): void {
    const row = this.state.get(room)
    if (row !== undefined && row.phase === 'verifying') {
      row.verifyUntil = Math.max(row.verifyUntil, now + this.verifyMs)
    }
  }

  /** 关着时清掉该房间的计数（回开时从零数起）。 */
  reset(room: string): void {
    this.state.delete(room)
  }

  phaseOf(room: string): QuotaPhase | null {
    return this.state.get(room)?.phase ?? null
  }
}

/** 连续同类错误的判定器：窗口内累计到 limit 次才返回 true；触发后有冷却。 */
export class OverflowStreak {
  private readonly hits = new Map<string, { count: number; at: number }>()
  private readonly lastFire = new Map<string, number>()

  constructor(
    private readonly limit = 2,
    private readonly windowMs = 10 * 60_000,
    private readonly cooldownMs = 30 * 60_000,
  ) {}

  /**
   * 记一次错误；达到阈值且不在冷却期时返回 true。
   * @param now 当前时间（注入，测试可重放）
   */
  hit(room: string, now: number): boolean {
    const previous = this.hits.get(room)
    const count = previous === undefined || now - previous.at > this.windowMs ? 1 : previous.count + 1
    this.hits.set(room, { count, at: now })
    if (count < this.limit) return false
    const fired = this.lastFire.get(room)
    if (fired !== undefined && now - fired < this.cooldownMs) return false
    this.lastFire.set(room, now)
    this.hits.delete(room)
    return true
  }

  /** 换血成功后清掉计数。 */
  clear(room: string): void {
    this.hits.delete(room)
  }
}

/** 换血指令的目标（2026-11-21 扩展：之前只能换主人自己的私聊）。 */
export type ResetTarget =
  | { readonly kind: 'self' }
  | { readonly kind: 'group'; readonly groupId: number }
  | { readonly kind: 'all' }

/**
 * 管理员私聊里的换血指令解析：
 *   `/换血` `/换血 私聊` `/reset`        → 主人自己的私聊（旧行为）
 *   `/换血 群 1000000004`                 → 指定群的会话
 *   `/换血 全部`                          → 全部活跃 QQ 会话
 * 不认识的目标（乱写的参数）返回 null = 不是换血指令，交回正常流程。
 */
export function parseResetCommand(text: string): ResetTarget | null {
  const match = /^\/?(?:换血|重置会话|reset)(?:\s+([\s\S]+))?\s*$/i.exec(text.trim())
  if (match === null) return null
  const arg = (match[1] ?? '').trim()
  if (arg === '' || /^(私聊|self)$/i.test(arg)) return { kind: 'self' }
  if (/^(全部|all|一切)$/i.test(arg)) return { kind: 'all' }
  const group = /^(?:群|group)\s*([0-9]{5,12})$/i.exec(arg)
  if (group !== null) return { kind: 'group', groupId: Number(group[1]) }
  // 带了参数但不认识：按"不是指令"处理，避免把普通聊天误当换血。
  return null
}

/**
 * 定期换血：会话距上次换血超过 `maxAgeDays` 天就该重置。
 * `maxAgeDays <= 0` 表示关闭；未知上次时间（null）不触发。
 */
export function sessionExpired(lastResetAt: number | null, now: number, maxAgeDays: number): boolean {
  if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) return false
  if (lastResetAt === null || !Number.isFinite(lastResetAt)) return false
  return now - lastResetAt >= maxAgeDays * 24 * 60 * 60_000
}
