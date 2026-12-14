/** Minimal HTTP client with a cookie jar, for seeding through the public API (same flow as the browser). */
export class ApiClient {
  readonly origin: string;
  readonly jar = new Map<string, string>();

  constructor(origin: string) {
    this.origin = origin;
  }

  cookieHeader(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  /** Cookies in Playwright's shape, to log a browser context in as this client. */
  playwrightCookies(): Array<{ name: string; value: string; url: string }> {
    return [...this.jar].map(([name, value]) => ({ name, value, url: this.origin }));
  }

  async raw(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.jar.size > 0) headers.set('cookie', this.cookieHeader());
    headers.set('origin', this.origin);
    const res = await fetch(new URL(path, this.origin), { ...init, headers, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair?.indexOf('=') ?? -1;
      if (pair && i > 0) {
        const value = pair.slice(i + 1);
        if (value === '' || /max-age=0/i.test(c)) this.jar.delete(pair.slice(0, i));
        else this.jar.set(pair.slice(0, i), value);
      }
    }
    return res;
  }

  async json<T>(method: string, path: string, body?: unknown, expect?: number[]): Promise<T> {
    const res = await this.raw(path, {
      method,
      ...(body !== undefined && {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
    const text = await res.text();
    if (expect ? !expect.includes(res.status) : !res.ok) {
      throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 500)}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  get = <T>(path: string) => this.json<T>('GET', path);
  post = <T>(path: string, body?: unknown) => this.json<T>('POST', path, body ?? {});
  put = <T>(path: string, body?: unknown) => this.json<T>('PUT', path, body ?? {});
  patch = <T>(path: string, body?: unknown) => this.json<T>('PATCH', path, body ?? {});

  async signUp(email: string, password: string, name: string): Promise<void> {
    await this.post('/api/auth/sign-up/email', { email, password, name });
  }

  async signIn(email: string, password: string): Promise<boolean> {
    const res = await this.raw('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    await res.text();
    return res.ok;
  }
}
