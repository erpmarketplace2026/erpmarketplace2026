import { NextRequest } from "next/server";
import {
  handlePatchFormulaManage,
  handlePutFormulaDraft,
} from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function PUT(
  req: NextRequest,
  context: { params: { id: string } }
) {
  return handlePutFormulaDraft(req, context.params.id);
}

export async function PATCH(
  req: NextRequest,
  context: { params: { id: string } }
) {
  return handlePatchFormulaManage(req, context.params.id);
}
