import { ErrorCode } from "../../domain/errors.ts";
import type { RequestContext } from "./request-context.ts";
import type { Responder } from "./responder.ts";
import type { HandlerResult, Route, RouteModule } from "./route.ts";

/** Path → method → route. Unknown paths are 404, other methods on known paths 405. */
export class Router {
  private readonly table = new Map<string, Map<string, Route>>();
  private readonly guards: NonNullable<RouteModule["guard"]>[] = [];

  constructor(
    modules: readonly RouteModule[],
    private readonly responder: Responder,
  ) {
    for (const module of modules) {
      if (module.guard) this.guards.push(module.guard);
      for (const route of module.routes) {
        const methods = this.table.get(route.path) ?? new Map<string, Route>();
        this.table.set(route.path, methods.set(route.method, route));
      }
    }
  }

  /** The route name used in logs: the known path, or "(unknown)". */
  nameOf(pathname: string): string {
    const path = normalize(pathname);
    return this.table.has(path) ? path : "(unknown)";
  }

  async dispatch(context: RequestContext): Promise<HandlerResult> {
    const path = normalize(context.url.pathname);
    for (const guard of this.guards) {
      if (path !== guard.prefix && !path.startsWith(`${guard.prefix}/`)) continue;
      const refusal = guard.check(context);
      if (refusal) return refusal;
    }
    const methods = this.table.get(path);
    if (!methods) return this.responder.refuse(context, 404, ErrorCode.notFound);
    const route = methods.get(context.request.method);
    if (route) return route.handle(context);
    const response = this.responder.refuse(context, 405, ErrorCode.methodNotAllowed);
    response.headers.set("allow", [...methods.keys()].sort().join(", "));
    return response;
  }
}

function normalize(pathname: string): string {
  return pathname === "/" ? pathname : pathname.replace(/\/+$/, "");
}
