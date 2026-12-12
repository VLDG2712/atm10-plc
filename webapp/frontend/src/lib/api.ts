import { demoApi } from "../demo/bridge";
import { useStore } from "./store";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export async function api<T = any>(path: string, method: Method = "GET", body?: unknown): Promise<T> {
  if (__DEMO__) {
    try {
      return (await demoApi(path, method, body)) as T;
    } catch (e: any) {
      if (e?.status === 401 && !path.startsWith("/api/auth/")) useStore.getState().setAuth(null);
      throw new ApiError(e?.status ?? 500, e?.message ?? "Something went wrong in the demo.");
    }
  }
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection.");
  }
  if (res.status === 401 && !path.startsWith("/api/auth/")) {
    useStore.getState().setAuth(null);
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    let msg = typeof data?.detail === "string" ? data.detail : `The server answered ${res.status}.`;
    if (Array.isArray(data?.detail)) msg = data.detail.map((d: any) => d.msg).join("; ");
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

export const get = <T = any>(path: string) => api<T>(path);
export const post = <T = any>(path: string, body: unknown = {}) => api<T>(path, "POST", body);
export const put = <T = any>(path: string, body: unknown) => api<T>(path, "PUT", body);
export const patch = <T = any>(path: string, body: unknown) => api<T>(path, "PATCH", body);
export const del = <T = any>(path: string) => api<T>(path, "DELETE");
