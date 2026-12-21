import type { ParseArgsOptionsConfig } from "node:util";

export interface CommandInput {
  readonly args: readonly string[];
  readonly options: Readonly<Record<string, string | boolean | (string | boolean)[] | undefined>>;
}

/** The host a command is meant to run on. */
export type Side = "server" | "agent";

export interface Command {
  readonly name: string;
  readonly side: Side;
  /** Positional arguments for the usage line, e.g. "<id>". */
  readonly args?: string;
  readonly summary: string;
  readonly options?: ParseArgsOptionsConfig;
  run(input: CommandInput): number | Promise<number>;
}

export function stringOption(input: CommandInput, name: string): string | undefined {
  const value = input.options[name];
  return typeof value === "string" ? value : undefined;
}

export function flagOption(input: CommandInput, name: string): boolean {
  return input.options[name] === true;
}
