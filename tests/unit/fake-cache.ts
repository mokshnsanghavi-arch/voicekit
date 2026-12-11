/** Minimal in-memory Cache Storage for tests. put() reads the whole body, like the real one. */
export class FakeCache {
  store = new Map<string, { body: Uint8Array; headers: Headers }>();

  async match(req: RequestInfo | URL): Promise<Response | undefined> {
    const hit = this.store.get(key(req));
    return hit ? new Response(hit.body.slice(), { headers: hit.headers }) : undefined;
  }

  async put(req: RequestInfo | URL, res: Response): Promise<void> {
    const body = new Uint8Array(await res.arrayBuffer());
    this.store.set(key(req), { body, headers: res.headers });
  }

  async delete(req: RequestInfo | URL): Promise<boolean> {
    return this.store.delete(key(req));
  }

  async keys(): Promise<Request[]> {
    return [...this.store.keys()].map((u) => new Request(u));
  }
}

export class FakeCacheStorage {
  caches = new Map<string, FakeCache>();

  async open(name: string): Promise<FakeCache> {
    let c = this.caches.get(name);
    if (!c) {
      c = new FakeCache();
      this.caches.set(name, c);
    }
    return c;
  }

  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }

  async has(name: string): Promise<boolean> {
    return this.caches.has(name);
  }

  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }

  async match(): Promise<Response | undefined> {
    return undefined;
  }
}

function key(req: RequestInfo | URL): string {
  return typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
}
