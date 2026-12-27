import Qeed = require('./index');

declare namespace QeedWorker {
  interface QuerySpec {
    namespace?: string;
    limit?: number;
    prefix?: string;
    where?: Array<[string, Qeed.Operator, unknown]>;
    sort?: Array<[string, 'asc' | 'desc']>;
    offset?: number;
    select?: string[];
    pluck?: string;
  }
}

declare class QeedWorker {
  constructor(file: string, options?: Qeed.QeedOptions);

  ready(): Promise<void>;

  get<T = Qeed.StoredValue>(key: string, options?: Qeed.ReadOptions): Promise<T | undefined>;
  has(key: string, options?: Qeed.ReadOptions): Promise<boolean>;
  set<T = Qeed.StoredValue>(key: string, value: T, options?: Qeed.SetOptions): Promise<Qeed.SetResult>;
  delete(key: string): Promise<boolean>;
  delete(key: string, options: Qeed.DeleteOptions & { cascade: true }): Promise<{ removed: number; keys: string[] }>;
  delete(key: string, options: Qeed.DeleteOptions): Promise<boolean | { removed: number; keys: string[] }>;
  clear(options?: Qeed.ClearOptions): Promise<number>;
  ensure<T = Qeed.StoredValue>(
    key: string,
    defaultValue: T,
    options?: { namespace?: string; ttl?: number; meta?: Record<string, unknown>; compress?: boolean; maxValueSize?: number }
  ): Promise<T>;
  update<T = Qeed.StoredValue>(key: string, value: T, options?: Qeed.UpdateOptions): Promise<boolean>;
  merge<T extends object = Record<string, unknown>>(
    key: string,
    partial: object,
    options?: { namespace?: string; ttl?: number; compress?: boolean; maxValueSize?: number }
  ): Promise<T>;
  inc(
    key: string,
    amount?: number,
    options?: { namespace?: string; ttl?: number; compress?: boolean; maxValueSize?: number; min?: number; max?: number }
  ): Promise<number>;
  dec(key: string, amount?: number, options?: Qeed.UpdateOptions & { min?: number; max?: number }): Promise<number>;
  push(key: string, values: unknown | unknown[], options?: Qeed.UpdateOptions): Promise<number>;
  pull(key: string, target: unknown | ((item: unknown) => boolean), options?: Qeed.ReadOptions): Promise<number>;
  setIf(
    key: string,
    expected: unknown | typeof Qeed.MISSING | ((current: unknown) => boolean),
    value: unknown,
    options?: { namespace?: string; ttl?: number; meta?: Record<string, unknown>; compress?: boolean; maxValueSize?: number }
  ): Promise<boolean>;
  mget<T = Qeed.StoredValue>(keys: string[], options?: Qeed.ReadOptions): Promise<Array<T | undefined>>;
  mset(
    entries: Array<[string, unknown] | { key: string; value: unknown; options?: Qeed.SetOptions }> | Record<string, unknown>,
    options?: Qeed.MsetOptions
  ): Promise<Qeed.SetResult[]>;
  batch(operations: Qeed.BatchOperation[]): Promise<unknown[]>;
  keys(options?: Qeed.ScanOptions): Promise<string[]>;
  values<T = Qeed.StoredValue>(options?: Qeed.ScanOptions): Promise<T[]>;
  entries<T = Qeed.StoredValue>(options?: Qeed.ScanOptions): Promise<Array<[string, T]>>;
  stats(options?: Qeed.StatsOptions): Promise<Qeed.Stats>;
  search(text: string, options?: Qeed.SearchOptions): Promise<Qeed.SearchHit[]>;
  query<T = Qeed.StoredValue>(spec?: QeedWorker.QuerySpec): Promise<Array<{ key: string; value: T }>>;
  count(spec?: QeedWorker.QuerySpec): Promise<number>;
  history(key: string, options?: Qeed.HistoryOptions): Promise<Qeed.HistoryVersion[]>;
  revert(key: string, options?: Qeed.RevertOptions): Promise<boolean>;
  changes(options?: { since?: number; limit?: number }): Promise<Qeed.ChangeEntry[]>;
  verify(options?: { deep?: boolean }): Promise<Qeed.VerifyReport>;
  repair(options?: Qeed.RepairOptions): Promise<Qeed.RepairReport>;
  backup(destination: string, options?: Qeed.BackupOptions): Promise<Qeed.BackupResult>;
  export(destination: string, options?: Qeed.ExportOptions): Promise<Qeed.ExportResult>;
  import(source: string, options?: Qeed.ImportOptions): Promise<Qeed.ImportResult>;
  optimize(): Promise<boolean>;
  vacuum(options?: { incremental?: boolean }): Promise<boolean>;
  close(): Promise<boolean>;
}

export { QeedWorker };
