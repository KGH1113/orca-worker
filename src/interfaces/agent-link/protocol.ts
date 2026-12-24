/**
 * Server ↔ agent protocol v2: JSON text frames over one WebSocket that the agent opens.
 *
 *   agent → server   GET /agent with `Authorization: Bearer <agent token>`
 *   agent → server   hello      protocol, command-table fingerprint, clock, allowlist fingerprint
 *   server → agent   welcome
 *   server → agent   job        { id, mode: run | check, argv, timeout_s, accept_by, approval? }
 *   agent → server   started    right before orca is spawned (mode run)
 *   agent → server   result     { id, result: JobResult }
 *   agent → server   ping       server → agent pong
 *
 * Rules:
 * - The agent re-validates every argv against its own repo allowlist, resolving real paths.
 * - Gated commands run only with a human approval attached, and each approval runs once.
 * - A job is never started after `accept_by`, so a job the server gave up on (503) cannot run
 *   later: acceptWindowMs + maxClockSkewMs < ackTimeoutMs.
 * - Results that could not be delivered are re-sent after reconnecting; the server only audits
 *   them.
 */
import { z } from "zod";
import { APPROVERS, PENDING_ID_PATTERN } from "../../domain/approval.ts";
import { REJECT_CODES } from "../../domain/errors.ts";
import type { Job, JobResult, RunReport } from "../../domain/job.ts";
import { MAX_DETAIL_CHARS } from "../../domain/limits.ts";
import { argvSchema } from "../argv-schema.ts";

export const PROTOCOL_VERSION = 2;
export const AGENT_PATH = "/agent";

export const CloseCode = {
  serverShutdown: 1001,
  revoked: 4001,
  protocolMismatch: 4002,
  clockSkew: 4003,
  allowlistMismatch: 4004,
  badFrame: 4005,
  replaced: 4006,
  ackTimeout: 4008,
  silence: 4009,
} as const;

export const WS_IDLE_TIMEOUT_S = 60;
export const MAX_FRAME_BYTES = 32 * 1024 * 1024;

const jobIdSchema = z.string().regex(/^[0-9a-f]{16}$/);

const approvalSchema = z.strictObject({
  pending: z.string().regex(PENDING_ID_PATTERN),
  approver: z.enum(APPROVERS),
  created: z.number().int(),
});

const runReportSchema = z.object({
  ok: z.boolean(),
  exit: z.number().int().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  ms: z.number().int().nonnegative(),
  json_valid: z.boolean().optional(),
  truncated: z.boolean().optional(),
  error: z.string().max(64).optional(),
}) satisfies z.ZodType<RunReport>;

const detailSchema = z.string().max(MAX_DETAIL_CHARS);

const jobResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["ran", "timeout", "unavailable"]), body: runReportSchema }),
  z.object({ kind: z.literal("rejected"), code: z.enum(REJECT_CODES), detail: detailSchema }),
  z.object({ kind: z.literal("bad_request"), detail: detailSchema }),
  z.object({ kind: z.literal("checked"), place: z.string().max(200).optional() }),
  z.object({ kind: z.enum(["expired", "busy"]) }),
]) satisfies z.ZodType<JobResult>;

export const agentFrameSchema = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("hello"),
    v: z.number(),
    agent: z.string().max(32),
    build: z.string().max(64),
    clock: z.number(),
    commands_hash: z.string(),
    allowlist_hash: z
      .string()
      .regex(/^sha256:[0-9a-f]{64}$/)
      .nullable(),
    host: z.string().max(255),
    max_concurrent: z.number().int().positive(),
  }),
  z.object({ t: z.literal("started"), id: jobIdSchema }),
  z.object({ t: z.literal("result"), id: jobIdSchema, result: jobResultSchema }),
  z.object({ t: z.literal("ping") }),
]);
export type AgentFrame = z.infer<typeof agentFrameSchema>;
export type HelloFrame = Extract<AgentFrame, { t: "hello" }>;

export const serverFrameSchema = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("welcome"),
    v: z.number(),
    server: z.string(),
    build: z.string(),
    label: z.string(),
  }),
  z.object({
    t: z.literal("job"),
    id: jobIdSchema,
    mode: z.enum(["run", "check"]),
    argv: argvSchema,
    timeout_s: z.number().positive(),
    accept_by: z.number(),
    approval: approvalSchema.optional(),
  }),
  z.object({ t: z.literal("pong") }),
]);
export type ServerFrame = z.infer<typeof serverFrameSchema>;
export type JobFrame = Extract<ServerFrame, { t: "job" }>;

/** The id of a job frame that failed validation, so the agent can still answer it. */
export const jobEnvelopeSchema = z.object({ t: z.literal("job"), id: jobIdSchema });

/** Parses a text frame; anything that is not valid JSON matching the schema is null. */
export function decodeFrame<T extends z.ZodType>(schema: T, data: unknown): z.output<T> | null {
  if (typeof data !== "string") return null;
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return null;
  }
  const result = schema.safeParse(json);
  return result.success ? result.data : null;
}

export function encodeFrame(frame: AgentFrame | ServerFrame): string {
  return JSON.stringify(frame);
}

export function jobToFrame(job: Job): JobFrame {
  return {
    t: "job",
    id: job.id,
    mode: job.mode,
    argv: [...job.argv],
    timeout_s: job.timeoutS,
    accept_by: job.acceptBy,
    ...(job.approval ? { approval: job.approval } : {}),
  };
}

export function frameToJob(frame: JobFrame): Job {
  return {
    id: frame.id,
    mode: frame.mode,
    argv: frame.argv,
    timeoutS: frame.timeout_s,
    acceptBy: frame.accept_by,
    approval: frame.approval,
  };
}
