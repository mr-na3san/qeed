import Qeed = require('./index');

declare namespace createRoutes {
  interface Options {
    resource?: string;
    basePath?: string;
    namespace?: string;
  }

  interface Request {
    params?: Record<string, string>;
    query?: Record<string, string>;
    body?: unknown;
  }

  interface Response {
    status: number;
    body: unknown;
  }

  type Handler = (request: Request) => Response;

  interface Route {
    method: string;
    path: string;
    handler: Handler;
  }

  interface Match {
    handler: Handler;
    params: Record<string, string>;
    path: string;
  }

  interface Router {
    routes: Route[];
    basePath: string;
    match(method: string, path: string): Match | null;
  }
}

declare function createRoutes(db: Qeed, options?: createRoutes.Options): createRoutes.Router;

export { createRoutes };
