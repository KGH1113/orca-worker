import {
  type ApiError,
  type ApprovalResult,
  type BootState,
  CSRF_HEADER,
  DASHBOARD_API,
  type DenyResult,
} from "../../src/interfaces/dashboard/contract.ts";

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterS?: number,
  ) {
    super(`HTTP ${status}`);
  }
}

/** Typed access to the dashboard API. Knows nothing about UI state. */
export class DashboardApi {
  readonly eventsUrl = `${DASHBOARD_API}/events`;

  async session(): Promise<BootState> {
    return read(await fetch(`${DASHBOARD_API}/session`));
  }

  async login(passphrase: string): Promise<BootState> {
    return read(await post("login", { passphrase }));
  }

  async logout(csrf: string): Promise<BootState> {
    return read(await post("logout", {}, csrf));
  }

  /** 404 still carries a result: the request expired or was already handled. */
  async approve(id: string, csrf: string, grant = false): Promise<ApprovalResult> {
    return read(await post("approve", grant ? { id, grant } : { id }, csrf), 404);
  }

  async deny(id: string, csrf: string): Promise<DenyResult> {
    return read(await post("deny", { id }, csrf), 404);
  }

  /** 404 means it had ended already, which is what was wanted. */
  async endGrant(label: string, csrf: string): Promise<void> {
    await read(await post("end-grant", { label }, csrf), 404);
  }
}

function post(name: string, body: object, csrf?: string): Promise<Response> {
  return fetch(`${DASHBOARD_API}/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(csrf ? { [CSRF_HEADER]: csrf } : {}) },
    body: JSON.stringify(body),
  });
}

async function read<T>(response: Response, alsoAccept?: number): Promise<T> {
  if (response.ok || response.status === alsoAccept) return (await response.json()) as T;
  const error = (await response.json().catch(() => null)) as ApiError | null;
  throw new ApiFailure(response.status, error?.retry_after);
}
