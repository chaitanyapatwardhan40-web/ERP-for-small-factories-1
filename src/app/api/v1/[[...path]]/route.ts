import { handleApi } from "@/modules/api/router";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ path?: string[] }> };
const go = (method: string) => async (req: Request, { params }: Params) => handleApi(req, method, (await params).path ?? []);

export const GET = go("GET");
export const POST = go("POST");
export const PATCH = go("PATCH");
export const PUT = go("PUT");
export const DELETE = go("DELETE");
