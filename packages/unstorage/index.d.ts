import type { Driver } from 'unstorage';
import Qeed = require('@na3san/qeed');

export interface QeedUnstorageOptions {
  db: Qeed;
  namespace?: string;
  ttl?: number;
}

declare function qeedDriver(options: QeedUnstorageOptions): Driver<QeedUnstorageOptions, Qeed>;

export default qeedDriver;
