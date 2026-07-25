export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.4"
  }
  public: {
    Tables: {
      alerts: {
        Row: {
          company_id: string | null
          created_at: string
          device_id: string
          id: string
          message: string
          resolved: boolean
          severity: string
          ts: number
          type: string
          username: string | null
        }
        Insert: {
          company_id?: string | null
          created_at?: string
          device_id: string
          id?: string
          message: string
          resolved?: boolean
          severity?: string
          ts: number
          type: string
          username?: string | null
        }
        Update: {
          company_id?: string | null
          created_at?: string
          device_id?: string
          id?: string
          message?: string
          resolved?: boolean
          severity?: string
          ts?: number
          type?: string
          username?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "alerts_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      app_rules: {
        Row: {
          app_name: string
          category: string
          company_id: string
          created_at: string
          id: string
        }
        Insert: {
          app_name: string
          category?: string
          company_id: string
          created_at?: string
          id?: string
        }
        Update: {
          app_name?: string
          category?: string
          company_id?: string
          created_at?: string
          id?: string
        }
        Relationships: [
          {
            foreignKeyName: "app_rules_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_logs: {
        Row: {
          action: string
          company_id: string | null
          created_at: string
          details: Json | null
          id: string
          target_id: string | null
          target_type: string
          user_email: string | null
          user_id: string
        }
        Insert: {
          action: string
          company_id?: string | null
          created_at?: string
          details?: Json | null
          id?: string
          target_id?: string | null
          target_type: string
          user_email?: string | null
          user_id: string
        }
        Update: {
          action?: string
          company_id?: string | null
          created_at?: string
          details?: Json | null
          id?: string
          target_id?: string | null
          target_type?: string
          user_email?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      branding: {
        Row: {
          accent_color: string
          background_dark: string
          background_light: string
          card_dark: string
          card_light: string
          company_name: string
          created_at: string
          destructive_color: string
          foreground_dark: string
          foreground_light: string
          id: string
          logo_url: string | null
          primary_color: string
          secondary_color: string
          sidebar_background_dark: string
          sidebar_background_light: string
          success_color: string
          updated_at: string
          warning_color: string
        }
        Insert: {
          accent_color?: string
          background_dark?: string
          background_light?: string
          card_dark?: string
          card_light?: string
          company_name?: string
          created_at?: string
          destructive_color?: string
          foreground_dark?: string
          foreground_light?: string
          id?: string
          logo_url?: string | null
          primary_color?: string
          secondary_color?: string
          sidebar_background_dark?: string
          sidebar_background_light?: string
          success_color?: string
          updated_at?: string
          warning_color?: string
        }
        Update: {
          accent_color?: string
          background_dark?: string
          background_light?: string
          card_dark?: string
          card_light?: string
          company_name?: string
          created_at?: string
          destructive_color?: string
          foreground_dark?: string
          foreground_light?: string
          id?: string
          logo_url?: string | null
          primary_color?: string
          secondary_color?: string
          sidebar_background_dark?: string
          sidebar_background_light?: string
          success_color?: string
          updated_at?: string
          warning_color?: string
        }
        Relationships: []
      }
      companies: {
        Row: {
          created_at: string
          id: string
          logo_url: string | null
          name: string
        }
        Insert: {
          created_at?: string
          id?: string
          logo_url?: string | null
          name: string
        }
        Update: {
          created_at?: string
          id?: string
          logo_url?: string | null
          name?: string
        }
        Relationships: []
      }
      departments: {
        Row: {
          company_id: string
          created_at: string
          id: string
          name: string
        }
        Insert: {
          company_id: string
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          company_id?: string
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: [
          {
            foreignKeyName: "departments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      devices: {
        Row: {
          agent_version: string | null
          company_id: string | null
          created_at: string
          department_id: string | null
          device_id: string
          id: string
          ip_address: string | null
          last_seen: string | null
          os: string | null
          registered_at: string
          registered_by: string | null
          registration_source: string
          status: string
          user_id: string | null
          username: string | null
        }
        Insert: {
          agent_version?: string | null
          company_id?: string | null
          created_at?: string
          department_id?: string | null
          device_id: string
          id?: string
          ip_address?: string | null
          last_seen?: string | null
          os?: string | null
          registered_at?: string
          registered_by?: string | null
          registration_source?: string
          status?: string
          user_id?: string | null
          username?: string | null
        }
        Update: {
          agent_version?: string | null
          company_id?: string | null
          created_at?: string
          department_id?: string | null
          device_id?: string
          id?: string
          ip_address?: string | null
          last_seen?: string | null
          os?: string | null
          registered_at?: string
          registered_by?: string | null
          registration_source?: string
          status?: string
          user_id?: string | null
          username?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "devices_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "devices_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
        ]
      }
      events: {
        Row: {
          company_id: string | null
          created_at: string
          data: Json | null
          device_id: string
          id: string
          ts: number
          type: string
          username: string | null
        }
        Insert: {
          company_id?: string | null
          created_at?: string
          data?: Json | null
          device_id: string
          id?: string
          ts: number
          type: string
          username?: string | null
        }
        Update: {
          company_id?: string | null
          created_at?: string
          data?: Json | null
          device_id?: string
          id?: string
          ts?: number
          type?: string
          username?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "events_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      invitations: {
        Row: {
          accepted_at: string | null
          company_id: string
          created_at: string
          email: string
          id: string
          invited_by: string
          role: Database["public"]["Enums"]["app_role"]
          status: string
        }
        Insert: {
          accepted_at?: string | null
          company_id: string
          created_at?: string
          email: string
          id?: string
          invited_by: string
          role?: Database["public"]["Enums"]["app_role"]
          status?: string
        }
        Update: {
          accepted_at?: string | null
          company_id?: string
          created_at?: string
          email?: string
          id?: string
          invited_by?: string
          role?: Database["public"]["Enums"]["app_role"]
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "invitations_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      licenses: {
        Row: {
          company_id: string
          created_at: string
          expires_at: string | null
          id: string
          max_seats: number
          notes: string | null
          plan: string
          serial_key: string | null
          status: string
          trial_ends_at: string | null
          updated_at: string
        }
        Insert: {
          company_id: string
          created_at?: string
          expires_at?: string | null
          id?: string
          max_seats?: number
          notes?: string | null
          plan?: string
          serial_key?: string | null
          status?: string
          trial_ends_at?: string | null
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          expires_at?: string | null
          id?: string
          max_seats?: number
          notes?: string | null
          plan?: string
          serial_key?: string | null
          status?: string
          trial_ends_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "licenses_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          company_id: string | null
          created_at: string
          department: string | null
          email: string | null
          id: string
          status: string
          updated_at: string
          user_id: string
          username: string | null
        }
        Insert: {
          company_id?: string | null
          created_at?: string
          department?: string | null
          email?: string | null
          id?: string
          status?: string
          updated_at?: string
          user_id: string
          username?: string | null
        }
        Update: {
          company_id?: string | null
          created_at?: string
          department?: string | null
          email?: string | null
          id?: string
          status?: string
          updated_at?: string
          user_id?: string
          username?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      screenshots: {
        Row: {
          company_id: string | null
          created_at: string
          device_id: string
          id: string
          image_url: string
          ts: number
          username: string | null
        }
        Insert: {
          company_id?: string | null
          created_at?: string
          device_id: string
          id?: string
          image_url: string
          ts: number
          username?: string | null
        }
        Update: {
          company_id?: string | null
          created_at?: string
          device_id?: string
          id?: string
          image_url?: string
          ts?: number
          username?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "screenshots_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      sessions: {
        Row: {
          company_id: string | null
          created_at: string
          device_id: string
          device_name: string | null
          email: string | null
          id: string
          idle_time_seconds: number | null
          ip_address: string | null
          last_activity: string | null
          login_time: string
          logout_time: string | null
          status: string
          user_id: string | null
          username: string | null
        }
        Insert: {
          company_id?: string | null
          created_at?: string
          device_id: string
          device_name?: string | null
          email?: string | null
          id?: string
          idle_time_seconds?: number | null
          ip_address?: string | null
          last_activity?: string | null
          login_time?: string
          logout_time?: string | null
          status?: string
          user_id?: string | null
          username?: string | null
        }
        Update: {
          company_id?: string | null
          created_at?: string
          device_id?: string
          device_name?: string | null
          email?: string | null
          id?: string
          idle_time_seconds?: number | null
          ip_address?: string | null
          last_activity?: string | null
          login_time?: string
          logout_time?: string | null
          status?: string
          user_id?: string | null
          username?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sessions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      settings: {
        Row: {
          alert_rules: Json | null
          blacklisted_apps: string[] | null
          company_id: string
          data_retention_days: number | null
          id: string
          idle_alert_threshold_minutes: number
          screenshot_capture_enabled: boolean
          screenshot_interval: number | null
          updated_at: string
        }
        Insert: {
          alert_rules?: Json | null
          blacklisted_apps?: string[] | null
          company_id: string
          data_retention_days?: number | null
          id?: string
          idle_alert_threshold_minutes?: number
          screenshot_capture_enabled?: boolean
          screenshot_interval?: number | null
          updated_at?: string
        }
        Update: {
          alert_rules?: Json | null
          blacklisted_apps?: string[] | null
          company_id?: string
          data_retention_days?: number | null
          id?: string
          idle_alert_threshold_minutes?: number
          screenshot_capture_enabled?: boolean
          screenshot_interval?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "settings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      shifts: {
        Row: {
          company_id: string
          created_at: string
          department_id: string
          end_time: string
          id: string
          shift_name: string
          start_time: string
          updated_at: string
          working_days: string[]
        }
        Insert: {
          company_id: string
          created_at?: string
          department_id: string
          end_time: string
          id?: string
          shift_name: string
          start_time: string
          updated_at?: string
          working_days?: string[]
        }
        Update: {
          company_id?: string
          created_at?: string
          department_id?: string
          end_time?: string
          id?: string
          shift_name?: string
          start_time?: string
          updated_at?: string
          working_days?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "shifts_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shifts_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
        ]
      }
      monitored_shares: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          enabled: boolean
          id: string
          last_reported_at: string | null
          last_reported_by: string | null
          last_watch_error: string | null
          last_watch_status: string | null
          name: string
          path: string
          scan_interval_seconds: number | null
          target_device_ids: string[]
          updated_at: string
        }
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          last_reported_at?: string | null
          last_reported_by?: string | null
          last_watch_error?: string | null
          last_watch_status?: string | null
          name: string
          path: string
          scan_interval_seconds?: number | null
          target_device_ids?: string[]
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          last_reported_at?: string | null
          last_reported_by?: string | null
          last_watch_error?: string | null
          last_watch_status?: string | null
          name?: string
          path?: string
          scan_interval_seconds?: number | null
          target_device_ids?: string[]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "monitored_shares_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      usb_blocked_devices: {
        Row: {
          blocked_by: string | null
          company_id: string
          created_at: string
          id: string
          product_id: string | null
          reason: string | null
          serial_number: string | null
          status: string
          target_device_ids: string[] | null
          usb_device_name: string | null
          vendor_id: string | null
        }
        Insert: {
          blocked_by?: string | null
          company_id: string
          created_at?: string
          id?: string
          product_id?: string | null
          reason?: string | null
          serial_number?: string | null
          status?: string
          target_device_ids?: string[] | null
          usb_device_name?: string | null
          vendor_id?: string | null
        }
        Update: {
          blocked_by?: string | null
          company_id?: string
          created_at?: string
          id?: string
          product_id?: string | null
          reason?: string | null
          serial_number?: string | null
          status?: string
          target_device_ids?: string[] | null
          usb_device_name?: string | null
          vendor_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "usb_blocked_devices_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      usb_events: {
        Row: {
          action: string
          company_id: string | null
          created_at: string
          device_id: string
          duration_seconds: number | null
          id: string
          product_id: string | null
          serial_number: string | null
          status: string
          ts: number
          usb_device_name: string | null
          usb_device_type: string | null
          username: string | null
          vendor_id: string | null
        }
        Insert: {
          action?: string
          company_id?: string | null
          created_at?: string
          device_id: string
          duration_seconds?: number | null
          id?: string
          product_id?: string | null
          serial_number?: string | null
          status?: string
          ts: number
          usb_device_name?: string | null
          usb_device_type?: string | null
          username?: string | null
          vendor_id?: string | null
        }
        Update: {
          action?: string
          company_id?: string | null
          created_at?: string
          device_id?: string
          duration_seconds?: number | null
          id?: string
          product_id?: string | null
          serial_number?: string | null
          status?: string
          ts?: number
          usb_device_name?: string | null
          usb_device_type?: string | null
          username?: string | null
          vendor_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "usb_events_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          company_id: string | null
          department_id: string | null
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          company_id?: string | null
          department_id?: string | null
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          company_id?: string | null
          department_id?: string | null
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_roles_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_roles_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      cleanup_stale_sessions: { Args: never; Returns: number }
      get_user_company_id: { Args: { _user_id: string }; Returns: string }
      get_user_department_ids: { Args: { _user_id: string }; Returns: string[] }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      has_scoped_access: {
        Args: { _company_id: string; _department?: string; _user_id: string }
        Returns: boolean
      }
      setup_company: {
        Args: { _company_name: string; _user_id: string }
        Returns: string
      }
    }
    Enums: {
      app_role: "admin" | "manager" | "viewer"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "manager", "viewer"],
    },
  },
} as const
