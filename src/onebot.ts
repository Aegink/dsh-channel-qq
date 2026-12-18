/** OneBot v11 WebSocket transport: forward client and reverse server, echo-based API calls. */

import http from 'node:http'
import { EventEmitter } from 'node:events'
import WebSocket, { WebSocketServer, type RawData } from 'ws'
import type { ConnectionConfig } from './config.js'
import type { OneBotActionPayload, OneBotApiResponse, OneBotEvent } from './types.js'

const MAX_RECONNECT_DELAY_MS = 60_000

/** 连续离线多久之后开始告警（几秒的抖动不报）。 */
const OFFLINE_ALERT_AFTER_MS = 5 * 60_000
/** 同一条离线告警的最小重复间隔。 */
const OFFLINE_ALERT_EVERY_MS = 30 * 60_000

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  /** 流式动作：收齐所有 mid-frame，直到终帧（data.type=response/error）。 */
  frames?: unknown[]
}

/** Port parsed from a ws://…:port URL (reverse mode binds it; forward mode dials it). */
export function urlPort(url: string, fallback: number): number {
  try {
    return Number(new URL(url).port) || fallback
  } catch {
    return fallback
  }
}

export class OneBotClient extends EventEmitter {
  private ws: WebSocket | null = null
  private reverseServer: http.Server | null = null
  private pending = new Map<string, PendingRequest>()
  private echoSeq = 0
  private reconnectAttempts = 0
  /** 断线从什么时候开始（Unix ms）；连上就清空。 */
  private outageSince: number | null = null
  /** 上一次「离线告警」写日志的时间（同一条 30 分钟只说一次）。 */
  private lastOutageLogAt = 0
  /** 最近一次连接失败的原因：用来把「没启动」和「未登录」分开。 */
  private lastLinkError: string | null = null
  /** 是否真的收到过帧（"链路就绪"以它为准，而不是 socket OPEN）。 */
  private live = false
  private reconnectTimer: NodeJS.Timeout | null = null
  private heartbeatTimer: NodeJS.Timeout | null = null
  private lastPongAt = Date.now()
  private closed = false
  selfId: number | null = null

  constructor(
    private connection: ConnectionConfig,
    private accessToken: string | undefined,
    private readonly log: (line: string) => void,
  ) {
    super()
  }

  start(): void {
    this.closed = false
    if (this.connection.mode === 'reverse') {
      this.startReverseServer(urlPort(this.connection.url, 8082))
    } else {
      this.connectForward()
    }
  }

  stop(): void {
    this.closed = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.clearPending(new Error('channel stopped'))
    this.ws?.close(1000, 'channel stopped')
    this.ws = null
    this.reverseServer?.close()
    this.reverseServer = null
  }

