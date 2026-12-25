import Qeed = require('./index');

declare namespace createFlags {
  interface Definition {
    default?: boolean;
    overrides?: Record<string, boolean>;
    rollout?: number;
  }

  interface Options {
    namespace?: string;
    environment?: string;
  }

  interface Change {
    name: string;
    killed: boolean;
  }

  interface Flags {
    define(name: string, definition: Definition): Definition;
    read(name: string): Definition | null;
    forget(name: string): boolean;
    names(): string[];
    kill(name: string): true;
    restore(name: string): boolean;
    killed(name: string): boolean;
    enabled(name: string, subject?: string): boolean;
    all(subject?: string): Record<string, boolean>;
    onChange(listener: (change: Change) => void): () => void;
  }
}

declare function createFlags(db: Qeed, options?: createFlags.Options): createFlags.Flags;

export { createFlags };
