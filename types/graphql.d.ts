import Qeed = require('./index');

declare namespace createResolvers {
  interface Options {
    namespace?: string;
  }

  interface Context {
    namespace?: string;
  }

  interface ListItem {
    key: string;
    value: unknown;
  }

  interface Resolvers {
    Query: {
      get(parent: unknown, args: { key: string }, context?: Context, info?: unknown): unknown | null;
      list(parent: unknown, args: { prefix?: string; limit?: number }, context?: Context, info?: unknown): ListItem[];
      count(parent: unknown, args: { prefix?: string }, context?: Context, info?: unknown): number;
    };
    Mutation: {
      set(parent: unknown, args: { key: string; value: unknown }, context?: Context, info?: unknown): { key: string; value: unknown };
      delete(parent: unknown, args: { key: string }, context?: Context, info?: unknown): boolean;
    };
  }
}

declare function createResolvers(db: Qeed, options?: createResolvers.Options): createResolvers.Resolvers;

export { createResolvers };
