import { NextRequest } from "next/server";
import { handleGetSavedSimulations } from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleGetSavedSimulations(req);
}
