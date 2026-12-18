import { redirect } from "next/navigation";

/** Roles live in Settings → Roles; old links land there. */
export default function OldRolesPage() {
  redirect("/settings?tab=roles");
}
