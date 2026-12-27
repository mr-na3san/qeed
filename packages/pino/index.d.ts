import { Writable } from 'node:stream';
import Qeed = require('@na3san/qeed');

declare namespace createTransport {
  interface QeedPinoOptions {
    db?: Qeed;
    file?: string;
    namespace?: string;
    keyPrefix?: string;
    ttlMs?: number;
    store?: boolean;
    preset?: 'fast' | 'balanced' | 'durable';
    compression?: 'off' | 'auto';
    encryptionKey?: Uint8Array | string | null;
    cacheEnabled?: boolean;
  }

  interface QeedWriter {
    db: Qeed;
    namespace: string;
    writeLine(line: string): void;
    writeChunk(chunk: string | Buffer | Uint8Array): void;
    flush(): void;
    close(): void;
  }

  interface QeedStream extends Writable {
    qeed: Qeed;
    namespace: string;
  }

  interface QeedTransport extends Writable {
    qeed: Qeed;
    namespace: string;
    flushSync(): void;
    flush(callback?: () => void): void;
  }

  function createWriter(options?: QeedPinoOptions): QeedWriter;
  function createStream(options?: QeedPinoOptions): QeedStream;
  function createTransport(options?: QeedPinoOptions): QeedTransport;
}

declare function createTransport(options?: createTransport.QeedPinoOptions): createTransport.QeedTransport;

export = createTransport;
