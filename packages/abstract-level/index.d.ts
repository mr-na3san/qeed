import { AbstractLevel, AbstractDatabaseOptions } from 'abstract-level';
import Qeed = require('@na3san/qeed');

export interface QeedLevelOptions extends AbstractDatabaseOptions<string, string> {
  namespace?: string;
  db?: Qeed;
  pageSize?: number;
}

export class QeedLevel extends AbstractLevel<string, string, string | Buffer> {
  constructor(location: string, options?: QeedLevelOptions);
  location: string;
  namespace: string;
  db: Qeed | null;
}

export default QeedLevel;
