import type { Accounts } from './accounts';
import type { Room } from './room';

export interface Env {
  ASSETS: Fetcher;
  ROOM: DurableObjectNamespace<Room>;
  ACCOUNTS: DurableObjectNamespace<Accounts>;
  /** 本地缺卡时的回源地址，空串关闭。 */
  UPSTREAM_ORIGIN?: string;
  /** open 可注册，closed 只能登录，off 停用；默认 open。 */
  PASSWORD_LOGIN?: string;
  /** true 时持有房间密钥即可读写，不需要登录。 */
  ALLOW_GUESTS?: string;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  /** 登录按钮上的名称。 */
  OIDC_NAME?: string;
}
export interface User { uid: string; name: string }
