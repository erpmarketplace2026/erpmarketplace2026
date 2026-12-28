import { NextRequest } from "next/server";
import {
  handleGetFeeRules,
  handlePutFeeRule,
} from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleGetFeeRules(req);
}

export async function PUT(req: NextRequest) {
  return handlePutFeeRule(req);
}
