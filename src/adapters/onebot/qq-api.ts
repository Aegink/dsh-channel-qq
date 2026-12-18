/** OneBot v11 动作门面的**实现**（类型在 `ports/platform.ts`）。
 *
 * 为什么要有这一层：全仓原来有 **75 处** `client.call('字符串动作名', { 松散参数 })`，
 * 返回值靠 `as { file?: string }` 这类断言猜。代价有三个：
 *
 *   1. **换协议不可能评估**。`R8` 里讨论过换 NapCat 版本或换 SnowLuma——
 *      要判断能不能换，第一个问题就是"我们到底用了哪些动作、各自的参数与返回
 *      是什么形状"。散在 12 个文件里的字符串回答不了这个问题，一张方法表可以。
 *   2. **拼错动作名只会在运行时暴露**，而且是在群里发消息的那条路径上。
 *   3. **没法造假件测**。有门面之后，测试只要实现这个接口，就能在没有 QQ、
 *      没有 WebSocket 的情况下跑完整条业务路径。
 *
 * 设计取舍：
 *   - 门面**只做形状**，不做策略（不做重试、限速、窗口校验——那些在出站层与守卫里）；
 *   - 参数与返回值都按 OneBot v11 的名义类型声明，**不吞失败**：`call()` 本来就
 *     在 `status !== 'ok'` 时抛错，门面沿用这个语义；
 *   - 返回类型尽量窄（`{ file?: string; url?: string }` 这种），把 `as` 断言
 *     收进 `ports/platform.ts` 那一个文件——05 §6
 *     的迁移判据是"adapters 之外零字符串动作名"；
 *   - 类型描述的是**各动作的 `data` 形状**，不是 OneBot 的应答信封：
 *     `OneBotClient.call()` 成功时解析 `payload.data`、失败时 reject
 *     （`onebot.ts` 的 `handleFrame`）。这一点写错过，代价见 B13——读
 *     `result.data.message_id` 多读了一层，于是 sent-log 里 50 条记录的
 *     `messageId` 全是 null。
 *
 * 覆盖范围：当前用到的 34 个动作。宿主自带的动作（如 `get_status`）不走这里。
 */

import type { OneBotClient } from '../../onebot.js'
import { fileActions } from './qq-files.js'
import type {
  ActionAck, CustomFaceDetail, EssenceEntry, FetchedMessage, ForwardNode, FriendInfo,
  ForwardMsgBody, GroupHonorInfo, GroupInfo, GroupMemberInfo, ImageFile, LoginInfo, QQApi, RecordFile, SendResult, StrangerInfo,
} from '../../ports/platform.js'

// 类型从端口转发出来，调用方既可以 import 端口，也可以继续从这里拿。
export type {
  ActionAck, CustomFaceDetail, EssenceEntry, FetchedMessage, ForwardNode, FriendInfo,
  GroupHonorInfo, GroupInfo, GroupMemberInfo, ImageFile, LoginInfo, QQApi, RecordFile, SendResult,
}
export type { FileEntry, FileUrl, GroupFileSystemInfo } from '../../ports/platform.js'

/** 把字符串动作名与松散参数收敛到一个地方。 */

