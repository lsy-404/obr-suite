import type { Accounts } from './accounts';
import type { Room } from './room';

export interface Env {
  ASSETS: Fetcher;
  ROOM: DurableObjectNamespace<Room>;
  ACCOUNTS: DurableObjectNamespace<Accounts>;
  /** 本地缺卡时的回源地址，空串关闭。 */
  UPSTREAM_ORIGIN?: string;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  /** 登录按钮上的名称。 */
  OIDC_NAME?: string;
}
export interface User { uid: string; name: string }
