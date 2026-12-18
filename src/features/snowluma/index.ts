/** SnowLuma 全量动作桥子插件：注册 qq_snowluma（只读）与 qq_snowluma_admin（主人控制）。 */

import { registerSpecs } from '../../adapters/dsh-host/tools.js'
import type { QQApi } from '../../ports/platform.js'
import type { SubPlugin } from '../plugin-kit.js'
import { snowlumaTools } from './tools.js'

export const snowlumaPlugin: SubPlugin = {
  name: 'snowluma',
  watches: [],
  async apply(host) {
    const apiOf = (): QQApi | null => host.get('platform')?.api ?? null
    const workspacePath = (): string | undefined => host.config.workspacePath ?? undefined
    registerSpecs(host.bridge.toolHost(), snowlumaTools(apiOf, workspacePath), host.log, 'snowluma')
    return () => {}
  },
}
