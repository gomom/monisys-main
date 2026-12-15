import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useEffect } from "react";

export interface BrandingSettings {
  id: string;
  company_name: string;
  logo_url: string | null;
  primary_color: string;
  secondary_color: string;
  accent_color: string;
  destructive_color: string;
  success_color: string;
  warning_color: string;
  background_light: string;
  background_dark: string;
  sidebar_background_light: string;
  sidebar_background_dark: string;
  card_light: string;
  card_dark: string;
  foreground_light: string;
  foreground_dark: string;
}

const defaults: BrandingSettings = {
  id: "",
  company_name: "Monitoring System",
  logo_url: null,
  primary_color: "217 91% 60%",
  secondary_color: "210 40% 96%",
  accent_color: "210 40% 96%",
  destructive_color: "0 84% 60%",
  success_color: "142 76% 36%",
  warning_color: "38 92% 50%",
  background_light: "220 16% 96%",
  background_dark: "224 71% 4%",
  sidebar_background_light: "222 47% 11%",
  sidebar_background_dark: "224 71% 3%",
  card_light: "0 0% 100%",
  card_dark: "222 47% 8%",
  foreground_light: "222 47% 11%",
  foreground_dark: "213 31% 91%",
};

function applyBranding(b: BrandingSettings) {
  const root = document.documentElement;

  // Shared colors (both modes)
  root.style.setProperty("--primary", b.primary_color);
  root.style.setProperty("--ring", b.primary_color);
  root.style.setProperty("--sidebar-primary", b.primary_color);
  root.style.setProperty("--sidebar-ring", b.primary_color);
  root.style.setProperty("--destructive", b.destructive_color);
  root.style.setProperty("--success", b.success_color);
  root.style.setProperty("--warning", b.warning_color);
  root.style.setProperty("--info", b.primary_color);
  root.style.setProperty("--chart-1", b.primary_color);

  // We need to set mode-specific vars via a style element
  let styleEl = document.getElementById("branding-overrides");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "branding-overrides";
    document.head.appendChild(styleEl);
  }

  styleEl.textContent = `
    :root {
      --background: ${b.background_light};
      --foreground: ${b.foreground_light};
      --card: ${b.card_light};
      --card-foreground: ${b.foreground_light};
      --popover: ${b.card_light};
      --popover-foreground: ${b.foreground_light};
      --primary: ${b.primary_color};
      --primary-foreground: 0 0% 100%;
      --secondary: ${b.secondary_color};
      --secondary-foreground: ${b.foreground_light};
      --muted: ${b.secondary_color};
      --muted-foreground: 215 16% 47%;
      --accent: ${b.accent_color};
      --accent-foreground: ${b.foreground_light};
      --destructive: ${b.destructive_color};
      --success: ${b.success_color};
      --warning: ${b.warning_color};
      --info: ${b.primary_color};
      --ring: ${b.primary_color};
      --border: 214 32% 91%;
      --input: 214 32% 91%;
      --sidebar-background: ${b.sidebar_background_light};
      --sidebar-primary: ${b.primary_color};
      --sidebar-ring: ${b.primary_color};
      --chart-1: ${b.primary_color};
      --gradient-primary: linear-gradient(135deg, hsl(${b.primary_color}), hsl(280 67% 60%));
    }
    .dark {
      --background: ${b.background_dark};
      --foreground: ${b.foreground_dark};
      --card: ${b.card_dark};
      --card-foreground: ${b.foreground_dark};
      --popover: ${b.card_dark};
      --popover-foreground: ${b.foreground_dark};
      --primary: ${b.primary_color};
      --primary-foreground: 0 0% 100%;
      --secondary: 217 33% 17%;
      --muted: 217 33% 17%;
      --muted-foreground: 215 20% 65%;
      --accent: 217 33% 17%;
      --accent-foreground: 210 40% 98%;
      --destructive: ${b.destructive_color};
      --success: ${b.success_color};
      --warning: ${b.warning_color};
      --info: ${b.primary_color};
      --ring: ${b.primary_color};
      --border: 217 33% 17%;
      --input: 217 33% 17%;
      --sidebar-background: ${b.sidebar_background_dark};
      --sidebar-primary: ${b.primary_color};
      --sidebar-ring: ${b.primary_color};
      --chart-1: ${b.primary_color};
      --gradient-primary: linear-gradient(135deg, hsl(${b.primary_color}), hsl(280 67% 60%));
    }
  `;
}

export function useBranding() {
  const { user } = useAuth();
  const query = useQuery({
    // Per signed-in user: signed out, RLS hides branding (defaults apply); after sign-in, load it.
    queryKey: ["branding", user?.id ?? null],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("branding")
        .select("*")
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as unknown as BrandingSettings | null;
    },
    staleTime: 1000 * 60 * 5,
  });

  const branding = query.data ?? defaults;

  useEffect(() => {
    if (query.data) {
      applyBranding(query.data);
    }
  }, [query.data]);

  return { branding, ...query };
}
