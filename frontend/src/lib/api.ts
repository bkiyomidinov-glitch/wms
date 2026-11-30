import axios, { AxiosError, type AxiosRequestConfig, type Method } from "axios";
import type { TokenResponse } from "@/types/api";

const ACCESS_KEY = "wms_access_token";
const REFRESH_KEY = "wms_refresh_token";

export const API_URL = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");

export const apiClient = axios.create({
  baseURL: API_URL,
});

export class ApiError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;

  constructor(
    status: number,
    message: string,
    code = "API_ERROR",
    details: Record<string, unknown> = {}
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function getStoredTokens(): { accessToken: string | null; refreshToken: string | null } {
  return {
    accessToken: localStorage.getItem(ACCESS_KEY),
    refreshToken: localStorage.getItem(REFRESH_KEY),
  };
}

export function setStoredTokens(accessToken: string, refreshToken: string): void {
  localStorage.setItem(ACCESS_KEY, accessToken);
  localStorage.setItem(REFRESH_KEY, refreshToken);
}

export function clearStoredTokens(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
}

let refreshPromise: Promise<string | null> | null = null;

async function attemptRefresh(): Promise<string | null> {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    const { refreshToken } = getStoredTokens();
    if (!refreshToken) return null;

    try {
      const { data } = await axios.post<TokenResponse>(
        `${API_URL}/api/v1/auth/refresh`,
        { refresh_token: refreshToken },
        { headers: { "Content-Type": "application/json" } }
      );
      setStoredTokens(data.access_token, data.refresh_token);
      return data.access_token;
    } catch {
      clearStoredTokens();
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

function normalizeHeaders(headersInit?: HeadersInit): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headersInit) return result;
  new Headers(headersInit).forEach((value, key) => {
    result[key] = value;
  });
  return result;
}

function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (axios.isAxiosError(error)) {
    const axiosErr = error as AxiosError<Record<string, unknown>>;
    const status = axiosErr.response?.status ?? 0;
    const errBody = axiosErr.response?.data;

    let message = `Ошибка запроса (${status || "сеть"})`;
    let code = "API_ERROR";
    let details: Record<string, unknown> = {};

    if (errBody && typeof errBody === "object") {
      if (typeof errBody.message === "string") message = errBody.message;
      else if (typeof errBody.detail === "string") message = errBody.detail;
      else if (Array.isArray(errBody.detail) && errBody.detail[0]?.msg) {
        message = String(errBody.detail[0].msg);
      }
      if (typeof errBody.error === "string") code = errBody.error;
      if (errBody.details && typeof errBody.details === "object") {
        details = errBody.details as Record<string, unknown>;
      }
    } else if (axiosErr.message) {
      message = axiosErr.message;
    }

    return new ApiError(status, message, code, details);
  }
  return new ApiError(0, error instanceof Error ? error.message : "Неизвестная ошибка");
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  retryOnAuth = true
): Promise<T> {
  const { accessToken } = getStoredTokens();
  const headers = normalizeHeaders(options.headers);

  if (!headers["content-type"] && options.body && !(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }
  if (accessToken && !headers["authorization"]) {
    headers["Authorization"] = `Bearer ${accessToken}`;
  }

  const config: AxiosRequestConfig = {
    url: path,
    method: (options.method ?? "GET") as Method,
    headers,
    data: options.body,
    signal: options.signal ?? undefined,
  };

  try {
    const response = await apiClient.request<T>(config);
    if (response.status === 204) {
      return undefined as T;
    }
    return response.data;
  } catch (err) {
    if (
      axios.isAxiosError(err) &&
      err.response?.status === 401 &&
      retryOnAuth &&
      !path.includes("/auth/login")
    ) {
      const newAccess = await attemptRefresh();
      if (newAccess) {
        return apiRequest<T>(path, options, false);
      }
      clearStoredTokens();
      window.dispatchEvent(new Event("wms:unauthorized"));
    }
    throw toApiError(err);
  }
}
