import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { bearerToken, corsHeaders, HttpError, json, readJsonBody, requireEnv } from "../_shared/http.ts";
import { parseCreateUser } from "../_shared/validation.ts";
import { isLicenseValid } from "../_shared/license.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";

// Raised by the enforce_license_seats trigger (SQLSTATE 23514, HINT seat_limit / license_missing).
function isSeatError(err: { code?: string; hint?: string | null } | null): boolean {
  return !!err && err.code === "23514" && (err.hint === "seat_limit" || err.hint === "license_missing");
}

Deno.serve(withRequestLog("edge.admin", async (req, log) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let createdUserId: string | null = null;
  let adminClient: SupabaseClient | null = null;

  try {
    const token = bearerToken(req);
    if (!token) return json({ error: "Not authenticated" }, 401);

    const supabaseUrl = requireEnv("SUPABASE_URL");
    adminClient = createClient(supabaseUrl, requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: { user: caller }, error: authError } = await adminClient.auth.getUser(token);
    if (authError || !caller) return json({ error: "Invalid session" }, 401);

    // Caller's tenant comes from the server, never from the request body.
    const { data: callerProfile, error: profileErr } = await adminClient
      .from("profiles")
      .select("company_id, status")
      .eq("user_id", caller.id)
      .maybeSingle();
    if (profileErr) throw profileErr;
    const callerCompany = callerProfile?.company_id ?? null;
    log.setScope({ company_id: callerCompany });
    if (!callerCompany || callerProfile?.status !== "approved") {
      return json({ error: "Admin access required" }, 403);
    }

    const { data: adminRole, error: roleErr } = await adminClient
      .from("user_roles")
      .select("id")
      .eq("user_id", caller.id)
      .eq("role", "admin")
      .eq("company_id", callerCompany)
      .limit(1)
      .maybeSingle();
    if (roleErr) throw roleErr;
    if (!adminRole) return json({ error: "Admin access required" }, 403);

    const parsed = parseCreateUser(await readJsonBody(req, 16 * 1024));
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const input = parsed.value;

    // Admins create users in their own company. The platform operator may also create them in
    // another company (its first administrator).
    let targetCompany: string = callerCompany;
    if (input.company_id && input.company_id !== callerCompany) {
      const { data: operator, error: opErr } = await adminClient
        .from("platform_admins").select("user_id").eq("user_id", caller.id).maybeSingle();
      if (opErr) throw opErr;
      if (!operator) return json({ error: "Cannot create users in another company" }, 403);
      const { data: company, error: coErr } = await adminClient
        .from("companies").select("id").eq("id", input.company_id).maybeSingle();
      if (coErr) throw coErr;
      if (!company) return json({ error: "Company not found" }, 404);
      targetCompany = input.company_id;
    }

    const { data: license, error: licErr } = await adminClient
      .from("licenses")
      .select("status, expires_at, trial_ends_at")
      .eq("company_id", targetCompany)
      .maybeSingle();
    if (licErr) throw licErr;
    if (!isLicenseValid(license)) {
      return json({ error: targetCompany === callerCompany ? "Your company's license is not active" : "That company's license is not active" }, 402);
    }

    if (input.department_id) {
      const { data: dept, error: deptErr } = await adminClient
        .from("departments")
        .select("id")
        .eq("id", input.department_id)
        .eq("company_id", targetCompany)
        .maybeSingle();
      if (deptErr) throw deptErr;
      if (!dept) return json({ error: "department_id not found in that company" }, 400);
    }

    const { data: created, error: createError } = await adminClient.auth.admin.createUser({
      email: input.email,
      password: input.password,
      email_confirm: true,
      user_metadata: { username: input.username },
    });
    if (createError || !created?.user) {
      return json({ error: createError?.message ?? "Failed to create user" }, 400);
    }
    createdUserId = created.user.id;

    // handle_new_user runs inside the auth insert transaction, so the profile exists;
    // upsert anyway so a missing trigger row cannot leave the user half-provisioned.
    const { error: upsertErr } = await adminClient.from("profiles").upsert(
      {
        user_id: createdUserId,
        email: input.email,
        username: input.username,
        company_id: targetCompany,
        status: "approved",
      },
      { onConflict: "user_id" },
    );
    if (isSeatError(upsertErr)) {
      // Seat check happens in the DB trigger; roll back the auth user before replying.
      const { error: rbErr } = await adminClient.auth.admin.deleteUser(createdUserId);
      if (rbErr) {
        console.error("admin-create-user rollback failed for user", createdUserId, rbErr.message);
        log.critical("Rollback of a half-created user failed: an account may exist without a profile", {
          event: "admin.rollback_failed", context: { user_id: createdUserId, reason: rbErr.message },
        });
      }
      createdUserId = null;
      return json({ error: upsertErr?.message ?? "Seat limit reached" }, 409);
    }
    if (upsertErr) throw upsertErr;

    const { error: delErr } = await adminClient.from("user_roles").delete().eq("user_id", createdUserId);
    if (delErr) throw delErr;
    const { error: insErr } = await adminClient.from("user_roles").insert({
      user_id: createdUserId,
      role: input.role,
      company_id: targetCompany,
      department_id: input.department_id,
    });
    if (insErr) throw insErr;

    const userId = createdUserId;
    createdUserId = null; // committed; no rollback
    return json({ success: true, user_id: userId, email: input.email });
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);

    console.error("admin-create-user failed:", err instanceof Error ? err.message : String(err));
    // Outcome only: no email or name of the user being created.
    log.error("Creating a user failed", { event: "admin.create_user_failed", error: err });
    // Compensate: never leave an auth user without a correct profile/role.
    if (createdUserId && adminClient) {
      const { error: rbErr } = await adminClient.auth.admin.deleteUser(createdUserId);
      if (rbErr) {
        console.error("admin-create-user rollback failed for user", createdUserId, rbErr.message);
        log.critical("Rollback of a half-created user failed: an account may exist without a profile", {
          event: "admin.rollback_failed", context: { user_id: createdUserId, reason: rbErr.message },
        });
      }
    }
    return json({ error: "Internal server error" }, 500);
  }
}, { getClient: serviceLogClient }));
