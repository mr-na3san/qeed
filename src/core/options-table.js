'use strict';

// The option keys each public method accepts. A key a method does not declare is refused,
// so a typo is an error instead of a silently different behaviour. A method that passes
// its options object on to a helper or a manager inherits that target's keys, which are
// listed in FORWARD_TARGETS with the file the test re-reads them from.

const METHOD_OPTIONS = Object.create(null);

METHOD_OPTIONS.acquireLock = new Set(["owner", "ttl"]);
METHOD_OPTIONS.analyze = new Set([]);
METHOD_OPTIONS.adaptCache = new Set(["maxEntries", "minEntries", "targetHitRate"]);
METHOD_OPTIONS.at = new Set(["history", "limit", "namespace"]);
METHOD_OPTIONS.backup = new Set(["overwrite"]);
METHOD_OPTIONS.backupRotating = new Set(["keep", "prefix"]);
METHOD_OPTIONS.branch = new Set(["overwrite"]);
METHOD_OPTIONS.bulkLoad = new Set(["compress", "history", "maxNamespaceBytes", "maxValueSize", "meta", "namespace", "overwrite", "previous", "ttl"]);
METHOD_OPTIONS.changes = new Set(["limit", "since"]);
METHOD_OPTIONS.clear = new Set(["all", "fts", "namespace"]);
METHOD_OPTIONS.cluster = new Set(["lease", "namespace", "nodeId"]);
METHOD_OPTIONS.collection = new Set(["namespace", "shape", "validate"]);
METHOD_OPTIONS.containerLimits = new Set(["root"]);
METHOD_OPTIONS.copy = new Set(["namespace", "overwrite", "to"]);
METHOD_OPTIONS.count = new Set(["match", "namespace", "prefix"]);
METHOD_OPTIONS.crdt = new Set(["namespace", "replicaId"]);
METHOD_OPTIONS.dec = new Set(["compress", "max", "maxValueSize", "min", "namespace", "ttl"]);
METHOD_OPTIONS.delete = new Set(["cascade", "history", "namespace", "secure"]);
METHOD_OPTIONS.deleteMany = new Set(["namespace"]);
METHOD_OPTIONS.deletePrefix = new Set(["namespace"]);
METHOD_OPTIONS.derive = new Set(["namespace"]);
METHOD_OPTIONS.derived = new Set(["compute", "namespace"]);
METHOD_OPTIONS.derivedKeys = new Set(["namespace"]);
METHOD_OPTIONS.dump = new Set([]);
METHOD_OPTIONS.ensure = new Set(["compress", "maxValueSize", "meta", "namespace", "ttl"]);
METHOD_OPTIONS.entries = new Set(["limit", "match", "namespace", "offset", "prefix", "reverse"]);
METHOD_OPTIONS.expire = new Set(["namespace"]);
METHOD_OPTIONS.expiring = new Set(["limit", "namespace", "withinMs"]);
METHOD_OPTIONS.export = new Set(["namespace", "overwrite", "prefix"]);
METHOD_OPTIONS.exportCSV = new Set(["namespace"]);
METHOD_OPTIONS.find = new Set(["limit", "namespace", "offset", "sort"]);
METHOD_OPTIONS.flushMetrics = new Set(["namespace"]);
METHOD_OPTIONS.forEach = new Set(["limit", "match", "namespace", "offset", "prefix", "reverse"]);
METHOD_OPTIONS.get = new Set(["namespace"]);
METHOD_OPTIONS.getMeta = new Set(["namespace"]);
METHOD_OPTIONS.getRaw = new Set(["namespace"]);
METHOD_OPTIONS.growthProjection = new Set(["horizonMs"]);
METHOD_OPTIONS.has = new Set(["namespace"]);
METHOD_OPTIONS.history = new Set(["history", "limit", "namespace"]);
METHOD_OPTIONS.hotKeys = new Set(["limit"]);
METHOD_OPTIONS.htmlReport = new Set(["paths"]);
METHOD_OPTIONS.import = new Set(["format", "fts", "maxValueSize", "namespace", "overwrite", "policy"]);
METHOD_OPTIONS.inc = new Set(["compress", "max", "maxValueSize", "min", "namespace", "ttl"]);
METHOD_OPTIONS.inspect = new Set(["namespace"]);
METHOD_OPTIONS.iterate = new Set(["batchSize", "limit", "namespace", "prefix", "reverse"]);
METHOD_OPTIONS.keys = new Set(["limit", "match", "namespace", "offset", "prefix", "reverse"]);
METHOD_OPTIONS.listen = new Set(["allowUnauthenticated", "host", "maxBodyBytes", "maxValueSize", "port", "timeoutMs", "token"]);
METHOD_OPTIONS.liveQuery = new Set(["immediate", "poll"]);
METHOD_OPTIONS.maintenanceDue = new Set(["everyMs"]);
METHOD_OPTIONS.memory = new Set(["dedupe", "embedder", "halfLife", "lexicalWeight", "maxItems", "namespace", "rerank", "semanticWeight", "ttl"]);
METHOD_OPTIONS.merge = new Set(["compress", "maxValueSize", "namespace", "ttl"]);
METHOD_OPTIONS.mergeBranch = new Set(["dryRun", "readd", "strategy"]);
METHOD_OPTIONS.mget = new Set(["namespace"]);
METHOD_OPTIONS.move = new Set(["namespace", "overwrite", "to"]);
METHOD_OPTIONS.mset = new Set(["chunkSize", "compress", "maxValueSize", "meta", "namespace", "previous", "ttl"]);
METHOD_OPTIONS.page = new Set(["after", "limit", "match", "namespace", "prefix", "reverse"]);
METHOD_OPTIONS.persist = new Set(["namespace"]);
METHOD_OPTIONS.prometheus = new Set(["prefix"]);
METHOD_OPTIONS.pull = new Set(["compress", "maxValueSize", "namespace"]);
METHOD_OPTIONS.purgeLocks = new Set(["olderThanMs", "windowMs"]);
METHOD_OPTIONS.push = new Set(["compress", "maxValueSize", "namespace", "ttl"]);
METHOD_OPTIONS.query = new Set(["aggregate", "decode", "handle", "having", "limit", "minCount", "namespace", "now", "opaque", "ttl"]);
METHOD_OPTIONS.queue = new Set(["backoff", "delay", "factor", "jitter", "lease", "maxAttempts", "maxDelay", "namespace"]);
METHOD_OPTIONS.random = new Set(["namespace"]);
METHOD_OPTIONS.record = new Set(["max", "types"]);
METHOD_OPTIONS.referencedBy = new Set(["namespace", "type"]);
METHOD_OPTIONS.references = new Set(["namespace", "type"]);
METHOD_OPTIONS.refreshDerived = new Set(["compute", "namespace"]);
METHOD_OPTIONS.related = new Set(["namespace", "type"]);
METHOD_OPTIONS.removeDerived = new Set(["namespace"]);
METHOD_OPTIONS.rename = new Set(["namespace", "overwrite", "to"]);
METHOD_OPTIONS.reopen = new Set(["allowKeys", "allowPaths", "audit", "autoSweep", "busyRetries", "busyRetryBudget", "busyTimeout", "cacheConsistency", "cacheEnabled", "cacheEntries", "cacheMaxBytes", "changeLog", "clockGuard", "clockToleranceMs", "compressAbove", "compression", "debug", "encryptionKey", "fileMustExist", "fts", "history", "historyMaxVersions", "jsonb", "journalMode", "keyPolicy", "maxFileBytes", "maxKeys", "maxNamespaceBytes", "maxValueSize", "metricsStore", "mmapSize", "namespace", "negativeCacheMs", "now", "onQuery", "onSpan", "openRecord", "preset", "quickCheck", "readonly", "redactKeys", "redactPatterns", "redactReplacement", "reopenAttempts", "reopenBudget", "reopenWait", "slidingTtl", "slowOpMs", "slowQueryMs", "sqliteCacheSize", "statementCacheEntries", "sweeperInterval", "synchronous", "tempStore", "walAutocheckpoint", "writeBudget"]);
METHOD_OPTIONS.repair = new Set(["force", "quarantine", "readonly", "rebuildSearch", "vacuum"]);
METHOD_OPTIONS.restoreTo = new Set(["dryRun", "open", "overwrite", "remap"]);
METHOD_OPTIONS.revert = new Set(["compress", "history", "maxValueSize", "namespace", "seq", "ttl"]);
METHOD_OPTIONS.runMaintenance = new Set(["incremental", "vacuum"]);
METHOD_OPTIONS.sampleStats = new Set(["namespace", "redact"]);
METHOD_OPTIONS.scope = new Set(["namespace", "prefix", "readonly"]);
METHOD_OPTIONS.search = new Set(["limit", "namespace", "offset", "withValues"]);
METHOD_OPTIONS.seed = new Set(["compress", "history", "maxNamespaceBytes", "maxValueSize", "meta", "namespace", "overwrite", "previous", "ttl"]);
METHOD_OPTIONS.set = new Set(["compress", "maxValueSize", "meta", "namespace", "previous", "ttl"]);
METHOD_OPTIONS.setIf = new Set(["compress", "maxValueSize", "meta", "namespace", "ttl"]);
METHOD_OPTIONS.setMeta = new Set(["namespace"]);
METHOD_OPTIONS.setPath = new Set(["namespace", "ttl"]);
METHOD_OPTIONS.setReferences = new Set(["namespace", "type"]);
METHOD_OPTIONS.shape = new Set(["allowNull", "strict"]);
METHOD_OPTIONS.sizeHistogram = new Set(["buckets", "namespace"]);
METHOD_OPTIONS.stat = new Set(["namespace"]);
METHOD_OPTIONS.stats = new Set(["namespace", "redact"]);
METHOD_OPTIONS.statsHistory = new Set(["limit"]);
METHOD_OPTIONS.storedMetrics = new Set(["namespace"]);
METHOD_OPTIONS.supportBundle = new Set(["paths"]);
METHOD_OPTIONS.swap = new Set(["namespace"]);
METHOD_OPTIONS.tombstones = new Set(["namespace"]);
METHOD_OPTIONS.topPrefixes = new Set(["delimiter", "depth", "limit", "namespace"]);
METHOD_OPTIONS.touch = new Set(["namespace"]);
METHOD_OPTIONS.unresolvedReferences = new Set(["namespace"]);
METHOD_OPTIONS.update = new Set(["compress", "maxValueSize", "namespace", "ttl"]);
METHOD_OPTIONS.vacuum = new Set(["incremental"]);
METHOD_OPTIONS.validate = new Set(["namespace"]);
METHOD_OPTIONS.values = new Set(["limit", "match", "namespace", "offset", "prefix", "reverse"]);
METHOD_OPTIONS.vectors = new Set(["metric", "prefix"]);
METHOD_OPTIONS.view = new Set(["namespace"]);
METHOD_OPTIONS.verify = new Set(["deep"]);
METHOD_OPTIONS.warmCache = new Set(["limit", "namespace", "prefix"]);
METHOD_OPTIONS.watch = new Set(["namespace"]);
METHOD_OPTIONS.watchShared = new Set(["interval", "namespace", "since"]);
METHOD_OPTIONS.withLock = new Set(["owner", "ttl", "wait"]);

