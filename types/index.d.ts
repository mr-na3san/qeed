declare namespace Qeed {
  type StoredValue = unknown;

  type Operator =
    | 'eq' | '=' | 'ne' | '!=' | 'gt' | '>' | 'gte' | '>='
    | 'lt' | '<' | 'lte' | '<=' | 'in' | 'between' | 'like' | 'isNull' | 'notNull'
    | 'contains' | 'startsWith' | 'endsWith' | 'has';

  interface QeedOptions {
    slidingTtl?: number;
    allowKeys?: string[] | null;
    keyPolicy?: ((key: string, context: { namespace: string }) => true | string | void) | null;
    writeBudget?: { writes: number; perMs: number } | null;
    allowPaths?: string[] | null;
    openRecord?: boolean;
    namespace?: string;
    maxValueSize?: number;
    cacheEntries?: number;
    cacheEnabled?: boolean;
    cacheMaxBytes?: number;
    cacheConsistency?: 'process' | 'file';
    busyTimeout?: number;
    busyRetries?: number;
    busyRetryBudget?: number;
    sqliteCacheSize?: number;
    mmapSize?: number;
    metricsStore?: boolean;
    journalMode?: 'wal' | 'delete' | 'truncate' | 'persist';
    synchronous?: 'off' | 'normal' | 'full' | 'extra';
    sweeperInterval?: number;
    autoSweep?: boolean;
    quickCheck?: boolean;
    walAutocheckpoint?: number;
    readonly?: boolean;
    fileMustExist?: boolean;
    preset?: 'fast' | 'balanced' | 'durable';
    maxKeys?: number;
    maxFileBytes?: number;
    maxNamespaceBytes?: number;
    onQuery?: ((entry: Qeed.QueryHookEntry) => void) | null;
    slowQueryMs?: number;
    slowOpMs?: number;
    now?: (() => number) | null;
    clockGuard?: 'off' | 'report' | 'strict';
    clockToleranceMs?: number;
    tempStore?: 'default' | 'file' | 'memory';
    negativeCacheMs?: number;
    statementCacheEntries?: number;
    onSpan?: ((span: Qeed.SpanRecord) => void) | null;
    history?: boolean;
    historyMaxVersions?: number;
    changeLog?: boolean;
    audit?: boolean;
    fts?: boolean;
    jsonb?: boolean;
    redactKeys?: boolean;
    redactPatterns?: string[];
    redactReplacement?: string;
    compression?: 'off' | 'auto';
    compressAbove?: number;
    encryptionKey?: Uint8Array | string | null;
    debug?: boolean;
  }

  interface ReadOptions {
    namespace?: string;
  }

  /** A plugin registered with use(). The name must be unique on a handle, and install receives the handle once, when the plugin is registered. */
  interface Plugin {
    name: string;
    install(handle: Qeed): void;
  }

  interface DeleteOptions extends ReadOptions {
    secure?: boolean;
    cascade?: boolean;
  }

  interface CollectionOptions<T> {
    shape?: Record<string, unknown>;
    validate?: (value: T) => void;
  }

  interface Collection<T = unknown> {
    readonly namespace: string;
    get(key: string): T | undefined;
    set(key: string, value: T): T;
    has(key: string): boolean;
    delete(key: string): boolean;
    keys(options?: Qeed.ReadOptions & { prefix?: string; match?: string; limit?: number; offset?: number; reverse?: boolean }): string[];
    all(options?: Qeed.ReadOptions & { prefix?: string; match?: string; limit?: number; offset?: number; reverse?: boolean }): Array<{ key: string; value: T }>;
    count(): number;
  }

  interface ContainerLimits {
    source: string;
    memoryBytes: number | null;
    cpus: number | null;
  }

  interface ReferenceOptions extends ReadOptions {
    type?: string;
  }

  interface DerivedOptions extends ReadOptions {
    compute?: (values: Array<unknown>, info: { sources: string[]; namespace: string }) => unknown;
  }

  interface StatsOptions extends ReadOptions {
    redact?: boolean;
  }

  interface MsetOptions extends SetOptions {
    chunkSize?: number;
  }

  interface SetOptions extends ReadOptions {
    ttl?: number;
    meta?: Record<string, unknown>;
    compress?: boolean;
    previous?: boolean;
  }

  interface SearchOptions extends ReadOptions {
    limit?: number;
    offset?: number;
    withValues?: boolean;
  }

  interface SearchHit {
    namespace: string;
    key: string;
    score: number;
    snippet: string;
    value?: StoredValue;
  }

  interface IterateOptions {
    namespace?: string;
    batchSize?: number;
    limit?: number;
    prefix?: string;
    reverse?: boolean;
  }

  interface LockOptions {
    ttl?: number;
    owner?: string;
    wait?: number;
  }

  interface Lock {
    name: string;
    token: string;
    owner: string | null;
    expiresAt: number;
    acquiredAt: number;
  }

  interface HeldLock {
    name: string;
    owner: string | null;
    expiresAt: number;
    acquiredAt: number;
  }

  interface HistoryOptions extends ReadOptions {
    limit?: number;
  }

  interface RevertOptions extends ReadOptions {
    seq?: number;
    ttl?: number;
  }

  interface HistoryVersion {
    seq: number;
    value: StoredValue;
    op: 'set' | 'delete' | 'revert';
    meta: Record<string, unknown> | null;
    expiresAt: number | null;
    recordedAt: number;
  }

  interface ChangeEntry {
    seq: number;
    namespace: string;
    key: string;
    op: string;
    ts: number;
  }

  interface BatchOperation {
    type: 'set' | 'delete' | 'inc' | 'dec' | 'push' | 'pull' | 'merge' | 'update' | 'ensure';
    key: string;
    value?: unknown;
    amount?: number;
    options?: SetOptions;
  }

  interface VerifyCheck {
    name: string;
    ok: boolean;
    detail: string;
  }

  interface VerifyProblem {
    type: string;
    namespace: string | null;
    key: string | null;
    detail: string;
  }

  interface VerifyReport {
    ok: boolean;
    checks: VerifyCheck[];
    problems: VerifyProblem[];
    schemaVersion: number;
    keys: number;
    bytes: number;
    durationMs: number;
  }

  interface RepairOptions {
    quarantine?: boolean;
    rebuildSearch?: boolean;
    vacuum?: boolean;
    force?: boolean;
    readonly?: boolean;
  }

  interface RepairReport {
    quarantined: number;
    removed: number;
    metaCleared: number;
    rebuiltSearch: number;
    vacuumed: boolean;
    durationMs: number;
    readonly?: boolean;
    wouldQuarantine?: number;
    wouldRemove?: number;
    wouldClearMeta?: number;
  }

  interface QueueOptions {
    namespace?: string;
    lease?: number;
    backoff?: 'exponential' | 'fixed';
    delay?: number;
    factor?: number;
    maxDelay?: number;
    jitter?: number;
  }

  interface Job {
    id: string;
    name: string;
    payload: unknown;
    priority: number;
    attempts: number;
    maxAttempts: number;
    state: 'pending' | 'active' | 'failed';
    runAt: number;
    leaseUntil: number | null;
    worker: string | null;
    lastError: string | null;
    createdAt: number;
    updatedAt: number;
  }

  interface Queue {
    add(payload: unknown, options?: { delay?: number; priority?: number; maxAttempts?: number; id?: string; ttl?: number }): { id: string; runAt: number; priority: number };
    claim(options?: { worker?: string }): Job | null;
    complete(id: string): boolean;
    fail(id: string, error: Error | string): { state: string; attempts: number; runAt: number | null };
    process(handler: (job: Job) => void, options?: { max?: number; worker?: string }): { done: number; failed: number; retried: number };
    stats(): { pending: number; active: number; failed: number; due: number; cron: number };
    list(options?: { state?: string; limit?: number }): Job[];
    remove(id: string): boolean;
    retryFailed(options?: { limit?: number }): number;
    cron(expression: string, payload: unknown, options?: { id?: string; priority?: number }): { id: string; nextRunAt: number };
    tick(now?: number): number;
    schedules(): Array<{ id: string; expression: string; payload: unknown; nextRunAt: number }>;
    unschedule(id: string): boolean;
  }

  interface VectorOptions {
    prefix?: string;
    metric?: 'cosine' | 'euclidean';
  }

  interface VectorIndexStats {
    present: boolean;
    stale: boolean;
    vectors: number;
    lists: number;
    dims: number;
    builtAt: number | null;
  }

  interface VectorStore {
    set(key: string, vector: number[] | Float32Array, options?: { namespace?: string; meta?: Record<string, unknown> }): { key: string; dims: number };
    get(key: string, options?: Qeed.ReadOptions): Float32Array | undefined;
    remove(key: string, options?: Qeed.ReadOptions): boolean;
    nearest(vector: number[] | Float32Array, options?: { k?: number; limit?: number; metric?: 'cosine' | 'euclidean'; namespace?: string; index?: boolean; nprobe?: number; skipMismatched?: boolean }): Array<{ key: string; score: number }>;
    buildIndex(options?: { lists?: number; namespace?: string }): { lists: number; vectors: number; dims: number; builtAt: number };
    indexStats(options?: Qeed.ReadOptions): VectorIndexStats;
    dropIndex(options?: Qeed.ReadOptions): boolean;
    count(options?: Qeed.ReadOptions): number;
  }

  interface BranchMergeOptions {
    strategy?: 'newest' | 'branch' | 'ours';
    dryRun?: boolean;
  }

  interface BranchMergeReport {
    branch: string;
    strategy: 'newest' | 'branch' | 'ours';
    scanned: number;
    added: number;
    updated: number;
    kept: number;
    skipped: number;
    conflicts: Array<{ namespace: string; key: string; winner: 'branch' | 'ours' }>;
    durationMs: number;
  }

  interface BranchResult {
    name: string;
    path: string;
    size: number;
    keys: number;
  }

  interface BranchInfo {
    name: string;
    path: string;
    size: number;
    modifiedAt: number;
  }

  interface RotateResult {
    path: string;
    kept: number;
    removed: string[];
  }

  interface Sharded {
    readonly files: string[];
    shardFor(key: string): number;
    set(key: string, value: unknown, options?: SetOptions): SetResult;
    get<T = StoredValue>(key: string, options?: ReadOptions): T | undefined;
    has(key: string, options?: ReadOptions): boolean;
    delete(key: string, options?: DeleteOptions): boolean;
    inc(key: string, amount?: number, options?: { namespace?: string; ttl?: number; compress?: boolean; maxValueSize?: number; min?: number; max?: number }): number;
    dec(key: string, amount?: number, options?: UpdateOptions): number;
    push(key: string, values: unknown | unknown[], options?: UpdateOptions): number;
    pull(key: string, target: unknown, options?: ReadOptions): number;
    setIf(key: string, expected: unknown, value: unknown, options?: { namespace?: string; ttl?: number; meta?: Record<string, unknown>; compress?: boolean; maxValueSize?: number }): boolean;
    mget<T = StoredValue>(keys: string[], options?: ReadOptions): Array<T | undefined>;
    mset(entries: Array<[string, unknown]>, options?: MsetOptions): SetResult[];
    keys(options?: ScanOptions): string[];
    count(options?: { namespace?: string; prefix?: string; match?: string }): number;
    entries<T = StoredValue>(options?: ScanOptions): Array<[string, T]>;
    values<T = StoredValue>(options?: ScanOptions): T[];
    stats(options?: ReadOptions): { shards: number; keys: number; bytes: number; perShard: Array<{ file: string; keys: number; bytes: number }> };
    rebalance(files: string[], options?: { overwrite?: boolean; verify?: boolean; read?: ReadOptions; open?: QeedOptions }): { from: number; to: number; keys: number; written: number; skipped: number; verified: number };
    query(options?: Qeed.ShardedQueryOptions): Qeed.ShardedQuery;
    acquireLock(name: string, options?: { ttl?: number; owner?: string }): Lock | null;
    releaseLock(name: string, token: string): boolean;
    renewLock(name: string, token: string, ttl?: number): Lock | null;
    withLock<T>(name: string, callback: () => T, options?: LockOptions): T;
    locks(): HeldLock[];
    purgeLocks(): number;
    clear(options?: ClearOptions): number;
    map<T>(callback: (shard: Qeed, index: number) => T): T[];
    close(): boolean;
  }

  interface CrdtOptions {
    replicaId?: string;
    namespace?: string;
  }

  interface CrdtClock {
    ts: number;
    counter: number;
    replica: string;
  }

  interface CrdtRegisterOp {
    kind: 'register';
    doc: string;
    field: string;
    value: unknown;
    replica: string;
    seq: number;
    clock: CrdtClock;
  }

  interface CrdtSetAddOp {
    kind: 'set-add';
    doc: string;
    field: string;
    element: unknown;
    tag: string;
    replica: string;
    seq: number;
    clock: CrdtClock;
  }

  interface CrdtSetRemoveOp {
    kind: 'set-remove';
    doc: string;
    field: string;
    element: unknown;
    tags: string[];
    replica: string;
    seq: number;
    clock: CrdtClock;
  }

  interface CrdtSeqInsertOp {
    kind: 'seq-insert';
    doc: string;
    field: string;
    id: string;
    after: string | null;
    value: unknown;
    replica: string;
    seq: number;
    clock: CrdtClock;
  }

  interface CrdtSeqDeleteOp {
    kind: 'seq-delete';
    doc: string;
    field: string;
    id: string;
    replica: string;
    seq: number;
    clock: CrdtClock;
  }

  type CrdtOp =
    | CrdtRegisterOp
    | CrdtSetAddOp
    | CrdtSetRemoveOp
    | CrdtSeqInsertOp
    | CrdtSeqDeleteOp;

  interface CrdtConflict {
    doc: string;
    field: string;
    winner: { replica: string; value: unknown; clock: CrdtClock };
    discarded: { replica: string; value: unknown; clock: CrdtClock }[];
  }

  interface CrdtSyncResult {
    sent: number;
    received: number;
  }

  interface CrdtApplyResult {
    applied: number;
    skipped: number;
  }

  interface CrdtSequenceEntry {
    id: string;
    value: unknown;
  }

  interface CrdtDoc {
    readonly name: string;
    set(field: string, value: unknown): CrdtOp;
    get<T = unknown>(field: string): T | undefined;
    add(field: string, element: unknown): CrdtOp;
    remove(field: string, element: unknown): CrdtOp;
    insert(field: string, index: number, value: unknown): CrdtOp;
    deleteAt(field: string, index: number): CrdtOp | null;
    list(field: string): unknown[];
    value(): Record<string, unknown>;
    ops(): CrdtOp[];
    conflicts(): CrdtConflict[];
  }

  interface Crdt {
    readonly replica: string;
    doc(name: string): CrdtDoc;
    applyOps(ops: CrdtOp[]): CrdtApplyResult;
    ops(options?: { doc?: string; since?: number }): CrdtOp[];
    exportOps(options?: { doc?: string; since?: number }): CrdtOp[];
    compact(options?: { doc?: string }): { documents: number; kept: number; dropped: number };
    exportTo(file: string, options?: { doc?: string; since?: number; append?: boolean }): { file: string; ops: number; appended: boolean };
    applyFrom(file: string, options?: { doc?: string }): { file: string; applied: number; skipped: number; malformed: number; headers: number };
    sync(peer: Crdt): CrdtSyncResult;
    conflicts(options?: { doc?: string }): CrdtConflict[];
    state(name: string): Record<string, unknown>;
    sequence(name: string, field: string): CrdtSequenceEntry[];
    documents(): string[];
    size(): number;
  }

  interface ClusterOptions {
    nodeId?: string;
    lease?: number;
    namespace?: string;
  }

  interface ClusterMember {
    nodeId: string;
    lastSeen: number;
    expiresAt: number;
    alive: boolean;
    leader: boolean;
  }

  interface ClusterLeader {
    nodeId: string;
    term: number;
    fence: number;
    expiresAt: number;
  }

  interface ClusterElection {
    elected: boolean;
    term: number;
    fence: number | null;
    leader: ClusterLeader | null;
  }

  interface ClusterLogEntry {
    index: number;
    term: number;
    fence: number;
    nodeId: string;
    at: number;
    kind: string;
    payload: unknown;
  }

  interface ClusterWriteResult {
    index: number;
    term: number;
    fence: number;
    result: unknown;
  }

  interface ClusterStatus {
    name: string;
    nodeId: string;
    leader: string | null;
    term: number;
    fence: number | null;
    isLeader: boolean;
    members: number;
    alive: number;
    lastIndex: number;
    logLength: number;
  }

  interface Cluster {
    readonly name: string;
    readonly nodeId: string;
    readonly lease: number;
    join(): { nodeId: string; term: number; members: ClusterMember[] };
    heartbeat(): { nodeId: string; leader: boolean; term: number };
    leave(): boolean;
    members(): ClusterMember[];
    leader(): ClusterLeader | null;
    campaign(): ClusterElection;
    renew(): boolean;
    resign(): boolean;
    isLeader(): boolean;
    fence(): number | null;
    write(callback: () => unknown, options?: { fence?: number; kind?: string; payload?: unknown }): ClusterWriteResult;
    log(options?: { since?: number; limit?: number }): ClusterLogEntry[];
    lastIndex(): number;
    appliedIndex(): number;
    exportLog(options?: { since?: number }): ClusterLogEntry[];
    applyLog(entries: ClusterLogEntry[], handler: (entry: ClusterLogEntry) => void): { applied: number; appliedIndex: number };
    status(): ClusterStatus;
  }

  interface MemoryOptions {
    embedder?: ((text: string) => Array<number> | Float32Array) | { embed(text: string): Array<number> | Float32Array };
    ttl?: number;
    maxItems?: number;
    halfLife?: number;
    lexicalWeight?: number;
    semanticWeight?: number;
    rerank?: (query: string, candidates: MemoryHit[]) => MemoryHit[];
    dedupe?: number;
    namespace?: string;
  }

  interface MemoryRecord {
    id: string;
    text: string;
    meta: Record<string, unknown>;
    importance: number;
    createdAt: number;
    updatedAt: number;
    lastAccessAt: number;
    hits: number;
  }

  interface MemoryHit {
    id: string;
    text: string;
    meta: Record<string, unknown>;
    importance: number;
    age: number;
    lexical: number;
    semantic: number;
    overlap: number;
    recency: number;
    score: number;
  }

  interface MemoryRecall {
    hits: MemoryHit[];
    sources: { lexical: number; semantic: number };
  }

  interface MemoryStats {
    items: number;
    vectors: number;
    ttl: number | null;
    maxItems: number | null;
    halfLife: number;
    dedupe: number | null;
  }

  interface Memory {
    readonly name: string;
    remember(text: string, options?: { id?: string; importance?: number; meta?: Record<string, unknown>; vector?: Array<number> | Float32Array }): { id: string; dims: number; created: boolean; merged?: boolean };
    get(id: string): MemoryRecord | undefined;
    list(): MemoryRecord[];
    recall(query: string, options?: { k?: number; candidates?: number; touch?: boolean }): MemoryRecall;
    forget(id: string): boolean;
    prune(options?: { ttl?: number; maxItems?: number }): { expired: number; evicted: number; kept: number };
    stats(): MemoryStats;
  }

  interface ShardedQueryOptions {
    namespace?: string;
    limit?: number;
    offset?: number;
  }

  interface ShardedQuery {
    where(field: string, value: unknown): ShardedQuery;
    where(field: string, operator: string, value: unknown): ShardedQuery;
    orWhere(field: string, value: unknown): ShardedQuery;
    orWhere(field: string, operator: string, value: unknown): ShardedQuery;
    prefix(value: string): ShardedQuery;
    sort(field: string, direction?: 'asc' | 'desc'): ShardedQuery;
    orderBy(field: string, direction?: 'asc' | 'desc'): ShardedQuery;
    limit(value: number): ShardedQuery;
    offset(value: number): ShardedQuery;
    select(...fields: string[]): ShardedQuery;
    pluck(field: string): ShardedQuery;
    get(): unknown[];
    all(): unknown[];
    first(): unknown;
    count(): number;
    exists(): boolean;
  }

  interface ServerOptions {
    port?: number;
    host?: string;
    token?: string;
    allowUnauthenticated?: boolean;
    maxBodyBytes?: number;
    timeoutMs?: number;
  }

  interface ServerHandle {
    server: { close(callback?: () => void): void; address(): unknown; listening: boolean };
    readonly url: string;
    readonly port: number;
    readonly host: string;
    address(): unknown;
    ready(): Promise<boolean>;
    close(): Promise<boolean>;
  }

  interface AuditEntry {
    seq: number;
    ts: number;
    op: string;
    namespace: string;
    key: string;
    hash: string;
    prev: string;
  }

  interface AuditVerifyReport {
    ok: boolean;
    checked: number;
    brokenAt: number | null;
    reason: 'chain' | 'hash' | null;
  }

  type Validator = (value: unknown, path?: string) => string | null;

  interface Validators {
    any(): Validator;
    string(options?: { min?: number; max?: number; pattern?: RegExp; enum?: string[] }): Validator;
    number(options?: { min?: number; max?: number }): Validator;
    integer(options?: { min?: number; max?: number }): Validator;
    boolean(): Validator;
    buffer(options?: { min?: number; max?: number }): Validator;
    date(): Validator;
    array(item?: Validator, options?: { min?: number; max?: number; unique?: boolean }): Validator;
    object(shape: Record<string, Validator>, options?: { strict?: boolean; allowNull?: boolean }): Validator;
    record(check?: Validator, options?: { max?: number }): Validator;
    union(list: Validator[]): Validator;
    literal(expected: unknown): Validator;
    optional(check: Validator): Validator;
    nullable(check: Validator): Validator;
    predicate(fn: (value: unknown) => boolean | string | null | undefined): Validator;
  }

  interface TransferOptions extends SetOptions {
    to?: string;
    overwrite?: boolean;
  }

  interface InspectResult<T = StoredValue> {
    key: string;
    namespace: string;
    type: string;
    value: T;
    meta: unknown;
    createdAt: number;
    updatedAt: number;
    expiresAt: number | null;
    ttl: number | null;
  }

  interface UpdateOptions extends ReadOptions {
    ttl?: number;
  }

  interface ScanOptions extends ReadOptions {
    prefix?: string;
    match?: string;
    reverse?: boolean;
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
    policy?: 'skip' | 'overwrite' | 'newer';
    format?: 'ndjson' | 'json' | 'jsonl' | 'csv';
    fts?: boolean;
    maxValueSize?: number;
  }

  interface ViewStats {
    added: number;
    removed: number;
    updated: number;
    refreshes: number;
    writes: number;
  }

  interface ViewSnapshot {
    name: string;
    namespace: string;
    size: number;
    stats: ViewStats;
  }

  interface View {
    name: string;
    namespace: string;
    readonly size: number;
    closed: boolean;
    stats: ViewStats;
    keys(): string[];
    has(key: string): boolean;
    get(key: string): unknown;
    entries(): Array<[string, unknown]>;
    values(): unknown[];
    snapshot(): ViewSnapshot;
    refresh(): ViewSnapshot;
    close(): boolean;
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
    namespaces?: Record<string, { hits: number; misses: number; hitRate: number }>;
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
    space: { pageSize: number; pages: number; freePages: number; fragmentation: number };
    metrics: Record<string, unknown>;
    errors: Record<string, number>;
  }

  interface RestorePreview {
    dryRun: true;
    ok: boolean;
    source: string;
    target: string;
    sourceBytes: number;
    keys: number;
    namespaces: Array<{ namespace: string; keys: number }>;
    schemaVersion: number | null;
    targetExists: boolean;
    targetIsDirectory: boolean;
    wouldOverwrite: boolean;
    remap: Record<string, string> | null;
  }

  interface HistogramSnapshot {
    buckets: Array<{ le: number; count: number }>;
    sum: number;
    count: number;
  }

  interface SpanRecord {
    name: string;
    op: string;
    startedAt: number;
    endedAt: number;
    durationMs: number;
    error: { code: string; message: string } | null;
    traceId?: string | null;
  }

  interface StatsSample {
    at: number;
    namespace: string | null;
    keys: number;
    bytes: number;
    expired: number;
    freePages: number;
    fragmentation: number;
    cacheEntries: number;
    hitRate: number;
  }

  interface WalStatus {
    mode: string;
    pageSize: number;
    pages: number;
    autoCheckpointPages: number;
    walBytes: number;
    checkpoints: number;
    lastCheckpointAt: number | null;
  }

  interface HealthReport {
    ok: boolean;
    version: string;
    namespace: string;
    file: string;
    space: { pageSize: number; pages: number; freePages: number; fragmentation: number };
    checks: Array<{ name: string; ok: boolean; detail: string }>;
    durationMs: number;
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

  interface AdviceResult {
    pageCount: number;
    pageSize: number;
    freePages: number;
    freeBytes: number;
    fileBytes: number;
    liveKeys: number;
    expiredKeys: number;
    recommendations: Array<{ action: 'vacuum' | 'sweep' | 'none'; reason: string; freePages?: number; freeBytes?: number; expired?: number }>;
  }

  interface BackupReport {
    path: string;
    integrity: string;
    keys: number;
    liveKeys: number;
    expiredKeys: number;
    bytes: number;
    namespaces: Array<{ namespace: string; count: number }>;
    newestWrite: number | null;
    schemaVersion: number | null;
  }

  interface CountOptions extends ReadOptions {
    prefix?: string;
    match?: string;
  }

  interface PageOptions extends ReadOptions {
    after?: string;
    limit?: number;
    prefix?: string;
    match?: string;
    reverse?: boolean;
  }

  interface PageResult {
    entries: Array<[string, unknown]>;
    cursor: string | null;
    hasMore: boolean;
  }

  interface StatResult {
    key: string;
    namespace: string;
    type: string;
    bytes: number;
    metaBytes: number;
    createdAt: number;
    updatedAt: number;
    expiresAt: number | null;
    ttl: number | null;
  }

  interface AggregateResult {
    count: number;
    sum: number;
    avg: number | null;
    min: number | null;
    max: number | null;
  }

  interface GroupEntry<V = unknown> {
    value: V | undefined;
    count: number;
    sum?: number;
    avg?: number | null;
    min?: number | null;
    max?: number | null;
  }

  type HavingOperator = 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | '=' | '==' | '!=' | '<>' | '>' | '>=' | '<' | '<=';

  type HavingCondition = number | Partial<Record<HavingOperator, number>>;

  interface HavingSpec {
    count?: HavingCondition;
    sum?: HavingCondition;
    avg?: HavingCondition;
    min?: HavingCondition;
    max?: HavingCondition;
  }

  interface GroupOptions {
    minCount?: number;
    limit?: number;
    aggregate?: string;
    having?: HavingSpec;
  }

  interface RecordedEvent {
    type: string;
    at: number;
    payload: unknown;
  }

  interface RecorderOptions {
    max?: number;
    types?: string[];
  }

  interface Recorder {
    startedAt: number;
    entries(): RecordedEvent[];
    counts(): Record<string, number>;
    clear(): void;
    stop(): void;
  }

  interface ConditionGroup {
    where(field: string, value: unknown): ConditionGroup;
    where(field: string, operator: Operator, value?: unknown): ConditionGroup;
    whereMeta(field: string, value: unknown): ConditionGroup;
    whereMeta(field: string, operator: Operator, value?: unknown): ConditionGroup;
    orWhere(field: string, value: unknown): ConditionGroup;
    orWhere(field: string, operator: Operator, value?: unknown): ConditionGroup;
    whereGroup(build: (group: ConditionGroup) => unknown): ConditionGroup;
    orWhereGroup(build: (group: ConditionGroup) => unknown): ConditionGroup;
  }

  type FilterScalar = string | number | boolean | null;

  type FilterValue = FilterScalar | FilterScalar[] | Record<string, unknown>;

  interface FilterSpec {
    [field: string]: FilterValue | FilterSpec[];
  }

  interface QueryHookEntry {
    kind: 'all' | 'count' | 'sample';
    sql: string;
    params: unknown[];
    namespace: string;
    namespaces: string[] | null;
    rows: number;
    durationMs: number;
  }

  interface PreparedQuery<P = Record<string, unknown>> {
    all(params?: P): Array<{ key: string; value: unknown }>;
    get(params?: P): Array<{ key: string; value: unknown }>;
    first(params?: P): { key: string; value: unknown } | undefined;
    count(params?: P): number;
    sql(params?: P): { sql: string; params: unknown[] };
  }

  interface ScopeOptions {
    namespace?: string;
    prefix?: string;
    readonly?: boolean;
  }

  interface ScopedHandle {
    namespace: string;
    prefix: string | null;
    readonly: boolean;
    describe(): string;
    get(key: string, options?: Qeed.ReadOptions): unknown;
    getRaw(key: string, options?: Qeed.ReadOptions): unknown;
    has(key: string, options?: Qeed.ReadOptions): boolean;
    set(key: string, value: unknown, options?: Qeed.SetOptions): unknown;
    delete(key: string, options?: Qeed.ReadOptions): boolean;
    inc(key: string, amount?: number, options?: { namespace?: string; ttl?: number; compress?: boolean; maxValueSize?: number; min?: number; max?: number }): number;
    keys(options?: { prefix?: string; limit?: number }): string[];
    values(options?: { prefix?: string; limit?: number }): unknown[];
    count(options?: { namespace?: string; prefix?: string; match?: string }): number;
    query<T = unknown>(options?: { namespace?: string; limit?: number }): Qeed.QueryBuilder<T>;
    mget(keys: string[], options?: Qeed.ReadOptions): unknown[];
    mset(entries: unknown, options?: Qeed.MsetOptions): unknown[];
  }

  interface KeyTemplate<T extends Record<string, unknown> = Record<string, unknown>> {
    pattern: string;
    segments: string[];
    types: Record<string, 'int' | 'uuid' | 'date' | 'string' | RegExp>;
    build(values: T): string;
    parse(key: string): T | null;
    matches(key: string): boolean;
  }

  interface AuditVerifyOptions {
    from?: number;
    limit?: number;
  }

  interface SeedReport {
    count: number;
    skipped: number;
    namespaces: string[];
    mode: 'bulk' | 'set';
  }

  interface SeedRow {
    namespace?: string;
    key: string;
    value: unknown;
    meta?: unknown;
    ttl?: number;
  }

  interface FileBudget {
    limit: number;
    bytes: number;
    remaining: number;
    pages: number;
    maxPages: number;
  }

  interface BulkLoadOptions extends SetOptions {
    overwrite?: boolean;
  }

  interface BulkLoadReport {
    count: number;
    skipped: number;
    mode: 'bulk' | 'set';
    durationMs: number;
  }

  interface QueryPlanRow {
    id: number;
    parent: number;
    notused: number;
    detail: string;
  }

  class QueryBuilder<T = StoredValue> {
    filter(spec: Qeed.FilterSpec): this;
    orFilter(spec: Qeed.FilterSpec): this;
    deadline(milliseconds: number): this;
    plan(): {
      sql: string;
      params: unknown[];
      plan: Array<{ id: number; parent: number; detail: string }>;
      verdict: 'index' | 'scan' | 'temp-btree' | 'no-op' | 'other';
      indexes: string[];
      warnings: Array<{ code: 'temp-btree' | 'full-scan' | 'filter-not-narrowed' | 'whole-namespace' | 'no-estimate'; message: string }>;
      estimate: number | null;
      estimateDetail: { rows: number; method: string; tableRows: number; steps: Array<{ detail: string; rows: number }> } | null;
      note: string;
    };
    map<T>(callback: (row: { key: string; value: unknown }, index: number) => T): T[];
    groupBy(field: string, options?: { aggregate?: string; having?: Array<{ field: string; operator: string; value?: unknown }>; minCount?: number; limit?: number }): Array<{ value: unknown; count: number; sum?: number; avg?: number | null; min?: number | null; max?: number | null }>;
    distinct(field: string): unknown[];
    countDistinct(field: string): number;
    explain(): Array<{ id: number; parent: number; detail: string }>;
    toSQL(): { sql: string; params: unknown[] };
    where(field: string, value: unknown): this;
    where(field: string, operator: Operator, value?: unknown): this;
    orWhere(field: string, value: unknown): this;
    orWhere(field: string, operator: Operator, value?: unknown): this;
    whereGroup(build: (group: Qeed.ConditionGroup) => unknown): this;
    orWhereGroup(build: (group: Qeed.ConditionGroup) => unknown): this;
    prefix(value: string): this;
    sort(field: string, direction?: 'asc' | 'desc'): this;
    limit(value: number): this;
    offset(value: number): this;
    select(...fields: string[]): this;
    pluck(field: string): this;
    nulls(position: 'first' | 'last'): this;
    after(key: string): this;
    namespaces(list: string[]): this;
    whereType(type: 'json' | 'buffer'): this;
    whereMeta(field: string, operator: Operator, value?: unknown): this;
    whereText(text: string): this;
    whereBetween(field: string, from: Date | number | string, to: Date | number | string): this;
    map<R>(callback: (row: { key: string; value: T }, index: number) => R): R[];
    each(callback: (row: { key: string; value: T }, index: number) => void): number;
    sample(size?: number): Array<{ key: string; value: T }>;
    aggregate(field: string): AggregateResult;
    sum(field: string): number;
    avg(field: string): number | null;
    min(field: string): number | null;
    max(field: string): number | null;
    groupBy<V = unknown>(field: string, options?: GroupOptions): Array<GroupEntry<V>>;
    distinct<V = unknown>(field: string): Array<V | undefined>;
    countDistinct(field: string): number;
    explain(): QueryPlanRow[];
    updateAll(change: object | ((value: T, key: string) => unknown), options?: UpdateOptions): number;
    deleteAll(): number;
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
  class DecryptionError extends QeedError {}
  class LockError extends QeedError {}
  class QueueError extends QeedError {}
  class SearchError extends QeedError {}
  class IntegrityError extends QeedError {}
  class ServerError extends QeedError {}

  interface Errors {
    QeedError: typeof QeedError;
    InvalidKeyError: typeof InvalidKeyError;
    InvalidValueError: typeof InvalidValueError;
    ValidationError: typeof ValidationError;
    TransactionError: typeof TransactionError;
    QueryError: typeof QueryError;
    BackupError: typeof BackupError;
    CacheError: typeof CacheError;
    DecryptionError: typeof DecryptionError;
    LockError: typeof LockError;
    QueueError: typeof QueueError;
    SearchError: typeof SearchError;
    IntegrityError: typeof IntegrityError;
    ServerError: typeof ServerError;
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
  delete(key: string): boolean;
  delete(key: string, options: Qeed.DeleteOptions & { cascade: true }): { removed: number; keys: string[] };
  delete(key: string, options: Qeed.DeleteOptions & { cascade?: false }): boolean;
  delete(key: string, options: Qeed.DeleteOptions): boolean | { removed: number; keys: string[] };
  clear(options?: Qeed.ClearOptions): number;
  rename(key: string, newKey: string, options?: { namespace?: string; to?: string; overwrite?: boolean }): boolean;
  copy(key: string, newKey: string, options?: { namespace?: string; to?: string; overwrite?: boolean }): boolean;
  move(key: string, namespace: string, options?: { namespace?: string; overwrite?: boolean }): boolean;
  touch(key: string, ttl: number, options?: Qeed.ReadOptions): boolean;
  expire(key: string, ttl: number, options?: Qeed.ReadOptions): boolean;
  persist(key: string, options?: Qeed.ReadOptions): boolean;
  deleteMany(keys: string[], options?: Qeed.ReadOptions): number;
  deletePrefix(prefix: string, options?: Qeed.ReadOptions): number;
  setPath<T = Qeed.StoredValue>(key: string, path: string, value: unknown, options?: Qeed.UpdateOptions): T;
  swap(keyA: string, keyB: string, options?: Qeed.ReadOptions): boolean;
  inspect<T = Qeed.StoredValue>(key: string, options?: Qeed.ReadOptions): Qeed.InspectResult<T> | undefined;
  count(options?: Qeed.CountOptions): number;
  page(options?: Qeed.PageOptions): Qeed.PageResult;
  stat(key: string, options?: Qeed.ReadOptions): Qeed.StatResult | undefined;
  getMeta(key: string, options?: Qeed.ReadOptions): Record<string, unknown> | null | undefined;
  setMeta(key: string, meta: Record<string, unknown>, options?: Qeed.ReadOptions): boolean;
  forEach<T = Qeed.StoredValue>(callback: (value: T, key: string) => void, options?: Qeed.ScanOptions): number;
  ensure<T = Qeed.StoredValue>(key: string, defaultValue: T, options?: { namespace?: string; ttl?: number; meta?: Record<string, unknown>; compress?: boolean; maxValueSize?: number }): T;
  update<T = Qeed.StoredValue>(key: string, value: T, options?: Qeed.UpdateOptions): boolean;
  merge<T extends object = Record<string, unknown>>(key: string, partial: object, options?: { namespace?: string; ttl?: number; compress?: boolean; maxValueSize?: number }): T;
  inc(key: string, amount?: number, options?: { namespace?: string; ttl?: number; compress?: boolean; maxValueSize?: number; min?: number; max?: number }): number;
  dec(key: string, amount?: number, options?: Qeed.UpdateOptions & { min?: number; max?: number }): number;
  push(key: string, values: unknown | unknown[], options?: Qeed.UpdateOptions): number;
  pull(key: string, target: unknown | ((item: unknown) => boolean), options?: Qeed.ReadOptions): number;
  keys(options?: Qeed.ScanOptions): string[];
  values<T = Qeed.StoredValue>(options?: Qeed.ScanOptions): T[];
  entries<T = Qeed.StoredValue>(options?: Qeed.ScanOptions): Array<[string, T]>;
  random<T = Qeed.StoredValue>(options?: Qeed.ReadOptions): Qeed.Entry<T> | undefined;
  stats(options?: Qeed.StatsOptions): Qeed.Stats;
  adaptCache(options?: { targetHitRate?: number; minEntries?: number; maxEntries?: number }): { from: number; to: number; hitRate: number; entries: number; targetHitRate: number; changed: boolean; reason: string };
  statementCache(): { limit: number; size: number; hits: number; misses: number; evictions: number; hitRate: number };
  withTrace<T>(traceId: string, callback: (handle: Qeed) => T): T;
  traceId(): string | null;
  setReferences(key: string, targets: string[], options?: Qeed.ReferenceOptions): { key: string; namespace: string; type: string | null; references: string[] };
  references(key: string, options?: Qeed.ReferenceOptions): string[];
  referencedBy(key: string, options?: Qeed.ReferenceOptions): string[];
  related(key: string, options?: Qeed.ReferenceOptions): Array<{ key: string; type: string | null; value: unknown; missing: boolean }>;
  derive(target: string, sources: string[], compute: (values: Array<unknown>, info: { sources: string[]; namespace: string }) => unknown, options?: Qeed.ReadOptions): unknown;
  derived(target: string, options?: Qeed.DerivedOptions): unknown;
  refreshDerived(target: string, options: Qeed.DerivedOptions): unknown;
  derivedKeys(options?: Qeed.ReadOptions): string[];
  removeDerived(target: string, options?: Qeed.ReadOptions): boolean;
  unresolvedReferences(options?: { namespace?: string }): Array<{ key: string; namespace: string; missing: string }>;
  expiring(options?: { withinMs?: number; limit?: number; namespace?: string }): Array<{ key: string; namespace: string; expiresAt: number; inMs: number }>;
  warmCache(options?: { limit?: number; prefix?: string; namespace?: string }): { warmed: number; skipped: number; keys: number };
  sampleStats(options?: Qeed.StatsOptions): Qeed.StatsSample;
  statsHistory(options?: { limit?: number }): Qeed.StatsSample[];
  clearStatsHistory(): number;
  saveQuery(name: string, spec: { filter?: Record<string, unknown>; sort?: string | { field: string; direction?: 'asc' | 'desc' }; limit?: number; offset?: number; pluck?: string; select?: string[]; namespaces?: string[] }): { name: string; spec: Record<string, unknown>; savedAt: number };
  savedQuery(name: string): { name: string; spec: Record<string, unknown>; savedAt: number } | null;
  savedQueries(): Array<{ name: string; spec: Record<string, unknown>; savedAt: number }>;
  deleteQuery(name: string): boolean;
  runSavedQuery(name: string): Array<{ key: string; value: unknown }>;
  growthProjection(options?: { horizonMs?: number }): { samples: number; horizonMs: number; bytesPerDay: number | null; projectedBytes: number | null; from: number | null; to: number | null; note: string };
  wal(): Qeed.WalStatus;
  prometheus(options?: { prefix?: string }): string;
  supportBundle(destination: string, options?: { paths?: boolean }): { file: string; bytes: number; sections: string[] };
  htmlReport(destination: string, options?: { paths?: boolean }): { file: string; bytes: number };
  optimize(): boolean;
  analyze(options?: Record<string, never>): { at: number; durationMs: number; statistics: number };
  getRaw(key: string, options?: Qeed.ReadOptions): { type: string; codec: string | null; bytes: Buffer } | undefined;
  tombstones(options?: Qeed.ReadOptions): Array<{ namespace: string; key: string; deletedAt: number }>;
  vacuum(options?: { incremental?: boolean }): boolean;
  health(): Qeed.HealthReport;
  refresh(): boolean;
  exportCSV(destination: string, options?: { namespace?: string }): { path: string; rows: number; bytes: number };
  dump(destination: string): { path: string; statements: number; rows: number; bytes: number };
  exportSchema(destination: string): { path: string; statements: number; tables: number; bytes: number };
  advice(): Qeed.AdviceResult;
  backupReport(source: string): Qeed.BackupReport;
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

  setIf(key: string, expected: unknown | typeof Qeed.MISSING | ((current: unknown) => boolean), value: unknown, options?: { namespace?: string; ttl?: number; meta?: Record<string, unknown>; compress?: boolean; maxValueSize?: number }): boolean;
  mget<T = Qeed.StoredValue>(keys: string[], options?: Qeed.ReadOptions): Array<T | undefined>;
  mset(entries: Array<[string, unknown] | { key: string; value: unknown; options?: Qeed.SetOptions }> | Record<string, unknown>, options?: Qeed.MsetOptions): Qeed.SetResult[];
  fileBudget(): Qeed.FileBudget | null;
  scope(options: Qeed.ScopeOptions): Qeed.ScopedHandle;
  /** `run` must be synchronous: an async function is refused before it runs, because its writes would land after the transaction closed. */
  runMaintenance(options?: { vacuum?: boolean; incremental?: boolean }): { task: string; at: number; count: number; durationMs: number };
  maintenanceDue(options: { everyMs: number }): { due: boolean; lastAt: number | null; count: number; everyMs: number };
  openRecord(): { count: number; firstOpenedAt: number; lastOpenedAt: number; lastOpenedBy: { pid: number; version: string; node: string } } | null;
  writeBudget(): { writes: number; perMs: number; used: number; remaining: number; resetAt: number | null } | null;
  find(spec?: Qeed.FilterSpec, options?: { namespace?: string; limit?: number; offset?: number; sort?: Record<string, 'asc' | 'desc'> }): Array<{ key: string; value: unknown }>;
  topPrefixes(options?: { namespace?: string; limit?: number; depth?: number; delimiter?: string }): Array<{ prefix: string; keys: number; bytes: number }>;
  hotKeys(options?: { limit?: number }): Array<{ namespace: string; key: string; accesses: number; bytes: number }>;
  sizeHistogram(options?: { namespace?: string; buckets?: number[] }): { keys: number; bytes: number; largest: number; buckets: Array<{ upTo: number | null; count: number }> };
  listeners(): { events: Record<string, number>; total: number; watchers: number; taps: number };
  eventCounts(): Record<string, number>;
  closeOnExit(signals?: string[]): () => void;
  slowOps(): Array<{ op: string; durationMs: number; at: number }>;
  clearSlowOps(): number;

  slowQueries(): Array<{ sql: string; namespaces: string[]; rows: number; kind: string; durationMs: number; at: number }>;
  clearSlowQueries(): number;
  migrate(name: string, run: () => unknown): { name: string; applied: boolean };
  migrations(): Array<{ name: string; appliedAt: number | null }>;
  assertNoWrite<T>(fn: () => T): T;
  seed(fixtures: Record<string, Record<string, unknown>> | Qeed.SeedRow[], options?: Qeed.BulkLoadOptions): Qeed.SeedReport;
  record(options?: Qeed.RecorderOptions): Qeed.Recorder;
  prepareQuery<P = Record<string, unknown>>(build: (query: Qeed.QueryBuilder<unknown>, params: P) => Qeed.QueryBuilder<unknown>): Qeed.PreparedQuery<P>;
  preparedStatements(): number;
  bulkLoad(entries: Array<[string, unknown]> | Array<{ key: string; value: unknown; options?: Qeed.SetOptions }> | Record<string, unknown>, options?: Qeed.BulkLoadOptions): Qeed.BulkLoadReport;
  batch(operations: Qeed.BatchOperation[]): unknown[];
  many(operations: Qeed.BatchOperation[]): unknown[];
  iterate(options?: Qeed.IterateOptions): AsyncGenerator<[string, Qeed.StoredValue], void, unknown>;
  changes(options?: { since?: number; limit?: number }): Qeed.ChangeEntry[];
  changeSequence(): number;
  history(key: string, options?: Qeed.HistoryOptions): Qeed.HistoryVersion[];
  revert(key: string, options?: Qeed.RevertOptions): boolean;
  at(timestamp: number, options?: Qeed.ReadOptions & { limit?: number }): Record<string, Qeed.StoredValue>;
  acquireLock(name: string, options?: { ttl?: number; owner?: string }): Qeed.Lock | null;
  releaseLock(name: string, token: string): boolean;
  renewLock(name: string, token: string, ttl?: number): Qeed.Lock | null;
  locks(): Qeed.HeldLock[];
  purgeLocks(): number;
  withLock<T>(name: string, callback: () => T, options?: Qeed.LockOptions): T;
  search(text: string, options?: Qeed.SearchOptions): Qeed.SearchHit[];
  rebuildSearchIndex(): { indexed: number; durationMs: number };
  createMetaIndex(field: string): { name: string; field: string; created: boolean };
  dropMetaIndex(field: string): boolean;
  indexes(): Array<{ name: string; table: string; sql: string | null }>;
  verify(options?: { deep?: boolean }): Qeed.VerifyReport;
  repair(options?: Qeed.RepairOptions): Qeed.RepairReport;
  defineSchema(pattern: string, validator: Qeed.Validator): this;
  defineKeySchema(pattern: string, types: Record<string, 'int' | 'uuid' | 'date' | 'string' | RegExp>): this;
  removeKeySchema(pattern: string): boolean;
  keySchemas(): string[];
  removeSchema(pattern: string): boolean;
  validate(key: string, value: unknown, options?: Qeed.ReadOptions): boolean;
  /** Runs plugin.install(handle) once, immediately, and records plugin.name. Throws a ValidationError when the plugin has no name or no install function, and a QeedError with code QEED_EXISTS when the name is already installed. Nothing is written to the file: a plugin is per handle and is registered again on a new one. */
  use(plugin: Qeed.Plugin): this;
  /** The names installed on this handle, in the order they were installed. */
  plugins(): string[];
  watchShared(pattern: string, listener: (entry: Qeed.ChangeEntry) => void, options?: { interval?: number; since?: number; namespace?: string }): Qeed.Unwatch;
  liveQuery(source: (() => unknown) | { get(): unknown }, listener: (result: unknown, previous: unknown) => void, options?: { poll?: number; immediate?: boolean }): { stop(): void; refresh(): void };
  listen(options?: Qeed.ServerOptions): Qeed.ServerHandle;
  queue(name: string, options?: Qeed.QueueOptions): Qeed.Queue;
  vectors(options?: Qeed.VectorOptions): Qeed.VectorStore;
  view(name: string, predicate: (value: unknown, key: string) => boolean, options?: { namespace?: string }): Qeed.View;
  views(): Array<{ name: string; namespace: string; size: number; stats: Qeed.ViewStats }>;
  dropView(name: string): boolean;
  crdt(options?: Qeed.CrdtOptions): Qeed.Crdt;
  cluster(name: string, options?: Qeed.ClusterOptions): Qeed.Cluster;
  memory(name: string, options?: Qeed.MemoryOptions): Qeed.Memory;
  branch(name: string, options?: { overwrite?: boolean }): Qeed.BranchResult;
  mergeBranch(name: string, options?: Qeed.BranchMergeOptions): Qeed.BranchMergeReport;
  branches(): Qeed.BranchInfo[];
  checkout(name: string): Qeed.RestoreResult;
  dropBranch(name: string): boolean;
  backupRotating(directory: string, options?: { keep?: number; prefix?: string }): Qeed.RotateResult;
  readonly audit: {
    count(): number;
    list(limit?: number): Qeed.AuditEntry[];
    verify(options?: Qeed.AuditVerifyOptions): Qeed.AuditVerifyReport;
    assertIntact(options?: { from?: number; limit?: number }): Qeed.AuditVerifyReport;
  };
  readonly metrics: {
    readonly startedAt: number;
    increment(name: string, by?: number): unknown;
    observe(name: string, durationMs: number): unknown;
    time(name: string): () => void;
    get(name: string): number;
    snapshot(): { startedAt: number; uptimeMs: number; counters: Record<string, number>; timings: Record<string, { count: number; totalMs: number; avgMs: number; minMs: number; maxMs: number }>; histograms: Record<string, Qeed.HistogramSnapshot> };
    reset(): unknown;
    histogram(name: string, buckets?: number[]): { observe(value: number): unknown; snapshot(): Qeed.HistogramSnapshot };
    histograms(): Record<string, Qeed.HistogramSnapshot>;
  };
  readonly cache: { clear(namespace?: string): void; clearPrefix(prefix: string, options?: Qeed.ReadOptions): number; stats(): Qeed.CacheStats; readonly size: number };
  readonly database: {
    readonly db: unknown;
    readonly schemaVersion: number;
    readonly file: string;
    dataVersion(): number;
    sweep(limit?: number): number;
  };

  mmap(): { requested: number; actual: number; active: boolean };
  containerLimits(): Qeed.ContainerLimits;
  collection<T = unknown>(name: string, options?: Qeed.CollectionOptions<T>): Qeed.Collection<T>;
  flushMetrics(options?: Qeed.ReadOptions): { at: number; metrics: unknown };
  storedMetrics(options?: Qeed.ReadOptions): { at: number; metrics: unknown } | null;

  static errors: Qeed.Errors;
  static version: string;
  static validators: Qeed.Validators;
  static readonly MISSING: unique symbol;
  static restoreTo(source: string, target: string, options: { dryRun: true; remap?: Record<string, string> }): Qeed.RestorePreview;
  static restoreTo(source: string, target: string, options?: { overwrite?: boolean; remap?: Record<string, string>; open?: Qeed.QeedOptions }): Qeed;
  static optionsFromEnv(env?: Record<string, string | undefined>, prefix?: string): Qeed.QeedOptions;
  static containerLimits(options?: { root?: string }): { source: 'cgroup2' | 'cgroup1' | 'none'; memoryBytes: number | null; cpus: number | null };
  static shape(spec: Record<string, string | Qeed.Validator | Record<string, unknown>>, options?: { strict?: boolean; allowNull?: boolean }): Qeed.Validator;
  static keyTemplate<T extends Record<string, unknown> = Record<string, unknown>>(pattern: string, types: Record<string, 'int' | 'uuid' | 'date' | 'string' | RegExp>): Qeed.KeyTemplate<T>;
  static reopen(handle: Qeed, options?: Qeed.QeedOptions & { reopenAttempts?: number; reopenWait?: number; reopenBudget?: number }): Qeed;

  static sharded(files: string[], options?: Qeed.QeedOptions): Qeed.Sharded;
}

export = Qeed;
