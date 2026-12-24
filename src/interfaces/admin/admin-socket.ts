/**
 * Local admin API used by `orca-worker approve|deny|pending|reload|status` on the server host.
 * HTTP over a Unix socket (0600) in a directory only we can enter (0700): unreachable from the
 * network, and it never accepts worker tokens.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type { ApprovalDesk } from "../../application/server/approval-service.ts";
import type { GrantDesk } from "../../application/server/consent.ts";
import type { ReloadResult } from "../../application/server/settings.ts";
import { PENDING_ID_PATTERN } from "../../domain/approval.ts";
import { ConfigError, ErrorCode } from "../../domain/errors.ts";
import type { AdminApi, AdminStatus } from "./admin-api.ts";

export interface AdminHost {
  readonly approvals: ApprovalDesk;
  readonly consent: GrantDesk;
  status(): AdminStatus;
  reload(): ReloadResult;
}

type Handler<R extends keyof AdminApi> = (
  request: Request,
  server: Bun.Server<undefined>,
) => AdminApi[R] | Promise<AdminApi[R]>;

const idBodySchema = z.object({
  id: z.string().regex(PENDING_ID_PATTERN),
  grant: z.boolean().optional(),
});
const labelBodySchema = z.object({ label: z.string() });

export class AdminSocket {
  private server: Bun.Server<undefined> | null = null;
  private readonly routes: { readonly [R in keyof AdminApi]: Handler<R> };

  constructor(
    host: AdminHost,
    private readonly socketPath: string,
  ) {
    this.routes = {
      "GET /status": () => host.status(),
      "GET /pending": () => host.approvals.list(),
      "GET /grants": () => host.consent.list(),
      "POST /reload": () => host.reload(),
      "POST /approve": async (request, server) => {
        const body = await read(request, idBodySchema);
        if (!body) {
          return { status: "not_executed", id: "", error: ErrorCode.pendingNotFound, kept: false };
        }
        // An approved command can take minutes.
        server.timeout(request, 0);
        return host.approvals.approve(body.id, "cli", { grant: body.grant });
      },
      "POST /deny": async (request) => {
        const body = await read(request, idBodySchema);
        return body ? host.approvals.deny(body.id, "cli") : { status: "not_found", id: "" };
      },
      "POST /end-grant": async (request) => {
        const body = await read(request, labelBodySchema);
        return { ended: body !== undefined && host.consent.end(body.label, "cli") };
      },
    };
  }

  async start(): Promise<void> {
    prepareDirectory(path.dirname(this.socketPath));
    await removeStaleSocket(this.socketPath);
    const previousUmask = process.umask(0o177);
    try {
      this.server = Bun.serve({
        unix: this.socketPath,
        development: false,
        fetch: (request, server) => this.handle(request, server),
        error: () => Response.json({ error: "internal error" }, { status: 500 }),
      });
    } finally {
      process.umask(previousUmask);
    }
    fs.chmodSync(this.socketPath, 0o600);
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await this.server.stop(true);
    this.server = null;
    fs.rmSync(this.socketPath, { force: true });
  }

  private async handle(request: Request, server: Bun.Server<undefined>): Promise<Response> {
    const route = `${request.method} ${new URL(request.url).pathname}`;
    if (!Object.hasOwn(this.routes, route)) {
      return Response.json({ error: "unknown route" }, { status: 404 });
    }
    return Response.json(await this.routes[route as keyof AdminApi](request, server));
  }
}

async function read<T extends z.ZodType>(
  request: Request,
  schema: T,
): Promise<z.output<T> | undefined> {
  try {
    const parsed = schema.safeParse(await request.json());
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The socket's directory must be ours and closed to everyone else. */
function prepareDirectory(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = fs.statSync(directory);
  if (info.uid !== process.getuid?.()) {
    throw new ConfigError(`admin socket directory is not owned by you: ${directory}`);
  }
  if ((info.mode & 0o077) !== 0) fs.chmodSync(directory, 0o700);
}

/** Removes a socket left by a crashed run; refuses when another server still answers on it. */
async function removeStaleSocket(socketPath: string): Promise<void> {
  let info: fs.Stats;
  try {
    info = fs.lstatSync(socketPath);
  } catch {
    return;
  }
  if (!info.isSocket()) throw new ConfigError(`admin socket path is not a socket: ${socketPath}`);
  const alive = await fetch("http://admin/status", {
    unix: socketPath,
    signal: AbortSignal.timeout(1000),
  } as RequestInit).then(
    () => true,
    () => false,
  );
  if (alive) throw new ConfigError(`another orca-worker is already using ${socketPath}`);
  fs.rmSync(socketPath);
}
