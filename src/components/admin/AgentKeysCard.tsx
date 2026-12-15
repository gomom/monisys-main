import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Loader2, Plus, ShieldOff } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { agentKeyDisplayPrefix, generateAgentKey, sha256Hex } from "@/lib/agent-keys";
import { copyText } from "@/lib/clipboard";

interface AgentKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "—");

export function AgentKeysCard() {
  const { profile } = useAuth();
  const companyId = profile?.company_id ?? null;
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [newKey, setNewKey] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<AgentKeyRow | null>(null);

  const keys = useQuery({
    queryKey: ["agent-keys", companyId],
    enabled: !!companyId,
    queryFn: async (): Promise<AgentKeyRow[]> => {
      const { data, error } = await supabase
        .from("agent_keys")
        .select("id, name, key_prefix, created_at, last_used_at, revoked_at")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  const create = useMutation({
    mutationFn: async (keyName: string) => {
      if (!companyId) throw new Error("Your account is not linked to a company");
      const raw = generateAgentKey();
      const { error } = await supabase.from("agent_keys").insert({
        company_id: companyId,
        name: keyName,
        key_prefix: agentKeyDisplayPrefix(raw),
        key_hash: await sha256Hex(raw),
      });
      if (error) throw error;
      return raw;
    },
    onSuccess: (raw) => {
      setNewKey(raw);
      setName("");
      queryClient.invalidateQueries({ queryKey: ["agent-keys"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const revoke = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from("agent_keys")
        .update({ revoked_at: new Date().toISOString() })
        .eq("id", id)
        .is("revoked_at", null);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Key revoked. Agents using it will get 401 on their next upload.");
      queryClient.invalidateQueries({ queryKey: ["agent-keys"] });
    },
    onError: (err: Error) => toast.error(err.message),
    onSettled: () => setRevokeTarget(null),
  });

  const trimmed = name.trim();
  const nameValid = trimmed.length >= 1 && trimmed.length <= 64;

  const copyKey = async () => {
    if (!newKey) return;
    try {
      await copyText(newKey);
      toast.success("Key copied");
    } catch {
      toast.error("Clipboard unavailable — select and copy the key manually");
    }
  };

  return (
    <div className="bg-card border border-border rounded-xl p-4 shadow-card space-y-4">
      <div className="flex items-center gap-2">
        <KeyRound className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-semibold">Agent API keys</h3>
      </div>
      <p className="text-xs text-muted-foreground">
        Each key is tied to your company. Put it in the agent config as <code>api_key</code>; it is sent as the{" "}
        <code>x-api-key</code> header. Keys are shown once and stored only as a hash.
      </p>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (nameValid && !create.isPending) create.mutate(trimmed);
        }}
      >
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Key name, e.g. Office laptops"
          maxLength={64}
          className="h-9 text-sm"
        />
        <Button type="submit" size="sm" disabled={!nameValid || create.isPending || !companyId} className="gap-1.5">
          {create.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          Create
        </Button>
      </form>

      {newKey && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 space-y-2">
          <p className="text-xs font-medium">Copy this key now — it will not be shown again.</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 break-all text-xs font-mono bg-background rounded px-2 py-1.5 border border-border">
              {newKey}
            </code>
            <Button size="sm" variant="outline" onClick={copyKey} className="gap-1.5 shrink-0">
              <Copy className="h-3.5 w-3.5" /> Copy
            </Button>
          </div>
          <Button size="sm" variant="ghost" onClick={() => setNewKey(null)}>
            Done
          </Button>
        </div>
      )}

      {keys.isLoading ? (
        <div className="flex justify-center py-4">
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        </div>
      ) : keys.error ? (
        <p className="text-xs text-destructive">Failed to load keys: {(keys.error as Error).message}</p>
      ) : (keys.data ?? []).length === 0 ? (
        <p className="text-xs text-muted-foreground">No keys yet.</p>
      ) : (
        <div className="divide-y divide-border border border-border rounded-lg">
          {(keys.data ?? []).map((k) => (
            <div key={k.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium truncate">{k.name}</span>
                  {k.revoked_at ? (
                    <Badge variant="outline" className="text-[10px] text-destructive">Revoked</Badge>
                  ) : (
                    <Badge variant="outline" className="text-[10px] text-success">Active</Badge>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground font-mono">
                  {k.key_prefix}… · created {fmt(k.created_at)} · last used {fmt(k.last_used_at)}
                </p>
              </div>
              {!k.revoked_at && (
                <Button size="sm" variant="ghost" className="gap-1.5 text-destructive" onClick={() => setRevokeTarget(k)}>
                  <ShieldOff className="h-3.5 w-3.5" /> Revoke
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      <AlertDialog open={!!revokeTarget} onOpenChange={(open) => !open && setRevokeTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke “{revokeTarget?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Agents using this key stop uploading immediately. This cannot be undone; create a new key to replace it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={revoke.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (revokeTarget) revoke.mutate(revokeTarget.id);
              }}
            >
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
