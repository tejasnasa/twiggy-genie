export type ApiErrorBody = {
  error?: { code?: string; message?: string; details?: unknown };
};

export class ApiRequestError extends Error {
  code: string;
  status: number;
  details?: unknown;

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiRequestError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

async function toError(res: Response): Promise<ApiRequestError> {
  let body: ApiErrorBody | null = null;
  try {
    body = (await res.json()) as ApiErrorBody;
  } catch {
    // non-JSON error body
  }
  const code = body?.error?.code ?? `HTTP_${res.status}`;
  const message = body?.error?.message ?? `Request failed (${res.status})`;
  return new ApiRequestError(code, message, res.status, body?.error?.details);
}

export async function apiFetch<T>(input: string, init?: RequestInit): Promise<T> {
  const res = await fetch(input, {
    ...init,
    headers: {
      ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export function apiPost<T>(input: string, body?: unknown): Promise<T> {
  return apiFetch<T>(input, { method: "POST", body: JSON.stringify(body ?? {}) });
}

export function apiPatch<T>(input: string, body: unknown): Promise<T> {
  return apiFetch<T>(input, { method: "PATCH", body: JSON.stringify(body) });
}

export function apiDelete<T>(input: string): Promise<T> {
  return apiFetch<T>(input, { method: "DELETE" });
}

export function describeError(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error) return err.message;
  return "Something went wrong. Please try again.";
}
