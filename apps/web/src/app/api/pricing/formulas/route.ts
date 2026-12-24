import { NextRequest } from "next/server";
import {
  handleGetFormulas,
  handlePostFormulaDraft,
} from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleGetFormulas(req);
}

export async function POST(req: NextRequest) {
  return handlePostFormulaDraft(req);
}
