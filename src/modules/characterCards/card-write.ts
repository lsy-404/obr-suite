import { cloudFetch } from "../../cloud";
import { openAccount } from "../account";

/** 角色卡写请求；未登录时打开账户面板。 */
export async function cardWrite(url: string, init: RequestInit): Promise<Response> {
  const response = await cloudFetch(url, init);
  if (response.status === 401) openAccount();
  return response;
}