// For each method, what it forwards its options object to.
const FORWARD_TARGETS = Object.create(null);

FORWARD_TARGETS.acquireLock = ["this.lockManager.acquire"];
FORWARD_TARGETS.at = ["this.#ns"];
FORWARD_TARGETS.backup = ["this.backups.create"];
FORWARD_TARGETS.bulkLoad = ["this.#ns", "this.set"];
FORWARD_TARGETS.clear = ["this.#ns"];
FORWARD_TARGETS.cluster = ["Cluster"];
FORWARD_TARGETS.constructor = ["normalizeOptions"];
FORWARD_TARGETS.containerLimits = ["containerLimits"];
FORWARD_TARGETS.copy = ["this.#transfer"];
FORWARD_TARGETS.count = ["this.#ns"];
FORWARD_TARGETS.crdt = ["Crdt"];
FORWARD_TARGETS.dec = ["this.inc"];
FORWARD_TARGETS.delete = ["this.#ns", "this.delete"];
FORWARD_TARGETS.deleteMany = ["this.#ns"];
FORWARD_TARGETS.deletePrefix = ["this.#ns"];
FORWARD_TARGETS.derive = ["this.#ns"];
FORWARD_TARGETS.derived = ["this.#ns"];
FORWARD_TARGETS.ensure = ["this.#encode", "this.#ns"];
FORWARD_TARGETS.entries = ["this.#ns", "this.#scan"];
FORWARD_TARGETS.expire = ["this.touch"];
FORWARD_TARGETS.export = ["this.#exportRows"];
FORWARD_TARGETS.find = ["this.#ns"];
FORWARD_TARGETS.forEach = ["this.entries"];
FORWARD_TARGETS.get = ["this.#ns"];
FORWARD_TARGETS.getMeta = ["this.#ns"];
FORWARD_TARGETS.getRaw = ["this.#ns"];
FORWARD_TARGETS.has = ["this.#ns"];
FORWARD_TARGETS.history = ["this.#ns"];
FORWARD_TARGETS.htmlReport = ["this.#diagnostics"];
FORWARD_TARGETS.inc = ["this.#encode", "this.#ns"];
FORWARD_TARGETS.inspect = ["this.#ns"];
FORWARD_TARGETS.iterate = ["this.#ns"];
FORWARD_TARGETS.keys = ["this.#ns", "this.#scan"];
FORWARD_TARGETS.listen = ["createServer"];
FORWARD_TARGETS.memory = ["Memory"];
FORWARD_TARGETS.merge = ["this.#encode", "this.#ns"];
FORWARD_TARGETS.mget = ["this.#ns"];
FORWARD_TARGETS.move = ["this.#transfer"];
FORWARD_TARGETS.mset = ["this.set"];
FORWARD_TARGETS.page = ["this.#ns"];
FORWARD_TARGETS.persist = ["this.#ns"];
FORWARD_TARGETS.pull = ["this.#encode", "this.#ns"];
FORWARD_TARGETS.push = ["this.#encode", "this.#ns"];
FORWARD_TARGETS.query = ["this.#ns", "QueryBuilder"];
FORWARD_TARGETS.queue = ["Queue"];
FORWARD_TARGETS.random = ["this.#ns"];
FORWARD_TARGETS.referencedBy = ["this.#ns"];
FORWARD_TARGETS.references = ["this.#ns"];
FORWARD_TARGETS.refreshDerived = ["this.#ns"];
FORWARD_TARGETS.related = ["this.#ns"];
FORWARD_TARGETS.removeDerived = ["this.#ns"];
FORWARD_TARGETS.rename = ["this.#transfer"];
FORWARD_TARGETS.reopen = ["CONSTRUCTOR"];
FORWARD_TARGETS.repair = ["this.integrity.repair"];
FORWARD_TARGETS.revert = ["this.#encode", "this.#ns"];
FORWARD_TARGETS.sampleStats = ["this.#statsBody"];
FORWARD_TARGETS.scope = ["createScope"];
FORWARD_TARGETS.search = ["this.searchIndex.search"];
FORWARD_TARGETS.seed = ["this.#ns", "this.bulkLoad"];
FORWARD_TARGETS.set = ["this.#encode", "this.#ns"];
FORWARD_TARGETS.setIf = ["this.#encode", "this.#ns"];
FORWARD_TARGETS.setMeta = ["this.#ns"];
FORWARD_TARGETS.setPath = ["this.#ns"];
FORWARD_TARGETS.setReferences = ["this.#ns"];
FORWARD_TARGETS.shape = ["validators.shape"];
FORWARD_TARGETS.sizeHistogram = ["this.#ns"];
FORWARD_TARGETS.stat = ["this.#ns"];
FORWARD_TARGETS.stats = ["this.#statsBody"];
FORWARD_TARGETS.supportBundle = ["this.#diagnostics"];
FORWARD_TARGETS.swap = ["this.#ns"];
FORWARD_TARGETS.topPrefixes = ["this.#ns"];
FORWARD_TARGETS.touch = ["this.#ns"];
FORWARD_TARGETS.update = ["this.#encode", "this.#ns"];
FORWARD_TARGETS.validate = ["this.#ns"];
FORWARD_TARGETS.values = ["this.#ns", "this.#scan"];
FORWARD_TARGETS.vectors = ["Vectors"];
FORWARD_TARGETS.view = ["this.viewManager.create"];
FORWARD_TARGETS.verify = ["this.integrity.verify"];
FORWARD_TARGETS.withLock = ["this.acquireLock"];

