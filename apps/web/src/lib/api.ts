export type QueryPrimitive = string | number | boolean;
export type QueryValue = QueryPrimitive | null | undefined | QueryPrimitive[];
export type QueryParams = Record<string, QueryValue>;

export interface ApiFieldError {
  location: string;
  message: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly details: Record<string, unknown> | null;
  readonly fields: ApiFieldError[];

  constructor(
    status: number,
    code: string,
    message: string,
    requestId: string | null = null,
    details: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
    this.fields = extractFieldErrors(details);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractFieldErrors(details: Record<string, unknown> | null): ApiFieldError[] {
  if (!details || !Array.isArray(details.fields)) return [];
  const fields: ApiFieldError[] = [];
  for (const raw of details.fields) {
    if (!isRecord(raw)) continue;
    const location = typeof raw.location === 'string' ? raw.location : '';
    const message = typeof raw.message === 'string' ? raw.message : '';
    if (message) fields.push({ location, message });
  }
  return fields;
}

let csrfToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

/** Stores the CSRF token in memory only (never localStorage). */
export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function getCsrfToken(): string | null {
  return csrfToken;
}

/** Registered by AuthProvider: clears the query cache and returns to the login screen. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function notifyUnauthorized(): void {
  try {
    unauthorizedHandler?.();
  } catch {
    // An auth handler must never mask the original API error.
  }
}

export function buildApiUrl(path: string, params?: QueryParams): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const search = new URLSearchParams();
  if (params) {
    for (const [key, rawValue] of Object.entries(params)) {
      if (rawValue === undefined || rawValue === null) continue;
      if (Array.isArray(rawValue)) {
        const values = rawValue.filter((value) => value !== '' && value !== null && value !== undefined);
        if (values.length === 0) continue;
        search.set(key, values.join(','));
      } else {
        const text = String(rawValue);
        if (text === '') continue;
        search.set(key, text);
      }
    }
  }
  const query = search.toString();
  return `/api/v1${normalized}${query ? `?${query}` : ''}`;
}

const DEFAULT_ERROR_MESSAGES: Record<number, string> = {
  400: 'Некорректный запрос.',
  401: 'Сессия истекла. Войдите снова.',
  403: 'Недостаточно прав или устарел CSRF-токен. Обновите страницу и попробуйте ещё раз.',
  404: 'Запись не найдена.',
  409: 'Действие конфликтует с текущим состоянием. Обновите данные и попробуйте ещё раз.',
  422: 'Проверьте заполнение полей.',
  429: 'Слишком много запросов. Попробуйте чуть позже.',
  500: 'Внутренняя ошибка сервера. Попробуйте ещё раз.',
  502: 'Сервис временно недоступен. Попробуйте ещё раз.',
  503: 'Сервис временно недоступен. Попробуйте ещё раз.',
  504: 'Сервер не ответил вовремя. Попробуйте ещё раз.',
};

function parseEnvelope(payload: unknown): {
  code: string;
  message: string;
  requestId: string | null;
  details: Record<string, unknown> | null;
} | null {
  if (!isRecord(payload) || !isRecord(payload.error)) return null;
  const error = payload.error;
  return {
    code: typeof error.code === 'string' ? error.code : 'UNKNOWN_ERROR',
    message: typeof error.message === 'string' ? error.message : '',
    requestId: typeof error.request_id === 'string' ? error.request_id : null,
    details: isRecord(error.details) ? error.details : null,
  };
}

const FALLBACK_MESSAGE = 'Не удалось выполнить запрос. Попробуйте ещё раз.';

async function errorFromResponse(response: Response): Promise<ApiError> {
  let payload: unknown = null;
  try {
    const text = await response.text();
    if (text) payload = JSON.parse(text) as unknown;
  } catch {
    payload = null;
  }
  const envelope = parseEnvelope(payload);
  const fallback = DEFAULT_ERROR_MESSAGES[response.status] ?? FALLBACK_MESSAGE;
  return new ApiError(
    response.status,
    envelope?.code ?? `HTTP_${response.status}`,
    envelope?.message?.trim() || fallback,
    envelope?.requestId ?? null,
    envelope?.details ?? null,
  );
}

interface RequestOptions {
  params?: QueryParams;
  signal?: AbortSignal;
  skipAuthHandler?: boolean;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  options: RequestOptions = {},
): Promise<T> {
  const url = buildApiUrl(path, options.params);
  const headers: Record<string, string> = { Accept: 'application/json' };
  let serializedBody: string | undefined;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(body);
  }
  const upperMethod = method.toUpperCase();
  if (!SAFE_METHODS.has(upperMethod) && csrfToken && path !== '/auth/login') {
    headers['X-CSRF-Token'] = csrfToken;
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: upperMethod,
      headers,
      body: serializedBody,
      credentials: 'same-origin',
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Не удалось связаться с сервером. Проверьте подключение и попробуйте ещё раз.',
    );
  }

  if (!response.ok) {
    const apiError = await errorFromResponse(response);
    if (response.status === 401 && !options.skipAuthHandler) notifyUnauthorized();
    throw apiError;
  }

  if (response.status === 204) return undefined as T;
  const text = await response.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(
      response.status,
      'INVALID_RESPONSE',
      'Сервер вернул ответ в неожиданном формате. Попробуйте ещё раз.',
    );
  }
}

export interface DownloadedFile {
  blob: Blob;
  filename: string | null;
}

function parseFilename(disposition: string | null): string | null {
  if (!disposition) return null;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1]);
    } catch {
      // fall through to the plain filename below
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition);
  return plain?.[1] ?? null;
}

async function download(path: string, params?: QueryParams, signal?: AbortSignal): Promise<DownloadedFile> {
  const url = buildApiUrl(path, params);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json, application/octet-stream' },
      credentials: 'same-origin',
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(0, 'NETWORK_ERROR', 'Не удалось связаться с сервером. Проверьте подключение.');
  }
  if (!response.ok) {
    const apiError = await errorFromResponse(response);
    if (response.status === 401) notifyUnauthorized();
    throw apiError;
  }
  return {
    blob: await response.blob(),
    filename: parseFilename(response.headers.get('content-disposition')),
  };
}

export const api = {
  get<T>(path: string, params?: QueryParams, options?: { signal?: AbortSignal; skipAuthHandler?: boolean }): Promise<T> {
    return request<T>('GET', path, undefined, { ...options, params });
  },
  post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('POST', path, body ?? {}, options);
  },
  patch<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('PATCH', path, body ?? {}, options);
  },
  put<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('PUT', path, body ?? {}, options);
  },
  delete<T>(path: string, params?: QueryParams, options?: RequestOptions): Promise<T> {
    return request<T>('DELETE', path, undefined, { ...options, params });
  },
  download,
};

export function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.fields.length > 0) {
      return `${error.message} ${error.fields.map((field) => field.message).join(' ')}`.trim();
    }
    return error.message;
  }
  if (error instanceof Error && error.message) return error.message;
  return 'Непредвиденная ошибка. Попробуйте ещё раз.';
}

export function getFieldError(error: unknown, fieldName: string): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  const match = error.fields.find(
    (field) => field.location === fieldName || field.location.endsWith(`.${fieldName}`),
  );
  return match?.message;
}

export function errorCode(error: unknown): string | null {
  return error instanceof ApiError ? error.code : null;
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError) {
    if (error.status === 0) return failureCount < 1;
    if (error.status >= 400 && error.status < 500) return false;
  }
  if (error instanceof DOMException && error.name === 'AbortError') return false;
  return failureCount < 1;
}
