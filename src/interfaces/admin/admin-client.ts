import { TIMEOUT_MAX_S } from "../../domain/limits.ts";
import type { AdminApi } from "./admin-api.ts";

/** The local server could not be reached through its admin socket. */
export class AdminUnavailableError extends Error {
  override name = "AdminUnavailableError";
}

/** Client for the admin socket of a server on this machine. */
export class AdminClient {
  constructor(private readonly socketPath: string) {}

  status() {
    return this.call("GET /status");
  }

  pending() {
    return this.call("GET /pending");
  }

  reload() {
    return this.call("POST /reload");
  }

  grants() {
    return this.call("GET /grants");
  }

  approve(id: string, grant = false) {
    return this.call("POST /approve", { id, grant });
  }

  deny(id: string) {
    return this.call("POST /deny", { id });
  }

  endGrant(label: string) {
    return this.call("POST /end-grant", { label });
  }

  private async call<R extends keyof AdminApi>(route: R, body?: object): Promise<AdminApi[R]> {
    const [method, path] = route.split(" ") as [string, string];
    let response: Response;
    try {
      response = await fetch(`http://admin${path}`, {
        unix: this.socketPath,
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        // Approving runs orca, which may take up to the timeout ceiling.
        signal: AbortSignal.timeout((TIMEOUT_MAX_S + 60) * 1000),
      } as RequestInit);
    } catch {
      throw new AdminUnavailableError(`no orca-worker server is listening on ${this.socketPath}`);
    }
    return (await response.json()) as AdminApi[R];
  }
}
