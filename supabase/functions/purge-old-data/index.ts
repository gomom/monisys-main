import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceRoleKey);

    // Authenticate the user
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    if (authError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Check if user is admin
    const { data: roleData } = await supabase
      .from("user_roles")
      .select("role, company_id")
      .eq("user_id", user.id)
      .eq("role", "admin")
      .maybeSingle();

    if (!roleData || roleData.role !== "admin" || !roleData.company_id) {
      return new Response(JSON.stringify({ error: "Admin access required" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const companyId = roleData.company_id;

    // Parse request body
    const body = await req.json();
    const retentionDays = parseInt(body.retention_days || "90", 10);
    const tables = body.tables || ["events", "alerts", "screenshots", "sessions", "usb_events"];

    if (retentionDays < 1) {
      return new Response(JSON.stringify({ error: "Retention days must be at least 1" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const cutoffTs = Math.floor(Date.now() / 1000) - retentionDays * 86400;
    const cutoffDate = new Date(Date.now() - retentionDays * 86400 * 1000).toISOString();
    const results: Record<string, number> = {};

    // Purge events (uses ts column - unix timestamp)
    if (tables.includes("events")) {
      const { count, error } = await supabase
        .from("events")
        .delete({ count: "exact" })
        .eq("company_id", companyId)
        .lt("ts", cutoffTs);
      results.events = error ? -1 : (count || 0);
    }

    // Purge alerts (uses ts column - unix timestamp)
    if (tables.includes("alerts")) {
      const { count, error } = await supabase
        .from("alerts")
        .delete({ count: "exact" })
        .eq("company_id", companyId)
        .lt("ts", cutoffTs);
      results.alerts = error ? -1 : (count || 0);
    }

    // Purge screenshots (uses ts column - unix timestamp)
    if (tables.includes("screenshots")) {
      const { count, error } = await supabase
        .from("screenshots")
        .delete({ count: "exact" })
        .eq("company_id", companyId)
        .lt("ts", cutoffTs);
      results.screenshots = error ? -1 : (count || 0);
    }

    // Purge sessions (uses created_at column - timestamp)
    if (tables.includes("sessions")) {
      const { count, error } = await supabase
        .from("sessions")
        .delete({ count: "exact" })
        .eq("company_id", companyId)
        .lt("created_at", cutoffDate)
        .eq("status", "logged_out");
      results.sessions = error ? -1 : (count || 0);
    }

    // Purge USB events (uses ts column - unix timestamp)
    if (tables.includes("usb_events")) {
      const { count, error } = await supabase
        .from("usb_events")
        .delete({ count: "exact" })
        .eq("company_id", companyId)
        .lt("ts", cutoffTs);
      results.usb_events = error ? -1 : (count || 0);
    }

    // Update data_retention_days in settings
    await supabase
      .from("settings")
      .upsert({
        company_id: companyId,
        data_retention_days: retentionDays,
      }, { onConflict: "company_id" });

    const totalDeleted = Object.values(results).reduce((a, b) => a + Math.max(0, b), 0);

    console.log(`Purged ${totalDeleted} records for company ${companyId} (retention: ${retentionDays} days)`);

    return new Response(
      JSON.stringify({
        success: true,
        retention_days: retentionDays,
        deleted: results,
        total_deleted: totalDeleted,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    console.error("Purge error:", err);
    return new Response(
      JSON.stringify({ error: "Internal server error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
