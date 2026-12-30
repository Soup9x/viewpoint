export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function api<T = { ok: true }>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: method === 'GET' ? {} : { 'content-type': 'application/json', 'x-viewpoint': '1' },
      body: method === 'GET' ? null : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError(0, 'offline', "Can't reach Viewpoint. Check that you're on the staff Wi-Fi.");
  }
  const data = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
  if (!res.ok) throw new ApiError(res.status, data.code ?? 'server', data.message ?? 'Something went wrong. Try again.');
  return data as T;
}
