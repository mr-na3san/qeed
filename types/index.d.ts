declare namespace Qeed {
  type StoredValue = unknown;

  type Operator =
    | 'eq' | '=' | 'ne' | '!=' | 'gt' | '>' | 'gte' | '>='
    | 'lt' | '<' | 'lte' | '<=' | 'in' | 'between' | 'like' | 'isNull' | 'notNull';

  interface QeedOptions {
    namespace?: string;
    maxValueSize?: number;
    cacheEntries?: number;
    cacheEnabled?: boolean;
    busyTimeout?: number;
    sqliteCacheSize?: number;
    journalMode?: 'wal' | 'delete' | 'truncate' | 'persist';
    synchronous?: 'off' | 'normal' | 'full' | 'extra';
    sweeperInterval?: number;
    autoSweep?: boolean;
    readonly?: boolean;
    fileMustExist?: boolean;
  }

  interface ReadOptions {
    namespace?: string;
  }

  interface SetOptions extends ReadOptions {
    ttl?: number;
    meta?: Record<string, unknown>;
  }

  interface UpdateOptions extends ReadOptions {
    ttl?: number;
  }

  interface ScanOptions extends ReadOptions {
    prefix?: string;
    limit?: number;
    offset?: number;
  }

  interface ClearOptions {
    namespace?: string;
    all?: boolean;
  }

  interface BackupOptions {
    overwrite?: boolean;
  }

  interface ExportOptions extends BackupOptions {
    namespace?: string;
    prefix?: string;
  }

  interface ImportOptions {
    namespace?: string;
    overwrite?: boolean;
  }

  interface SetResult {
    key: string;
    namespace: string;
    created: boolean;
    expiresAt: number | null;
    updatedAt: number;
  }

  interface BackupResult {
    path: string;
    size: number;
    schemaVersion: number;
    durationMs: number;
    verified: boolean;
  }

  interface RestoreResult {
    path: string;
    size: number;
    verified: boolean;
  }

  interface ExportResult {
    path: string;
    count: number;
    bytes: number;
    durationMs: number;
  }

  interface ImportResult {
    count: number;
    skipped: number;
    durationMs: number;
  }

  interface CacheStats {
    enabled: boolean;
    entries: number;
    maxEntries: number;
    hits: number;
    misses: number;
    hitRate: number;
  }

  interface Stats {
    namespace: string | null;
    keys: number;
    bytes: number;
    expired: number;
    oldestAt: number | null;
    newestAt: number | null;
    namespaces: Array<{ namespace: string; keys: number }>;
    schemaVersion: number;
    file: string;
    inMemory: boolean;
    cache: CacheStats;
    metrics: Record<string, unknown>;
  }

  interface Entry<T = StoredValue> {
    key: string;
    value: T;
  }

  interface SetEvent {
    namespace: string;
    key: string;
    value: StoredValue;
    type: 'json' | 'buffer';
    created: boolean;
    expiresAt: number | null;
  }

  interface DeleteEvent {
    namespace: string;
    key: string;
  }

  interface ClearEvent {
    namespace: string | null;
    all: boolean;
    count: number;
  }

  interface ExpireEvent {
    keys: Array<{ namespace: string; key: string }>;
    count: number;
    swept: number;
  }

  type Unwatch = () => void;

  class QueryBuilder<T = StoredValue> {
    where(field: string, value: unknown): this;
    where(field: string, operator: Operator, value?: unknown): this;
    orWhere(field: string, value: unknown): this;
    orWhere(field: string, operator: Operator, value?: unknown): this;
    prefix(value: string): this;
    sort(field: string, direction?: 'asc' | 'desc'): this;
    limit(value: number): this;
    offset(value: number): this;
    select(...fields: string[]): this;
    pluck(field: string): this;
    get(): Array<{ key: string; value: T }>;
    first(): { key: string; value: T } | undefined;
    count(): number;
    exists(): boolean;
  }

  class QeedError extends Error {
    code: string;
    details?: unknown;
    toJSON(): { name: string; code: string; message: string; details?: unknown };
  }
  class InvalidKeyError extends QeedError {}
  class InvalidValueError extends QeedError {}
  class ValidationError extends QeedError {}
  class TransactionError extends QeedError {}
  class QueryError extends QeedError {}
  class BackupError extends QeedError {}
  class CacheError extends QeedError {}

  interface Errors {
    QeedError: typeof QeedError;
    InvalidKeyError: typeof InvalidKeyError;
    InvalidValueError: typeof InvalidValueError;
    ValidationError: typeof ValidationError;
    TransactionError: typeof TransactionError;
    QueryError: typeof QueryError;
    BackupError: typeof BackupError;
    CacheError: typeof CacheError;
  }
}

