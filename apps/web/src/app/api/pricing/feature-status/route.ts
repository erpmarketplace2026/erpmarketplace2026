import { NextRequest } from "next/server";
import {
  handleGetFeatureStatus,
  handlePatchFeatureStatus,
} from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleGetFeatureStatus(req);
}

export async function PATCH(req: NextRequest) {
  return handlePatchFeatureStatus(req);
}
