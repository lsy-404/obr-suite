import { cloudFetch } from "../../cloud";

export const cardWrite = (url: string, init: RequestInit): Promise<Response> => cloudFetch(url, init);