declare class Qeed {
  constructor(file?: string, options?: Qeed.QeedOptions);
  constructor(options?: Qeed.QeedOptions);

  readonly namespace: string;
  readonly options: Required<Qeed.QeedOptions>;

  set<T = Qeed.StoredValue>(key: string, value: T, options?: Qeed.SetOptions): Qeed.SetResult;
  get<T = Qeed.StoredValue>(key: string, options?: Qeed.ReadOptions): T | undefined;
  has(key: string, options?: Qeed.ReadOptions): boolean;
  delete(key: string, options?: Qeed.ReadOptions): boolean;
  clear(options?: Qeed.ClearOptions): number;
  ensure<T = Qeed.StoredValue>(key: string, defaultValue: T, options?: Qeed.SetOptions): T;
  update<T = Qeed.StoredValue>(key: string, value: T, options?: Qeed.UpdateOptions): boolean;
  merge<T extends object = Record<string, unknown>>(key: string, partial: object, options?: Qeed.UpdateOptions): T;
  inc(key: string, amount?: number, options?: Qeed.UpdateOptions): number;
  dec(key: string, amount?: number, options?: Qeed.UpdateOptions): number;
  push(key: string, values: unknown | unknown[], options?: Qeed.UpdateOptions): number;
  pull(key: string, target: unknown | ((item: unknown) => boolean), options?: Qeed.ReadOptions): number;
  keys(options?: Qeed.ScanOptions): string[];
  values<T = Qeed.StoredValue>(options?: Qeed.ScanOptions): T[];
  entries<T = Qeed.StoredValue>(options?: Qeed.ScanOptions): Array<[string, T]>;
  random<T = Qeed.StoredValue>(options?: Qeed.ReadOptions): Qeed.Entry<T> | undefined;
  stats(options?: Qeed.ReadOptions): Qeed.Stats;
  optimize(): boolean;
  vacuum(): boolean;
  backup(destination: string, options?: Qeed.BackupOptions): Qeed.BackupResult;
  restore(source: string): Qeed.RestoreResult;
  export(destination: string, options?: Qeed.ExportOptions): Qeed.ExportResult;
  import(source: string, options?: Qeed.ImportOptions): Qeed.ImportResult;
  transaction<T>(callback: () => T): T;
  query<T = Qeed.StoredValue>(options?: Qeed.ReadOptions & { limit?: number }): Qeed.QueryBuilder<T>;
  on(event: 'set', listener: (payload: Qeed.SetEvent) => void): this;
  on(event: 'delete', listener: (payload: Qeed.DeleteEvent) => void): this;
  on(event: 'clear', listener: (payload: Qeed.ClearEvent) => void): this;
  on(event: 'expire', listener: (payload: Qeed.ExpireEvent) => void): this;
  on(event: string, listener: (payload: never) => void): this;
  off(event: string, listener?: (payload: never) => void): this;
  once(event: string, listener: (payload: never) => void): this;
  watch(pattern: string, listener: (payload: Qeed.SetEvent | Qeed.DeleteEvent) => void, options?: Qeed.ReadOptions): Qeed.Unwatch;
  close(): boolean;

  static errors: Qeed.Errors;
  static version: string;
}

export = Qeed;