// Where a target's keys are read from, for the test that checks both directions.
const TARGET_SOURCES = {
  'this.#ns': { file: 'src/index.js', fn: '#ns' },
  'this.#encode': { file: 'src/index.js', fn: '#encode' },
  'this.#scan': { file: 'src/index.js', fn: '#scan' },
  'this.#transfer': { file: 'src/index.js', fn: '#transfer' },
  'this.#statsBody': { file: 'src/index.js', fn: '#statsBody' },
  'this.#diagnostics': { file: 'src/index.js', fn: '#diagnostics' },
  'this.#exportRows': { file: 'src/index.js', fn: '#exportRows' },
  'this.lockManager.acquire': { file: 'src/managers/locks.js', fn: 'acquire' },
  'this.viewManager.create': { file: 'src/managers/views.js', fn: 'create' },
  'this.backups.create': { file: 'src/managers/backup.js', fn: 'create' },
  'this.integrity.repair': { file: 'src/managers/integrity.js', fn: 'repair' },
  'this.integrity.verify': { file: 'src/managers/integrity.js', fn: 'verify' },
  'this.searchIndex.search': { file: 'src/managers/search.js', fn: 'search' },
  createServer: { file: 'src/server.js', fn: 'createServer' },
  createScope: { file: 'src/core/scope.js', fn: 'createScope' },
  Queue: { file: 'src/managers/queue.js', fn: 'constructor', klass: 'Queue' },
  Memory: { file: 'src/managers/memory.js', fn: 'constructor', klass: 'Memory' },
  Cluster: { file: 'src/managers/cluster.js', fn: 'constructor', klass: 'Cluster' },
  Vectors: { file: 'src/managers/vectors.js', fn: 'constructor', klass: 'Vectors' },
  Crdt: { file: 'src/managers/crdt.js', fn: 'constructor', klass: 'Crdt' },
  containerLimits: { file: 'src/core/database.js', fn: 'containerLimits' },
  CONSTRUCTOR: { file: 'src/index.js', fn: 'OPTION_KEYS' },
  QueryBuilder: { file: 'src/query/builder.js', fn: 'constructor', klass: 'QueryBuilder' },
  'validators.shape': { file: 'src/managers/validation.js', fn: 'shape' },
};

module.exports = { METHOD_OPTIONS, FORWARD_TARGETS, TARGET_SOURCES };
