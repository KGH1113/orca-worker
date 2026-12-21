import * as fs from "node:fs";
import * as path from "node:path";
import { ConfigError } from "../../domain/errors.ts";
import { errorKind } from "../../shared/failure.ts";

/** Reads a JSON file that holds secrets. It must be a regular file we own with mode 0600. */
export function readPrivateJson(file: string, missingHint: string): unknown {
  let info: fs.Stats;
  try {
    info = fs.statSync(file);
  } catch {
    throw new ConfigError(`config file not found: ${file} (${missingHint})`);
  }
  if (!info.isFile()) throw new ConfigError(`config path is not a regular file: ${file}`);
  if (info.uid !== process.getuid?.())
    throw new ConfigError(`config file is not owned by you: ${file}`);
  if ((info.mode & 0o077) !== 0) {
    const mode = (info.mode & 0o777).toString(8);
    throw new ConfigError(`config file permissions are too open (${mode}); run: chmod 600 ${file}`);
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    // Parser messages can quote file content, which may include tokens.
    const reason = error instanceof SyntaxError ? "invalid JSON" : errorKind(error);
    throw new ConfigError(`cannot read config file ${file}: ${reason}`);
  }
}

/** Writes JSON with mode 0600 through a rename. With `exclusive`, refuses to replace a file. */
export function writePrivateJson(
  file: string,
  document: unknown,
  { exclusive = false }: { exclusive?: boolean } = {},
): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const data = `${JSON.stringify(document, null, 2)}\n`;
  const target = exclusive ? file : `${file}.tmp-${process.pid}`;
  const fd = fs.openSync(target, exclusive ? "wx" : "w", 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (!exclusive) fs.renameSync(target, file);
}
