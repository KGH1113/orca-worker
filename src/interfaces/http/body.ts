import type { z } from "zod";
import { BadRequestError } from "../../domain/errors.ts";

/** Reads a body that declares its length and stays within `limit` bytes. */
async function readBody(request: Request, limit: number): Promise<Uint8Array> {
  if (request.headers.has("transfer-encoding")) {
    throw new BadRequestError("chunked bodies are not supported");
  }
  const declared = request.headers.get("content-length") ?? "";
  if (!/^\d+$/.test(declared)) throw new BadRequestError("Content-Length required");
  if (Number(declared) > limit) throw new BadRequestError("body too large");
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.length !== Number(declared)) throw new BadRequestError("truncated body");
  return body;
}

/** A JSON body checked against `schema`. Throws BadRequestError with a message safe to return. */
export async function readJson<T extends z.ZodType>(
  request: Request,
  schema: T,
  limit: number,
): Promise<z.output<T>> {
  const mediaType = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new BadRequestError("Content-Type must be application/json");
  }
  const bytes = await readBody(request, limit);
  let document: unknown;
  try {
    document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new BadRequestError("body is not valid JSON");
  }
  const result = schema.safeParse(document);
  if (!result.success) throw new BadRequestError(result.error.issues[0]?.message ?? "bad request");
  return result.data;
}
