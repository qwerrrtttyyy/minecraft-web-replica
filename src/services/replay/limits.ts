/**
 * 联机 v10 共享限额（浏览器宿主与 headless CLI 服务端同一口径）。
 *
 * 抽出成独立模块有两个理由：
 *  - **同一口径**：座位宽限期、聊天限流、聊天史条数、房主昵称在两端必须一致，
 *    否则「浏览器宿主」与「CLI 服务端」对同一行为的判定会漂移。
 *  - **依赖边界**：`services/replay/session.ts` 会被浏览器联机链路整体引入，
 *    headless 服务端只想要这几个常量，不该把整棵会话图拖进 Node 侧。
 *
 * 纯常量，无副作用。
 */

/** v10：断线保留座位的默认宽限期（毫秒）；期内重连按原座位续传 */
export const DEFAULT_RESUME_GRACE_MS = 30_000;

/** v10：单个访客聊天的默认最小间隔（毫秒），用于防刷屏 */
export const DEFAULT_CHAT_MIN_INTERVAL_MS = 150;

/** v10：宿主保留的聊天史条数（加入 / 续传时回放给新成员） */
export const DEFAULT_CHAT_HISTORY_LIMIT = 50;

/** 宿主自己的聊天发送者名称（可被 hostName 覆盖） */
export const HOST_NAME = '宿主';
