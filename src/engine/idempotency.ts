import { createHash } from "node:crypto";

export function computeIdempotencyKey(args: {
  flowId: number;
  sourceSystemId: number;
  sourcePk: string;
  sourceVersion?: string | null;
}): string {
  const h = createHash("sha256");
  h.update(String(args.flowId));
  h.update("|");
  h.update(String(args.sourceSystemId));
  h.update("|");
  h.update(args.sourcePk);
  h.update("|");
  h.update(args.sourceVersion ?? "");
  return h.digest("hex");
}
