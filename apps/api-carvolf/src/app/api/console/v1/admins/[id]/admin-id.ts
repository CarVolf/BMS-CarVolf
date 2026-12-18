import { z } from "zod";
import { ApiError } from "@bms-carvolf/core/server/api/handler";

/** The admin's id from the path; anything but a UUID is a 404. */
export async function adminIdOf(params: Promise<{ id: string }>): Promise<string> {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) throw new ApiError(404, "not_found", "This admin no longer exists.");
  return id;
}
