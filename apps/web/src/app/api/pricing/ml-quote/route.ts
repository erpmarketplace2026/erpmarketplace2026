import { NextRequest } from "next/server";
import { handleGetMlReadOnlyQuote } from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleGetMlReadOnlyQuote(req);
}