  /**
   * Swap transport (forward/reverse, URL, token) without recreating the client.
   *
   * The admin panel changes these live. Rebuilding the client instead would
   * strand every other object: `OutboundQueue`, the bridge and all 88 tools
   * captured this instance at init and would keep sending through a dead
   * socket. So the socket is torn down and re-dialled in place.
   */
  reconnect(connection: ConnectionConfig, accessToken: string | undefined): void {
    this.stop()
    this.connection = connection
    this.accessToken = accessToken
    this.reconnectAttempts = 0
    this.lastPongAt = Date.now()
    this.start()
    this.log(`transport switched to mode=${connection.mode} url=${connection.url} (token ${accessToken ? 'set' : 'none'})`)
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  /**
   * 最近一次收到任何帧的时间（Unix ms）。
   *
   * 健康探针用它回答"链路还活着吗"的接收侧：`isConnected()` 只看 socket 状态，
   * 而 NapCat 的登录态假活时 socket 照样是 OPEN（2026-10-19 事故）。心跳/事件
   * 帧都会刷新这个值，所以它可以作为一个廉价的旁证（不替代 `get_status` 往返）。
   */
  lastActivityAt(): number {
    return this.lastPongAt
  }

  /** One OneBot API call; resolves with `data` on ok, rejects on failure or timeout. */
  async call(action: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<unknown> {
    await this.waitConnected(action)
    const echo = `dsh-qq-${Date.now()}-${this.echoSeq++}`
    const payload: OneBotActionPayload = { action, params, echo }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo)
        reject(new Error(`QQ API ${action} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(echo, { resolve, reject, timer })
      this.ws!.send(JSON.stringify(payload))
    })
  }

  /** Multi-frame Stream API action (SnowLuma stream-action): resolves with all data frames on terminal frame. */
  async callStream(action: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<unknown[]> {
    await this.waitConnected(action)
    const echo = `dsh-qq-${Date.now()}-${this.echoSeq++}`
    const payload: OneBotActionPayload = { action, params, echo }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo)
        reject(new Error(`QQ API ${action} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      const frames: unknown[] = []
      this.pending.set(echo, {
        resolve: (value) => resolve(value as unknown[]),
        reject,
        timer,
        frames,
      })
      this.ws!.send(JSON.stringify(payload))
    })
  }

  /** Brief reconnect grace: a dropped socket usually comes back within a few seconds (up to 12s). */
  private async waitConnected(action: string): Promise<void> {
    if (this.isConnected()) return
    const deadline = Date.now() + 12_000
    while (!this.isConnected() && Date.now() < deadline && !this.closed) {
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    if (!this.isConnected()) throw new Error(`QQ not connected (action ${action} dropped)`)
  }

  private handleFrame(raw: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    const payload = parsed as Partial<OneBotApiResponse> & Partial<OneBotEvent>
    if (typeof payload.echo === 'string' && this.pending.has(payload.echo)) {
      const entry = this.pending.get(payload.echo)!
      if (entry.frames !== undefined) {
        entry.frames.push(payload.data)
        const data = payload.data as { type?: unknown } | null | undefined
        const terminal = typeof data === 'object' && data !== null && (data.type === 'response' || data.type === 'error')
        const failed = payload.status === 'failed' || (typeof payload.retcode === 'number' && payload.retcode !== 0)
        if (failed) {
          this.pending.delete(payload.echo)
          clearTimeout(entry.timer)
          entry.reject(new Error(`QQ API failed: ${payload.msg ?? payload.wording ?? `retcode ${payload.retcode}`}`))
        } else if (terminal) {
          this.pending.delete(payload.echo)
          clearTimeout(entry.timer)
          entry.resolve(entry.frames)
        }
        return
      }
      this.pending.delete(payload.echo)
      clearTimeout(entry.timer)
      if (payload.status === 'ok' || payload.retcode === 0) entry.resolve(payload.data)
      else entry.reject(new Error(`QQ API failed: ${payload.msg ?? payload.wording ?? `retcode ${payload.retcode}`}`))
      return
    }
    if ((payload as OneBotEvent).post_type === 'meta_event') return // heartbeats & lifecycle bookkeeping
    this.emit('event', parsed as OneBotEvent)
  }

  private bindSocket(ws: WebSocket, label: string): void {
    this.ws = ws
    this.reconnectAttempts = 0
    // **不要**在这里清离线计时：docker-proxy 会替未登录的协议端接受 TCP，于是
    // 'open' 每次都触发、socket 随即被关。以"打开"为准会让离线计时永远归零，
    // 告警就永远不触发（2026-10-31 实测）。以**收到帧**为准，见 noteAlive()。
    this.log(`${label} socket open`)
    ws.on('pong', () => {
      this.lastPongAt = Date.now()
      this.noteAlive()
    })
    ws.on('message', (data: RawData) => {
      this.lastPongAt = Date.now()
      this.noteAlive()
      this.handleFrame(data.toString())
    })
    ws.on('close', (code, reason) => {
      this.log(`${label} closed: code=${code} reason=${reason.toString() || 'none'}`)
      // A replaced socket's close must not clear the live replacement.
      if (this.ws !== ws) return
      this.live = false
      if (this.connection.mode === 'reverse') {
        this.ws = null
        this.clearPending(new Error('QQ socket closed'))
        this.emit('disconnect')
        this.log('等待协议端重新连进来…')
      } else {
        this.scheduleReconnect()
      }
    })
    ws.on('error', (err: Error) => {
      this.log(`${label} error: ${err.message}`)
    })
  }

  private connectForward(): void {
    if (this.closed) return
    const headers: Record<string, string> = {}
    if (this.accessToken) headers.Authorization = `Bearer ${this.accessToken}`
    this.log(`dialling 协议端 at ${this.connection.url}`)
    const ws = new WebSocket(this.connection.url, { headers })
    ws.on('open', () => {
      this.bindSocket(ws, 'forward WS')
      this.startHeartbeat()
    })
    ws.on('error', (err: Error) => {
      this.lastLinkError = err.message
      this.scheduleReconnect()
    })
  }

  private startReverseServer(port: number): void {
    if (this.reverseServer) return
    const server = http.createServer((_req, res) => {
      res.writeHead(404).end()
    })
    const wss = new WebSocketServer({ server, perMessageDeflate: false })
    wss.on('connection', (ws, req) => {
      const ip = req.socket.remoteAddress ?? 'unknown'
      if (this.accessToken && req.headers.authorization !== `Bearer ${this.accessToken}`) {
        this.log(`reverse WS auth failed from ${ip}`)
        ws.close(1008, 'Unauthorized')
        return
      }
      if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.close(1000, 'replaced by a newer connection')
      this.bindSocket(ws, `reverse WS (${ip})`)
      this.startHeartbeat()
    })
    wss.on('error', (err: Error) => this.log(`reverse WS server error: ${err.message}`))
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        this.log(`port ${port} busy; retrying in 2s`)
        setTimeout(() => {
          if (!this.closed) {
            this.reverseServer = null
            this.startReverseServer(port)
          }
        }, 2_000)
        return
      }
      this.log(`reverse WS http error: ${err.message}`)
    })
    // Bind dual-stack (no host): NapCat dials `ws://localhost:8082`, which may
    // resolve to ::1 or 127.0.0.1 depending on DNS order; both must answer.
    server.listen(port)
    this.reverseServer = server
    this.log(`reverse WS server listening on [::]:${port} + 127.0.0.1:${port} (协议端应拨这个地址)`)
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    // TCP half-open guard: NapCat's socket can die without a FIN (sleep,
    // network switch). Track pongs; a silent socket gets torn down so the
    // reverse server accepts a fresh dial instead of holding a zombie.
    this.lastPongAt = Date.now()
    this.heartbeatTimer = setInterval(() => {
      if (this.ws?.readyState !== WebSocket.OPEN) return
      if (Date.now() - this.lastPongAt > 65_000) {
        this.log('heartbeat: no pong for 65s, tearing down dead socket')
        try { this.ws.terminate() } catch { /* closing anyway */ }
        return
      }
      this.ws.ping()
    }, 30_000)
  }

  /**
   * 当前离线状态：给后台面板与日志用（连上就返回 null）。
   *
   * `hint` 把两种完全不同的故障分开——2026-10-31 的教训：协议端端口有人接、
   * 但里面没登录，和协议端根本没起来，从外面看都只是"连不上"。
   */
  outage(): { sinceMs: number; attempts: number; hint: string } | null {
    // 不看 `isConnected()`：假连接（TCP 通、协议端没登录）也是一瞬间的 OPEN。
    if (this.outageSince === null) return null
    return {
      sinceMs: Math.max(0, Date.now() - this.outageSince),
      attempts: this.reconnectAttempts,
      hint: outageHint(this.lastLinkError),
    }
  }

  /** 真的收到东西了：此刻才算"连上"，清掉离线计时与失败原因。 */
  private noteAlive(): void {
    this.outageSince = null
    this.lastLinkError = null
    // 只有**真的收到帧**才算"QQ 链路就绪"。TCP 打开不算：未登录的协议端会被
    // docker-proxy 代接，open 完立刻断，那种"连上了"是假的（会打出假的 QQ link ready）。
    if (this.live) return
    this.live = true
    this.emit('connect')
  }

  /** 记下离线起点；离线够久就说一句人话（同一条 30 分钟只说一次，不刷屏）。 */
  private markOffline(): void {
    const now = Date.now()
    this.outageSince ??= now
    if (now - this.outageSince < OFFLINE_ALERT_AFTER_MS) return
    if (now - this.lastOutageLogAt < OFFLINE_ALERT_EVERY_MS) return
    this.lastOutageLogAt = now
    const seconds = Math.round((now - this.outageSince) / 1000)
    this.log(`QQ 已离线 ${seconds}s（重连 ${this.reconnectAttempts} 次）：${outageHint(this.lastLinkError)}`)
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return
    this.markOffline()
    const delay = Math.min(1_000 * 2 ** this.reconnectAttempts++, MAX_RECONNECT_DELAY_MS)
    this.log(`reconnecting in ${delay}ms`)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connectForward()
    }, delay)
  }

  private clearPending(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }
}

/**
 * 把连接失败翻译成一句人话。
 *
 * - `ECONNREFUSED` = 没人监听：协议端/容器没起来；
 * - 能连上却马上被关 = 端口有人接但里面没有登录态：SnowLuma 停在登录页时不会
 *   启动 OneBot 端口，而 docker-proxy 仍占着宿主端口，于是表现为"连上就断"
 *   （2026-10-31：QQ 掉线 16 小时，日志只有 reconnecting，看不出是这个原因）。
 */
function outageHint(error: string | null): string {
  if (error !== null && /ECONNREFUSED|EHOSTUNREACH|ENOTFOUND|ETIMEDOUT/i.test(error)) {
    return '协议端没有在监听（NapCat/SnowLuma 的容器或进程没起来）'
  }
  return '协议端端口有人接但没有应答——多半是 QQ 未登录（扫码登录后会自动恢复）'
}

/** 供测试使用：把连接失败翻译成人话（见上面的说明）。 */
export { outageHint }
