import { supabase } from "@/integrations/supabase/client";

export async function logAuditAction(
  action: string,
  targetType: string,
  targetId?: string,
  details?: Record<string, unknown>
) {
  try {
    await supabase.functions.invoke("audit-log", {
      body: { action, target_type: targetType, target_id: targetId, details },
    });
  } catch (e) {
    console.error("Audit log failed:", e);
  }
}
