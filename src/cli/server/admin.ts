import type { ServerSettings } from "../../application/server/settings.ts";
import { loadServerConfig } from "../../infrastructure/config/server-config.ts";
import { AdminClient, AdminUnavailableError } from "../../interfaces/admin/admin-client.ts";
import { errorKind, errorMessage } from "../../shared/failure.ts";
import type { CommandInput } from "../command.ts";
import { fail, serverConfigPath } from "../io.ts";

/** Runs `task` against the server on this machine. */
export async function withAdmin(
  input: CommandInput,
  task: (admin: AdminClient) => Promise<number>,
): Promise<number> {
  let config: ServerSettings;
  try {
    config = loadServerConfig(serverConfigPath(input));
  } catch (error) {
    return fail(errorMessage(error));
  }
  try {
    return await task(new AdminClient(config.adminSocket));
  } catch (error) {
    if (error instanceof AdminUnavailableError) return fail(error.message, 3);
    return fail(`admin request failed: ${errorKind(error)}`, 1);
  }
}
