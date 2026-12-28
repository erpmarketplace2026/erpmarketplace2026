import { NextRequest } from "next/server";
import {
  handlePatchProfileManage,
  handlePutProfileDraft,
} from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function PUT(
  req: NextRequest,
  context: { params: { id: string } }
) {
  return handlePutProfileDraft(req, context.params.id);
}

export async function PATCH(
  req: NextRequest,
  context: { params: { id: string } }
) {
  return handlePatchProfileManage(req, context.params.id);
}
