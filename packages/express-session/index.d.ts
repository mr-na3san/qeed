import { Store, SessionData } from 'express-session';
import Qeed = require('@na3san/qeed');

export interface QeedSessionStoreOptions {
  db: Qeed;
  namespace?: string;
  prefix?: string;
  ttlMs?: number;
  pageSize?: number;
}

export class QeedSessionStore extends Store {
  constructor(options: QeedSessionStoreOptions);
  db: Qeed;
  namespace: string;
  prefix: string;
  ttlMs: number;
  pageSize: number;
  get(sid: string, callback: (error: any, session?: SessionData | null) => void): void;
  set(sid: string, session: SessionData, callback?: (error?: any) => void): void;
  touch(sid: string, session: SessionData, callback?: () => void): void;
  destroy(sid: string, callback?: (error?: any) => void): void;
  length(callback: (error: any, length: number) => void): void;
  clear(callback?: (error?: any) => void): void;
  all(callback: (error: any, sessions?: SessionData[]) => void): void;
}

export function createStore(options: QeedSessionStoreOptions): QeedSessionStore;

export default QeedSessionStore;
