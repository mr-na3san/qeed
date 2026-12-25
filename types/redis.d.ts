import Qeed = require('./index');

declare namespace createRedisFacade {
  interface Options {
    namespace?: string;
  }

  interface Facade {
    ping(): 'PONG';
    get(key: string): unknown | null;
    set(key: string, value: unknown, ttlSeconds?: number): 'OK';
    setex(key: string, ttlSeconds: number, value: unknown): 'OK';
    del(...keys: Array<string | string[]>): number;
    exists(...keys: Array<string | string[]>): number;
    mset(entries: Record<string, unknown>): 'OK';
    mget(...keys: Array<string | string[]>): Array<unknown | null>;
    incr(key: string): number;
    decr(key: string): number;
    incrby(key: string, amount: number): number;
    decrby(key: string, amount: number): number;
    expire(key: string, ttlSeconds: number): 0 | 1;
    persist(key: string): 0 | 1;
    ttl(key: string): number;
    keys(pattern?: string): string[];
    scan(cursor: string | number, options?: { count?: number; pattern?: string }): [string, string[]];
    dbsize(): number;
    flushdb(): number;
  }
}

declare function createRedisFacade(db: Qeed, options?: createRedisFacade.Options): createRedisFacade.Facade;

export { createRedisFacade };
