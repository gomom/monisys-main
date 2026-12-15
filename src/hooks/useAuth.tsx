import { createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode } from "react";
import { Session, User } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { API_URL } from "@/lib/apiUrl";
import { describeApiError } from "@/lib/authErrors";

interface AuthContextType {
  session: Session | null;
  user: User | null;
  profile: { username: string | null; email: string | null; department: string | null; company_id: string | null; status: string | null } | null;
  roles: string[];
  loading: boolean;
  /** Set when the account's profile or roles could not be loaded; the UI shows it with a retry. */
  accountError: string | null;
  reloadAccount: () => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  session: null,
  user: null,
  profile: null,
  roles: [],
  loading: true,
  accountError: null,
  reloadAccount: () => {},
  signOut: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<AuthContextType["profile"]>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [accountError, setAccountError] = useState<string | null>(null);
  // Only the latest load may write state: a slow response for an earlier session (sign-out, then a
  // different sign-in) must not overwrite the current account.
  const loadSeq = useRef(0);

  const loadAccount = useCallback(async (userId: string) => {
    const seq = ++loadSeq.current;
    setAccountError(null);
    const [p, r] = await Promise.all([
      supabase.from("profiles").select("username, email, department, company_id, status").eq("user_id", userId).maybeSingle(),
      supabase.from("user_roles").select("role").eq("user_id", userId),
    ]);
    if (seq !== loadSeq.current) return;
    const failure = p.error ?? r.error;
    const problem = failure ? describeApiError(failure, API_URL) : p.data ? null : "Your account has no profile. Ask an administrator.";
    if (problem) {
      setProfile(null);
      setRoles([]);
      setAccountError(problem);
    } else {
      setProfile(p.data);
      setRoles((r.data ?? []).map((x) => x.role));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
        setSession(session);
        setUser(session?.user ?? null);

        if (session?.user) {
          // Token refreshes don't change the account; reloading on each would flicker the roles.
          if (event === "TOKEN_REFRESHED") return;
          const userId = session.user.id;
          // Defer out of the auth callback to avoid the supabase-js auth deadlock.
          setTimeout(() => {
            loadAccount(userId).catch((e: unknown) => {
              setAccountError(describeApiError(e, API_URL));
              setLoading(false);
            });
          }, 0);
        } else {
          loadSeq.current++;
          setProfile(null);
          setRoles([]);
          setAccountError(null);
          setLoading(false);
        }
      }
    );

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) setLoading(false);
    }).catch(() => setLoading(false));

    return () => subscription.unsubscribe();
  }, [loadAccount]);

  const reloadAccount = useCallback(() => {
    if (!user) return;
    setLoading(true);
    loadAccount(user.id).catch((e: unknown) => {
      setAccountError(describeApiError(e, API_URL));
      setLoading(false);
    });
  }, [user, loadAccount]);

  const signOut = async () => {
    await supabase.auth.signOut();
  };

  return (
    <AuthContext.Provider value={{ session, user, profile, roles, loading, accountError, reloadAccount, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