/** 统一转发的签名；超时与错误语义与 `OneBotClient.call` 一致。 */
type Call = <T>(action: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>

type BasicMessageSlice = Pick<
  QQApi,
  | 'sendGroupMessage' | 'sendPrivateMessage' | 'sendTo' | 'getMessage' | 'deleteMessage'
  | 'getImage' | 'getRecord' | 'getFile' | 'getForwardMsg' | 'getStrangerInfo' | 'invokeSnowluma'
>
type CustomFaceSlice = Pick<
  QQApi,
  | 'fetchCustomFace' | 'sendCustomFace' | 'addCustomFace' | 'deleteCustomFace'
  | 'modifyCustomFace' | 'moveCustomFaceToFront'
>
type PresenceSlice = Pick<
  QQApi,
  | 'setOnlineStatus' | 'setDiyOnlineStatus' | 'setGroupReaction'
  | 'getGroupHonorInfo' | 'getGroupAtAllRemain' | 'sendLike' | 'getStatus'
>
type SocialRequestSlice = Pick<
  QQApi,
  | 'setFriendAddRequest' | 'setGroupAddRequest' | 'getUnidirectionalFriendList' | 'checkUrlSafely'
>
type MessageSlice = BasicMessageSlice & CustomFaceSlice & PresenceSlice & SocialRequestSlice

type GroupSlice = Pick<
  QQApi,
  | 'getGroupList' | 'getGroupInfo' | 'getGroupMemberInfo' | 'getFriendList' | 'groupPoke' | 'setGroupCard'
  | 'setGroupBan' | 'setGroupKick' | 'setGroupWholeBan' | 'setGroupAdmin'
  | 'setEssence' | 'deleteEssence' | 'getEssenceList'
>

type VoiceSlice = Pick<QQApi, 'canSendRecord' | 'getAiRecord' | 'sendGroupAiRecord'>

/** 交互提示：输入状态与消息表情回应（A1）。 */
type InteractionSlice = Pick<
  QQApi,
  | 'setInputStatus' | 'setMessageEmojiLike' | 'getLoginInfo' | 'sendGroupForward' | 'sendPrivateForward'
  | 'getGroupMsgHistory' | 'getFriendMsgHistory' | 'getVoiceText' | 'ocrImage'
>

/** 消息收发与"取一个东西"。 */
function basicMessageActions(call: Call): BasicMessageSlice {
  return {
    sendGroupMessage: (groupId, message) => call<SendResult>('send_group_msg', { group_id: groupId, message }),
    sendPrivateMessage: (userId, message) => call<SendResult>('send_private_msg', { user_id: userId, message }),
    sendTo: (isGroup, target, message) => (isGroup
      ? call<SendResult>('send_group_msg', { group_id: target, message })
      : call<SendResult>('send_private_msg', { user_id: target, message })),
    getMessage: (messageId) => call<FetchedMessage>('get_msg', { message_id: messageId }, 8_000),
    deleteMessage: (messageId) => call<ActionAck>('delete_msg', { message_id: messageId }),
    getImage: (file) => call<ImageFile>('get_image', { file }, 15_000),
    // SnowLuma 2.0.3 的 get_record 只认 file/file_id；先从 get_msg 里取出语音段的 file
    // 再调 get_record。找不到时仍发 message_id 兜底（NapCat 风格实现可直接用）。
    getRecord: async (messageId, outFormat) => {
      let file = ''
      try {
        const msg = await call<FetchedMessage>('get_msg', { message_id: messageId }, 8_000)
        for (const seg of Array.isArray(msg?.message) ? msg.message : []) {
          if (seg?.type !== 'record') continue
          const data = (seg.data ?? {}) as { file?: unknown; file_id?: unknown }
          const candidate = typeof data.file === 'string' ? data.file : typeof data.file_id === 'string' ? data.file_id : ''
          if (candidate !== '') { file = candidate; break }
        }
      } catch {
        // 让 get_record 自己报出原始错误，而不是把 get_msg 的失败吞成另一种形状。
      }
      return call<RecordFile>(
        'get_record',
        {
          ...(file === '' ? { message_id: messageId } : { file }),
          ...(outFormat === undefined ? {} : { out_format: outFormat }),
        },
        30_000,
      )
    },
    getFile: (fileId) => call<RecordFile>('get_file', { file_id: fileId }, 20_000),
    // SnowLuma 优先认 id（容器 id 常为 base64 串，不是数字 message_id）；两者都带给兼容实现。
    getForwardMsg: (forwardId) => call<ForwardMsgBody>('get_forward_msg', { id: forwardId, message_id: forwardId }, 15_000),
    getStrangerInfo: (userId) => call<StrangerInfo>('get_stranger_info', { user_id: userId }, 10_000),
    // 全量动作桥：动作名来自 snowluma-catalog 的数据，参数由 SnowLuma schema 校验。
    invokeSnowluma: (action, params) => call<unknown>(action, params ?? {}, 120_000),
  }
}

/** 收藏表情（SnowLuma 2.0.3：详情列表 + emoji_id/MD5 发送 + 增删改）。 */
function customFaceActions(call: Call): CustomFaceSlice {
  return {
    // SnowLuma 的 fetch_custom_face 返回字符串数组；详情用 fetch_custom_face_detail。
    fetchCustomFace: (count) => call<CustomFaceDetail[]>(
      'fetch_custom_face_detail', count === undefined ? {} : { count },
    ),
    sendCustomFace: (emojiId, isGroup, target, replyTo) => call<ActionAck>('send_custom_face', {
      emoji_id: emojiId,
      ...(isGroup ? { group_id: target } : { user_id: target }),
      ...(replyTo === undefined ? {} : { reply_to: replyTo }),
    }),
    addCustomFace: (file) => call<{ emoji_id?: string }>('add_custom_face', { file }, 60_000),
    deleteCustomFace: (emojiId) => call<ActionAck>('delete_custom_face', { emoji_id: emojiId }),
    modifyCustomFace: (emojiId, desc) => call<ActionAck>('modify_custom_face', { emoji_id: emojiId, desc }),
    moveCustomFaceToFront: (emojiId) => call<ActionAck>('move_custom_face_to_front', { emoji_id: emojiId }),
  }
}

/** 在线状态、表情回应、群荣誉、点赞与健康探针。 */
function presenceActions(call: Call): PresenceSlice {
  return {
    setOnlineStatus: (status) => call<ActionAck>('set_online_status', { status }),
    // SnowLuma 2.0.3 读 wording/face_type（content 是旧字段名，保留给兼容实现）。
    setDiyOnlineStatus: (faceId, content) => call<ActionAck>(
      'set_diy_online_status', { face_id: faceId, face_type: 1, wording: content, content },
    ),
    // SnowLuma 2.0.3 读 code/is_set（emoji_id/set 是另一套别名，保留给兼容实现）。
    setGroupReaction: (groupId, messageId, emojiId, remove) => call<ActionAck>(
      'set_group_reaction',
      {
        group_id: groupId,
        message_id: messageId,
        code: emojiId,
        is_set: remove !== true,
        emoji_id: emojiId,
        set: remove !== true,
      },
    ),
    getGroupHonorInfo: (groupId, type) => call<GroupHonorInfo>(
      'get_group_honor_info', { group_id: groupId, ...(type === undefined ? {} : { type }) },
    ),
    getGroupAtAllRemain: (groupId) => call<{ can_at_all?: boolean; remain_at_all_count_for_group?: number; remain_at_all_count_for_uin?: number }>(
      'get_group_at_all_remain', { group_id: groupId },
    ),
    // 不钳制上限：clamp 到 10 是 tools.ts 的业务规则，门面只做转发。
    sendLike: (userId, times) => call<ActionAck>('send_like', { user_id: userId, times: times ?? 1 }),
    // 健康探针专用：短超时——探针本身就是"现在还能不能通"，卡 30 秒没有意义。
    getStatus: () => call<{ online?: boolean; good?: boolean }>('get_status', {}, 5_000),
  }
}

/** 好友/群邀请审批、单向好友、链接安检。 */
function socialRequestActions(call: Call): SocialRequestSlice {
  return {
    // SnowLuma 的 set_friend_add_request 只认 flag/approve；remark 会被忽略（NapCat 可能用）。
    setFriendAddRequest: (flag, approve, remark) => call<ActionAck>(
      'set_friend_add_request', { flag, approve, ...(remark === undefined ? {} : { remark }) },
    ),
    setGroupAddRequest: (flag, approve, reason) => call<ActionAck>(
      'set_group_add_request', { flag, approve, ...(reason === undefined ? {} : { reason }) },
    ),
    getUnidirectionalFriendList: async () => {
      const raw = await call<unknown>('get_unidirectional_friend_list', {})
      const list = Array.isArray(raw)
        ? raw
        : (typeof raw === 'object' && raw !== null && Array.isArray((raw as { list?: unknown }).list)
          ? (raw as { list: unknown[] }).list
          : [])
      return { list: list.map(normalizeUnidirectionalEntry) }
    },
    checkUrlSafely: (url) => call<{ level?: number | string; message?: string }>('check_url_safely', { url }),
  }
}

function messageActions(call: Call): MessageSlice {
  return {
    ...basicMessageActions(call),
    ...customFaceActions(call),
    ...presenceActions(call),
    ...socialRequestActions(call),
  }
}

/** 群/好友信息、群管理、群精华。 */
function groupActions(call: Call): GroupSlice {
  return {
    getGroupList: () => call<GroupInfo[]>('get_group_list', {}, 8_000),
    getGroupInfo: (groupId) => call<GroupInfo>('get_group_info', { group_id: groupId, no_cache: false }, 8_000),
    getGroupMemberInfo: (groupId, userId) =>
      call<GroupMemberInfo>('get_group_member_info', { group_id: groupId, user_id: userId, no_cache: false }),
    getFriendList: () => call<FriendInfo[]>('get_friend_list', {}, 8_000),
    groupPoke: (groupId, userId) => call<ActionAck>('group_poke', { group_id: groupId, user_id: userId }),
    setGroupCard: (groupId, userId, card) =>
      call<ActionAck>('set_group_card', { group_id: groupId, user_id: userId, card }),

    setGroupBan: (groupId, userId, durationSeconds) =>
      call<ActionAck>('set_group_ban', { group_id: groupId, user_id: userId, duration: durationSeconds }),
    setGroupKick: (groupId, userId, rejectAddRequest) => call<ActionAck>('set_group_kick', {
      group_id: groupId, user_id: userId, reject_add_request: rejectAddRequest === true,
    }),
    setGroupWholeBan: (groupId, enable) =>
      call<ActionAck>('set_group_whole_ban', { group_id: groupId, enable }),
    setGroupAdmin: (groupId, userId, enable) =>
      call<ActionAck>('set_group_admin', { group_id: groupId, user_id: userId, enable }),

    setEssence: (messageId) => call<ActionAck>('set_essence_msg', { message_id: messageId }),
    deleteEssence: (messageId) => call<ActionAck>('delete_essence_msg', { message_id: messageId }),
    getEssenceList: (groupId) => call<EssenceEntry[]>('get_essence_msg_list', { group_id: groupId }),
  }
}

/** AI 语音（NapCat 扩展）。 */
function voiceActions(call: Call): VoiceSlice {
  const aiRecord = (groupId: number, character: string, text: string): Record<string, unknown> =>
    ({ character: String(character), group_id: String(groupId), text: String(text) })
  return {
    canSendRecord: () => call<{ yes?: boolean }>('can_send_record', {}),
    getAiRecord: (groupId, character, text) => call<RecordFile>('get_ai_record', aiRecord(groupId, character, text), 60_000),
    sendGroupAiRecord: (groupId, character, text) =>
      call<SendResult>('send_group_ai_record', aiRecord(groupId, character, text), 60_000),
  }
}

/** 交互提示：输入状态与消息表情回应（A1）。 */
function interactionActions(call: Call): InteractionSlice {
  return {
    // SnowLuma v2.1.0 `set_input_status`：event_type 1 = 正在输入、0 = 取消。
    setInputStatus: (userId, eventType) =>
      call<ActionAck>('set_input_status', { user_id: userId, event_type: eventType }),
    // SnowLuma v2.1.0 `set_msg_emoji_like`：emoji_id 是字符串，set=false 撤销。
    setMessageEmojiLike: (messageId, emojiId, enable) =>
      call<ActionAck>('set_msg_emoji_like', { message_id: messageId, emoji_id: emojiId, set: enable }),
    getLoginInfo: () => call<LoginInfo>('get_login_info', {}, 8_000),
    // SnowLuma v2.1.0：messages 是 node 段数组；节点里的 content 是普通消息段。
    sendGroupForward: (groupId, nodes) =>
      call<SendResult>('send_group_forward_msg', { group_id: groupId, messages: nodes }, 30_000),
    sendPrivateForward: (userId, nodes) =>
      call<SendResult>('send_private_forward_msg', { user_id: userId, messages: nodes }, 30_000),
    getGroupMsgHistory: (groupId, count, messageId, reverseOrder) => call<{ messages?: FetchedMessage[] }>(
      'get_group_msg_history',
      {
        group_id: groupId,
        count,
        ...(messageId === undefined ? {} : { message_id: messageId }),
        ...(reverseOrder === undefined ? {} : { reverse_order: reverseOrder }),
      },
      20_000,
    ),
    getFriendMsgHistory: (userId, count, messageId, reverseOrder) => call<{ messages?: FetchedMessage[] }>(
      'get_friend_msg_history',
      {
        user_id: userId,
        count,
        ...(messageId === undefined ? {} : { message_id: messageId }),
        ...(reverseOrder === undefined ? {} : { reverse_order: reverseOrder }),
      },
      20_000,
    ),
    // SnowLuma：fetch_ptt_text（NapCat 同名），返回 { text }。
    getVoiceText: (messageId) => call<{ text?: string }>('fetch_ptt_text', { message_id: messageId }, 15_000),
    ocrImage: (image) => call<{ texts?: Array<{ text?: string }>; language?: string }>('ocr_image', { image }, 20_000),
  }
}

/** 单向好友条目：SnowLuma 直接把 OIDB 的 `rpt_block_list` 数组透出，字段名可能是 uin/uid/uint64_uin。 */
function normalizeUnidirectionalEntry(item: unknown): { user_id?: number; nickname?: string; source?: string } {
  if (typeof item === 'number' || typeof item === 'string') {
    const id = Number(item)
    return Number.isFinite(id) && id > 0 ? { user_id: id } : {}
  }
  if (typeof item !== 'object' || item === null) return {}
  const o = item as Record<string, unknown>
  const rawId = o.user_id ?? o.uin ?? o.uid ?? o.uint64_uin ?? o.userId
  const id = Number(rawId)
  const nickname = typeof o.nickname === 'string' ? o.nickname : typeof o.name === 'string' ? o.name : undefined
  const source = typeof o.source === 'string' ? o.source : undefined
  return {
    ...(Number.isFinite(id) && id > 0 ? { user_id: id } : {}),
    ...(nickname === undefined ? {} : { nickname }),
    ...(source === undefined ? {} : { source }),
  }
}

export function createQQApi(client: OneBotClient): QQApi {
  const call: Call = (action, params = {}, timeoutMs) => client.call(action, params, timeoutMs) as never
  return {
    ...messageActions(call),
    ...groupActions(call),
    ...fileActions(call),
    ...voiceActions(call),
    ...interactionActions(call),
    invokeSnowlumaStream: (action, params) => client.callStream(action, params ?? {}, 120_000),
  }
}
