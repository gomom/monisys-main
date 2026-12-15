// Supabase client. The API URL comes from src/lib/apiUrl.ts ("same-origin" by default in deployments).
import { createClient } from '@supabase/supabase-js';
import type { Database } from './types';
import { API_URL, fetchWithTimeout } from '@/lib/apiUrl';
import { reportApiFailure } from '@/lib/client-log';

const SUPABASE_URL = API_URL;
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

// Import the supabase client like this:
// import { supabase } from "@/integrations/supabase/client";

export const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storage: localStorage,
    persistSession: true,
    autoRefreshToken: true,
  },
  // 5xx answers and requests with no answer are reported to System Status → Logs (src/lib/client-log.ts).
  global: { fetch: fetchWithTimeout(undefined, undefined, reportApiFailure) },
});