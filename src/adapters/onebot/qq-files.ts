/** 群文件与私聊文件动作（从 qq-api.ts 拆出，保持单文件 ≤400 行硬上限）。
 *
 * **SnowLuma 2.0.3 与 NapCat 的参数名并不相同**：建文件夹 SnowLuma 要 `name`
 * （NapCat 用 `folder_name`）、移动 SnowLuma 要 `parent_directory`/`target_directory`
 * （NapCat 用 `current_parent_directory`/`target_parent_directory`）。SnowLuma 的
 * 参数解析只读取 schema 声明的键、忽略多余键，所以这里两套别名同时带上——
 * 默认的 SnowLuma 能执行，NapCat 回滚也能读到它认识的键。`test/qq-api.test.ts`
 * 逐条钉住这些 wire 形状。
 */

import type {
  ActionAck, FileEntry, FileUrl, GroupFileSystemInfo, QQApi,
} from '../../ports/platform.js'

/** 统一转发的签名；与 qq-api.ts 的 Call 结构一致。 */
type Call = <T>(action: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>

type GroupFileReadSlice = Pick<
  QQApi,
  | 'getGroupRootFiles' | 'getGroupFilesByFolder' | 'getGroupFileSystemInfo' | 'getGroupFileUrl' | 'uploadGroupFile'
>
type GroupFileFolderSlice = Pick<
  QQApi,
  | 'createGroupFileFolder' | 'moveGroupFile' | 'renameGroupFile' | 'deleteGroupFile'
  | 'deleteGroupFileFolder' | 'renameGroupFileFolder'
>
type PrivateFileSlice = Pick<QQApi, 'getPrivateFileUrl' | 'uploadPrivateFile'>
type FileSlice = GroupFileReadSlice & GroupFileFolderSlice & PrivateFileSlice

function groupFileReadActions(call: Call): GroupFileReadSlice {
  return {
    getGroupRootFiles: (groupId) =>
      call<{ files?: FileEntry[]; folders?: FileEntry[] }>('get_group_root_files', { group_id: groupId }),
    getGroupFilesByFolder: (groupId, folderId) =>
      call<{ files?: FileEntry[]; folders?: FileEntry[] }>(
        'get_group_files_by_folder', { group_id: groupId, folder_id: folderId },
      ),
    getGroupFileSystemInfo: (groupId) =>
      call<GroupFileSystemInfo>('get_group_file_system_info', { group_id: groupId }),
    getGroupFileUrl: (groupId, fileId, busid) => call<FileUrl>(
      'get_group_file_url', { group_id: groupId, file_id: fileId, ...(busid === undefined ? {} : { busid }) },
    ),
    uploadGroupFile: (groupId, file, name, folderId) => call<ActionAck>(
      'upload_group_file',
      { group_id: groupId, file, name, ...(folderId === undefined ? {} : { folder_id: folderId }) },
      120_000,
    ),
  }
}

function groupFileFolderActions(call: Call): GroupFileFolderSlice {
  return {
    createGroupFileFolder: (groupId, folderName, parentId) => call<ActionAck>(
      'create_group_file_folder',
      {
        group_id: groupId,
        name: folderName,
        folder_name: folderName,
        parent_id: parentId ?? '/',
      },
    ),
    moveGroupFile: (groupId, fileId, currentParentDirectory, targetParentDirectory) => call<ActionAck>(
      'move_group_file',
      {
        group_id: String(groupId),
        file_id: String(fileId),
        parent_directory: currentParentDirectory,
        target_directory: targetParentDirectory,
        current_parent_directory: currentParentDirectory,
        target_parent_directory: targetParentDirectory,
      },
    ),
    renameGroupFile: (groupId, fileId, currentParentDirectory, newName) => call<ActionAck>(
      'rename_group_file',
      {
        group_id: String(groupId),
        file_id: String(fileId),
        current_parent_directory: currentParentDirectory,
        new_name: newName,
      },
    ),
    deleteGroupFile: (groupId, fileId) =>
      call<ActionAck>('delete_group_file', { group_id: groupId, file_id: String(fileId) }),
    deleteGroupFileFolder: (groupId, folderId) =>
      call<ActionAck>('delete_group_file_folder', { group_id: groupId, folder_id: String(folderId) }),
    renameGroupFileFolder: (groupId, folderId, newName) => call<ActionAck>(
      'rename_group_file_folder',
      {
        group_id: groupId,
        folder_id: String(folderId),
        new_folder_name: newName,
        name: newName,
      },
    ),
  }
}

function privateFileActions(call: Call): PrivateFileSlice {
  return {
    getPrivateFileUrl: (fileId) => call<FileUrl>('get_private_file_url', { file_id: String(fileId) }),
    uploadPrivateFile: (userId, file, name) =>
      call<ActionAck>('upload_private_file', { user_id: userId, file, name }, 120_000),
  }
}

export function fileActions(call: Call): FileSlice {
  return {
    ...groupFileReadActions(call),
    ...groupFileFolderActions(call),
    ...privateFileActions(call),
  }
}
