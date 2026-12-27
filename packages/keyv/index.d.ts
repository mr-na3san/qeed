import Qeed = require('@na3san/qeed');

export interface QeedKeyvStoreOptions {
  db: Qeed;
  namespace?: string;
  ttl?: number;
}

export type KeyvEntryInput = [string, unknown] | { key: string; value?: unknown; ttl?: number | null; expires?: number | null };

export class QeedKeyvStore {
  constructor(options: QeedKeyvStoreOptions);
  db: Qeed;
  ttl?: number;
  opts: { namespace: string; ttl?: number };
  get(key: string): Promise<unknown>;
  getMany(keys: string[]): Promise<unknown[]>;
  set(key: string, value: unknown, expires?: number | null): Promise<true>;
  setMany(entries: KeyvEntryInput[], expires?: number | null): Promise<boolean[]>;
  delete(key: string): Promise<boolean>;
  deleteMany(keys: string[]): Promise<number>;
  has(key: string): Promise<boolean>;
  clear(): Promise<void>;
  iterator(): AsyncGenerator<[string, unknown], void, unknown>;
  readonly size: number;
  disconnect(): Promise<undefined>;
}

export function createStore(options: QeedKeyvStoreOptions): QeedKeyvStore;

export default QeedKeyvStore;
