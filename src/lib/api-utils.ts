import { NextResponse } from "next/server";
import type { z } from "zod";

/** Body size caps (characters of the raw JSON text; content-length is checked first). */
export const MAX_BODY_BYTES = 1_000_000; // 1 MB
export const MAX_IMPORT_BODY_BYTES = 5_000_000; // 5 MB

const MAX_ISSUES = 20;

export interface ValidationIssue {
  path: string;
  message: string;
}

function errorResponse(status: number, error: string, issues?: ValidationIssue[]) {
  return NextResponse.json(issues ? { error, issues } : { error }, { status });
}

function formatIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.slice(0, MAX_ISSUES).map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

/**
 * Read, size-check, JSON-parse and validate a request body.
 * Returns `[data, null]` on success or `[null, NextResponse]` (400 / 413) on failure.
 * Responses carry a generic message plus zod issue paths; no stack traces or echoed values.
 */
export async function parseJson<S extends z.ZodType>(
  req: Request,
  schema: S,
  opts: { maxBytes?: number } = {}
): Promise<[z.output<S>, null] | [null, NextResponse]> {
  const maxBytes = opts.maxBytes ?? MAX_BODY_BYTES;

  const declared = req.headers.get("content-length");
  if (declared !== null) {
    const n = Number(declared);
    if (Number.isFinite(n) && n > maxBytes) {
      return [null, errorResponse(413, "Request body too large")];
    }
  }

  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return [null, errorResponse(400, "Could not read request body")];
  }
  // Covers chunked bodies that carry no content-length header.
  if (Buffer.byteLength(raw, "utf8") > maxBytes) {
    return [null, errorResponse(413, "Request body too large")];
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return [null, errorResponse(400, "Invalid JSON")];
  }

  const result = schema.safeParse(json);
  if (!result.success) {
    return [null, errorResponse(400, "Invalid request body", formatIssues(result.error))];
  }
  return [result.data, null];
}

/**
 * Map a thrown error from Prisma to a response.
 * P2025 (record not found) -> 404, P2002 (unique constraint) -> 409, anything else -> generic 500.
 * Only the error name, code, model and target columns are logged: Prisma messages can embed row data.
 */
export function handlePrismaError(err: unknown, context: string): NextResponse {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code: unknown }).code)
      : undefined;

  if (code === "P2025") return errorResponse(404, "Not found");
  if (code === "P2002") return errorResponse(409, "Already exists");

  const name = err instanceof Error ? err.name : typeof err;
  const meta = typeof err === "object" && err !== null ? (err as { meta?: { modelName?: unknown; target?: unknown } }).meta : undefined;
  console.error(`[api] ${context} failed`, { name, code, model: meta?.modelName, target: meta?.target });
  return errorResponse(500, "Internal server error");
}
