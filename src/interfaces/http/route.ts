import type { RequestContext } from "./request-context.ts";

/** Undefined means the request became a WebSocket. */
export type HandlerResult = Response | undefined;

export interface Route {
  readonly method: "GET" | "POST";
  readonly path: string;
  handle(context: RequestContext): HandlerResult | Promise<HandlerResult>;
}

/** A group of routes. The guard covers every path under `prefix`, including unknown ones. */
export interface RouteModule {
  readonly routes: readonly Route[];
  readonly guard?: {
    readonly prefix: string;
    /** A response refuses the request before routing. */
    check(context: RequestContext): Response | undefined;
  };
}
