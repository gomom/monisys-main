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
      agent_keys: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          id: string
          key_hash: string
          key_prefix: string
          last_used_at: string | null
          name: string
          revoked_at: string | null
        }
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          key_hash: string
          key_prefix: string
          last_used_at?: string | null
          name: string
          revoked_at?: string | null
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          key_hash?: string
          key_prefix?: string
          last_used_at?: string | null
          name?: string
          revoked_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_keys_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      alerts: {
        Row: {
          company_id: string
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
          company_id: string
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
          company_id?: string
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
      branding: {
        Row: {
          accent_color: string
          background_dark: string
          background_light: string
          card_dark: string
          card_light: string
          company_id: string | null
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
          company_id?: string | null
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
          company_id?: string | null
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
          is_default: boolean
          logo_url: string | null
          name: string
          timezone: string
          week_start: number
          attendance_day_start: number
        }
        Insert: {
          created_at?: string
          id?: string
          is_default?: boolean
          logo_url?: string | null
          name: string
          timezone?: string
          week_start?: number
          attendance_day_start?: number
        }
        Update: {
          created_at?: string
          id?: string
          is_default?: boolean
          logo_url?: string | null
          name?: string
          timezone?: string
          week_start?: number
          attendance_day_start?: number
        }
        Relationships: []
      }
      departments: {
        Row: {
          company_id: string
          created_at: string
          id: string
          name: string
          parent_id: string | null
        }
        Insert: {
          company_id: string
          created_at?: string
          id?: string
          name: string
          parent_id?: string | null
        }
        Update: {
          company_id?: string
          created_at?: string
          id?: string
          name?: string
          parent_id?: string | null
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
          policy_status: string | null
          policy_version: number | null
          agent_version: string | null
          company_id: string
          created_at: string
          department_id: string | null
          device_id: string
          id: string
          ip_address: string | null
          last_seen: string | null
          os: string | null
          status: string
          user_id: string | null
          username: string | null
        }
        Insert: {
          policy_status?: string | null
          policy_version?: number | null
          agent_version?: string | null
          company_id: string
          created_at?: string
          department_id?: string | null
          device_id: string
          id?: string
          ip_address?: string | null
          last_seen?: string | null
          os?: string | null
          status?: string
          user_id?: string | null
          username?: string | null
        }
        Update: {
          policy_status?: string | null
          policy_version?: number | null
          agent_version?: string | null
          company_id?: string
          created_at?: string
          department_id?: string | null
          device_id?: string
          id?: string
          ip_address?: string | null
          last_seen?: string | null
          os?: string | null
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
          company_id: string
          created_at: string
          data: Json | null
          device_id: string
          id: string
          ts: number
          type: string
          username: string | null
        }
        Insert: {
          company_id: string
          created_at?: string
          data?: Json | null
          device_id: string
          id?: string
          ts: number
          type: string
          username?: string | null
        }
        Update: {
          company_id?: string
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
      license_keys: {
        Row: {
          created_at: string
          created_by: string | null
          duration_days: number
          id: string
          key_hash: string
          key_prefix: string
          max_devices: number | null
          max_seats: number
          notes: string | null
          plan: string
          redeem_by: string | null
          redeemed_at: string | null
          redeemed_by: string | null
          redeemed_company_id: string | null
          revoked_at: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          duration_days: number
          id?: string
          key_hash: string
          key_prefix: string
          max_devices?: number | null
          max_seats: number
          notes?: string | null
          plan: string
          redeem_by?: string | null
          redeemed_at?: string | null
          redeemed_by?: string | null
          redeemed_company_id?: string | null
          revoked_at?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          duration_days?: number
          id?: string
          key_hash?: string
          key_prefix?: string
          max_devices?: number | null
          max_seats?: number
          notes?: string | null
          plan?: string
          redeem_by?: string | null
          redeemed_at?: string | null
          redeemed_by?: string | null
          redeemed_company_id?: string | null
          revoked_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "license_keys_redeemed_company_id_fkey"
            columns: ["redeemed_company_id"]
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
          max_devices: number | null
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
          max_devices?: number | null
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
          max_devices?: number | null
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
      platform_admins: {
        Row: {
          created_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          user_id?: string
        }
        Relationships: []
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
          policy_id: string | null
          redaction: string
          retention_until: string | null
          company_id: string
          created_at: string
          device_id: string
          id: string
          image_url: string
          ts: number
          username: string | null
        }
        Insert: {
          policy_id?: string | null
          redaction?: string
          retention_until?: string | null
          company_id: string
          created_at?: string
          device_id: string
          id?: string
          image_url: string
          ts: number
          username?: string | null
        }
        Update: {
          policy_id?: string | null
          redaction?: string
          retention_until?: string | null
          company_id?: string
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
          company_id: string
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
          company_id: string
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
          company_id?: string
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
          screenshot_interval: number | null
          updated_at: string
        }
        Insert: {
          alert_rules?: Json | null
          blacklisted_apps?: string[] | null
          company_id: string
          data_retention_days?: number | null
          id?: string
          screenshot_interval?: number | null
          updated_at?: string
        }
        Update: {
          alert_rules?: Json | null
          blacklisted_apps?: string[] | null
          company_id?: string
          data_retention_days?: number | null
          id?: string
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
      subscription_plans: {
        Row: {
          max_devices: number
          plan: string
          updated_at: string
        }
        Insert: {
          max_devices: number
          plan: string
          updated_at?: string
        }
        Update: {
          max_devices?: number
          plan?: string
          updated_at?: string
        }
        Relationships: []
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
          company_id: string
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
          company_id: string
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
          company_id?: string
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
      audit_events: {
        Row: {
          action: string
          actor_id: string | null
          actor_kind: string
          company_id: string | null
          details: Json
          hash: string
          id: number
          occurred_at: string
          outcome: string
          prev_hash: string | null
          purpose: string | null
          target_id: string | null
          target_type: string | null
        }
        Insert: {
          action: string
          actor_id?: string | null
          actor_kind: string
          company_id?: string | null
          details?: Json
          hash: string
          id?: number
          occurred_at?: string
          outcome: string
          prev_hash?: string | null
          purpose?: string | null
          target_id?: string | null
          target_type?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_kind?: string
          company_id?: string | null
          details?: Json
          hash?: string
          id?: number
          occurred_at?: string
          outcome?: string
          prev_hash?: string | null
          purpose?: string | null
          target_id?: string | null
          target_type?: string | null
        }
        Relationships: []
      }
      classification_rules: {
        Row: {
          category: string
          company_id: string
          created_at: string
          created_by: string | null
          enabled: boolean
          id: string
          kind: string
          match_type: string
          pattern: string
          priority: number
          updated_at: string
        }
        Insert: {
          category: string
          company_id: string
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          kind: string
          match_type: string
          pattern: string
          priority?: number
          updated_at?: string
        }
        Update: {
          category?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          kind?: string
          match_type?: string
          pattern?: string
          priority?: number
          updated_at?: string
        }
        Relationships: []
      }
      dlp_policies: {
        Row: {
          action: string
          approved_at: string | null
          approved_by: string | null
          company_id: string
          conditions: Json
          created_at: string
          created_by: string | null
          description: string | null
          effective_from: string | null
          effective_to: string | null
          enabled: boolean
          id: string
          name: string
          priority: number
          scope_ids: string[]
          scope_type: string
          severity: string
          status: string
          updated_at: string
          updated_by: string | null
          version: number
        }
        Insert: {
          action: string
          approved_at?: string | null
          approved_by?: string | null
          company_id: string
          conditions: Json
          created_at?: string
          created_by?: string | null
          description?: string | null
          effective_from?: string | null
          effective_to?: string | null
          enabled?: boolean
          id?: string
          name: string
          priority?: number
          scope_ids?: string[]
          scope_type?: string
          severity?: string
          status?: string
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Update: {
          action?: string
          approved_at?: string | null
          approved_by?: string | null
          company_id?: string
          conditions?: Json
          created_at?: string
          created_by?: string | null
          description?: string | null
          effective_from?: string | null
          effective_to?: string | null
          enabled?: boolean
          id?: string
          name?: string
          priority?: number
          scope_ids?: string[]
          scope_type?: string
          severity?: string
          status?: string
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Relationships: []
      }
      dlp_policy_history: {
        Row: {
          change_type: string
          changed_at: string
          changed_by: string | null
          company_id: string
          id: number
          policy_id: string
          snapshot: Json
          version: number
        }
        Insert: {
          change_type: string
          changed_at?: string
          changed_by?: string | null
          company_id: string
          id?: number
          policy_id: string
          snapshot: Json
          version: number
        }
        Update: {
          change_type?: string
          changed_at?: string
          changed_by?: string | null
          company_id?: string
          id?: number
          policy_id?: string
          snapshot?: Json
          version?: number
        }
        Relationships: []
      }
      monitoring_pauses: {
        Row: {
          company_id: string
          created_at: string
          decided_at: string | null
          decided_by: string | null
          device_id: string
          ends_at: string
          id: string
          reason: string
          requested_by: string | null
          starts_at: string
          status: string
          updated_at: string
        }
        Insert: {
          company_id: string
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          device_id: string
          ends_at: string
          id?: string
          reason: string
          requested_by?: string | null
          starts_at: string
          status?: string
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          device_id?: string
          ends_at?: string
          id?: string
          reason?: string
          requested_by?: string | null
          starts_at?: string
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      policy_bundles: {
        Row: {
          company_id: string
          content_hash: string
          expires_at: string
          id: string
          issued_at: string
          key_id: string
          payload: string
          signature: string
          version: number
        }
        Insert: {
          company_id: string
          content_hash: string
          expires_at: string
          id?: string
          issued_at?: string
          key_id: string
          payload: string
          signature: string
          version: number
        }
        Update: {
          company_id?: string
          content_hash?: string
          expires_at?: string
          id?: string
          issued_at?: string
          key_id?: string
          payload?: string
          signature?: string
          version?: number
        }
        Relationships: []
      }
      privacy_rules: {
        Row: {
          action: string
          company_id: string
          created_at: string
          created_by: string | null
          description: string | null
          enabled: boolean
          field: string
          id: string
          match_type: string
          pattern: string
          updated_at: string
        }
        Insert: {
          action: string
          company_id: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          enabled?: boolean
          field: string
          id?: string
          match_type: string
          pattern: string
          updated_at?: string
        }
        Update: {
          action?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          enabled?: boolean
          field?: string
          id?: string
          match_type?: string
          pattern?: string
          updated_at?: string
        }
        Relationships: []
      }
      retention_policies: {
        Row: {
          company_id: string
          data_type: string
          retention_days: number
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          company_id: string
          data_type: string
          retention_days: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          company_id?: string
          data_type?: string
          retention_days?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      retention_runs: {
        Row: {
          counts: Json
          errors: string[]
          finished_at: string | null
          id: number
          started_at: string
          status: string
        }
        Insert: {
          counts?: Json
          errors?: string[]
          finished_at?: string | null
          id?: number
          started_at?: string
          status?: string
        }
        Update: {
          counts?: Json
          errors?: string[]
          finished_at?: string | null
          id?: number
          started_at?: string
          status?: string
        }
        Relationships: []
      }
      employees: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          department_id: string | null
          email: string | null
          full_name: string
          id: string
          status: "active" | "archived"
          timezone: string | null
          title: string | null
          updated_at: string
          user_id: string | null
        }
        Insert: {
          company_id: string
          department_id?: string | null
          email?: string | null
          full_name: string
          id?: string
          status?: "active" | "archived"
          timezone?: string | null
          title?: string | null
          user_id?: string | null
        }
        Update: {
          department_id?: string | null
          email?: string | null
          full_name?: string
          status?: "active" | "archived"
          timezone?: string | null
          title?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      employee_identities: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          employee_id: string
          id: string
          kind: "username" | "device"
          value: string
        }
        Insert: {
          company_id: string
          employee_id: string
          id?: string
          kind: "username" | "device"
          value: string
        }
        Update: {
          employee_id?: string
        }
        Relationships: []
      }
      activity_categories: {
        Row: {
          builtin: boolean
          company_id: string
          id: string
          key: string
          label: string
          rating: "productive" | "neutral" | "unproductive" | null
          sort_order: number
          updated_at: string
        }
        Insert: {
          company_id: string
          key: string
          label: string
          rating?: "productive" | "neutral" | "unproductive" | null
          sort_order?: number
        }
        Update: {
          label?: string
          rating?: "productive" | "neutral" | "unproductive" | null
          sort_order?: number
        }
        Relationships: []
      }
      department_category_ratings: {
        Row: {
          category_key: string
          company_id: string
          department_id: string
          id: string
          rating: "productive" | "neutral" | "unproductive"
          updated_at: string
        }
        Insert: {
          category_key: string
          company_id: string
          department_id: string
          id?: string
          rating: "productive" | "neutral" | "unproductive"
        }
        Update: {
          rating?: "productive" | "neutral" | "unproductive"
        }
        Relationships: []
      }
      activity_items: {
        Row: {
          app: string
          category: string
          company_id: string
          domain: string
          first_seen: string
          id: number
        }
        Insert: Record<string, never>
        Update: Record<string, never>
        Relationships: []
      }
      work_schedules: {
        Row: {
          breaks: Json
          company_id: string
          created_at: string
          created_by: string | null
          early_tolerance_min: number
          end_time: string
          id: string
          is_default: boolean
          late_tolerance_min: number
          name: string
          source_shift_id: string | null
          start_time: string
          updated_at: string
          workdays: number[]
        }
        Insert: {
          breaks?: Json
          company_id: string
          early_tolerance_min?: number
          end_time: string
          id?: string
          is_default?: boolean
          late_tolerance_min?: number
          name: string
          start_time: string
          workdays?: number[]
        }
        Update: {
          breaks?: Json
          early_tolerance_min?: number
          end_time?: string
          is_default?: boolean
          late_tolerance_min?: number
          name?: string
          start_time?: string
          workdays?: number[]
        }
        Relationships: []
      }
      work_schedule_assignments: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          id: string
          schedule_id: string
          target_id: string
          target_type: "employee" | "department"
          valid_from: string
          valid_to: string | null
        }
        Insert: {
          company_id: string
          id?: string
          schedule_id: string
          target_id: string
          target_type: "employee" | "department"
          valid_from?: string
          valid_to?: string | null
        }
        Update: {
          schedule_id?: string
          valid_from?: string
          valid_to?: string | null
        }
        Relationships: []
      }
      work_calendar_days: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          day: string
          end_time: string | null
          id: string
          kind: "holiday" | "workday" | "short_day"
          name: string | null
        }
        Insert: {
          company_id: string
          day: string
          end_time?: string | null
          id?: string
          kind: "holiday" | "workday" | "short_day"
          name?: string | null
        }
        Update: {
          end_time?: string | null
          kind?: "holiday" | "workday" | "short_day"
          name?: string | null
        }
        Relationships: []
      }
      employee_time_off: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          employee_id: string
          end_date: string
          id: string
          kind: "vacation" | "sick" | "business_trip" | "other"
          note: string | null
          start_date: string
        }
        Insert: {
          company_id: string
          employee_id: string
          end_date: string
          id?: string
          kind: "vacation" | "sick" | "business_trip" | "other"
          note?: string | null
          start_date: string
        }
        Update: {
          end_date?: string
          kind?: "vacation" | "sick" | "business_trip" | "other"
          note?: string | null
          start_date?: string
        }
        Relationships: []
      }
      offline_activities: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          decided_at: string | null
          decided_by: string | null
          decision_note: string | null
          employee_id: string
          end_at: string
          id: string
          kind: "meeting" | "call" | "field_work" | "training" | "other"
          note: string
          start_at: string
          status: "pending" | "approved" | "rejected"
        }
        Insert: {
          company_id: string
          employee_id: string
          end_at: string
          id?: string
          kind: "meeting" | "call" | "field_work" | "training" | "other"
          note: string
          start_at: string
        }
        Update: Record<string, never>
        Relationships: []
      }
      notification_channels: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          email_recipients: string[]
          enabled: boolean
          id: string
          kind: "email" | "webhook"
          name: string
          notify_managers: boolean
          updated_at: string
          webhook_url: string | null
        }
        Insert: {
          company_id: string
          email_recipients?: string[]
          enabled?: boolean
          kind: "email" | "webhook"
          name: string
          notify_managers?: boolean
          webhook_url?: string | null
        }
        Update: {
          email_recipients?: string[]
          enabled?: boolean
          name?: string
          notify_managers?: boolean
          webhook_url?: string | null
        }
        Relationships: []
      }
      event_rules: {
        Row: {
          channel_ids: string[]
          company_id: string
          created_at: string
          created_by: string | null
          enabled: boolean
          evaluated_day: string
          evaluated_until: string
          id: string
          last_error: string | null
          last_run_at: string | null
          name: string
          params: Json
          severity: "info" | "warning" | "critical"
          type: string
          updated_at: string
        }
        Insert: {
          channel_ids?: string[]
          company_id: string
          enabled?: boolean
          id?: string
          name: string
          params?: Json
          severity?: "info" | "warning" | "critical"
          type: string
        }
        Update: {
          channel_ids?: string[]
          enabled?: boolean
          name?: string
          params?: Json
          severity?: "info" | "warning" | "critical"
          type?: string
        }
        Relationships: []
      }
      event_rule_targets: {
        Row: { company_id: string; id: string; rule_id: string; target_id: string; target_type: "department" | "employee" }
        Insert: { company_id: string; id?: string; rule_id: string; target_id: string; target_type: "department" | "employee" }
        Update: Record<string, never>
        Relationships: []
      }
      activity_events: {
        Row: {
          company_id: string
          created_at: string
          details: Json
          employee_id: string
          id: string
          occurred_at: string
          period_key: string
          rule_id: string
        }
        Insert: Record<string, never>
        Update: Record<string, never>
        Relationships: []
      }
      notification_deliveries: {
        Row: {
          attempts: number
          channel_id: string
          claimed_at: string | null
          company_id: string
          created_at: string
          event_id: string | null
          id: number
          kind: "event" | "test"
          last_error: string | null
          next_attempt_at: string
          sent_at: string | null
          status: "pending" | "sending" | "sent" | "failed"
        }
        Insert: Record<string, never>
        Update: Record<string, never>
        Relationships: []
      }
      report_schedules: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          department_id: string | null
          enabled: boolean
          frequency: "daily" | "weekly" | "monthly"
          id: string
          name: string
          recipients: string[]
          report_type: "workforce" | "attendance" | "events"
          send_hour: number
          updated_at: string
        }
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          department_id?: string | null
          enabled?: boolean
          frequency: "daily" | "weekly" | "monthly"
          id?: string
          name: string
          recipients: string[]
          report_type: "workforce" | "attendance" | "events"
          send_hour?: number
          updated_at?: string
        }
        Update: {
          department_id?: string | null
          enabled?: boolean
          frequency?: "daily" | "weekly" | "monthly"
          name?: string
          recipients?: string[]
          report_type?: "workforce" | "attendance" | "events"
          send_hour?: number
        }
        Relationships: []
      }
      report_runs: {
        Row: {
          attempts: number
          claimed_at: string | null
          company_id: string
          created_at: string
          created_by: string | null
          id: number
          last_error: string | null
          manual: boolean
          next_attempt_at: string
          period_from: string
          period_key: string
          period_to: string
          row_count: number | null
          schedule_id: string
          sent_at: string | null
          status: "pending" | "sending" | "sent" | "failed"
          truncated: boolean | null
        }
        Insert: Record<string, never>
        Update: Record<string, never>
        Relationships: []
      }
      screenshot_policies: {
        Row: {
          blur_mode: string
          company_id: string
          created_at: string
          created_by: string | null
          enabled: boolean
          id: string
          interval_seconds: number
          retention_days: number
          schedule_days: number[]
          schedule_end: string
          schedule_start: string
          scope_id: string | null
          scope_type: string
          timezone: string
          updated_at: string
        }
        Insert: {
          blur_mode?: string
          company_id: string
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          interval_seconds?: number
          retention_days?: number
          schedule_days?: number[]
          schedule_end?: string
          schedule_start?: string
          scope_id?: string | null
          scope_type: string
          timezone?: string
          updated_at?: string
        }
        Update: {
          blur_mode?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          interval_seconds?: number
          retention_days?: number
          schedule_days?: number[]
          schedule_end?: string
          schedule_start?: string
          scope_id?: string | null
          scope_type?: string
          timezone?: string
          updated_at?: string
        }
        Relationships: []
      }
      storage_targets: {
        Row: {
          audit_integration: string | null
          business_unit: string | null
          company_id: string
          created_at: string
          created_by: string | null
          credential_ref: string | null
          description: string | null
          enabled: boolean
          environment: string | null
          event_categories: string[]
          event_source: string
          exclude_patterns: string[]
          file_extensions: string[]
          forward_to_siem: boolean
          id: string
          include_patterns: string[]
          max_inspect_bytes: number | null
          name: string
          owner: string | null
          path: string | null
          policy_id: string | null
          reconcile_interval_minutes: number | null
          recursive: boolean
          retention_days: number | null
          sensor_device_id: string
          server: string | null
          share_or_export: string | null
          sub_path: string | null
          tags: string[]
          target_type: string
          updated_at: string
          updated_by: string | null
          version: number
        }
        Insert: {
          audit_integration?: string | null
          business_unit?: string | null
          company_id: string
          created_at?: string
          created_by?: string | null
          credential_ref?: string | null
          description?: string | null
          enabled?: boolean
          environment?: string | null
          event_categories: string[]
          event_source: string
          exclude_patterns?: string[]
          file_extensions?: string[]
          forward_to_siem?: boolean
          id?: string
          include_patterns?: string[]
          max_inspect_bytes?: number | null
          name: string
          owner?: string | null
          path?: string | null
          policy_id?: string | null
          reconcile_interval_minutes?: number | null
          recursive?: boolean
          retention_days?: number | null
          sensor_device_id: string
          server?: string | null
          share_or_export?: string | null
          sub_path?: string | null
          tags?: string[]
          target_type: string
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Update: {
          audit_integration?: string | null
          business_unit?: string | null
          company_id?: string
          created_at?: string
          created_by?: string | null
          credential_ref?: string | null
          description?: string | null
          enabled?: boolean
          environment?: string | null
          event_categories?: string[]
          event_source?: string
          exclude_patterns?: string[]
          file_extensions?: string[]
          forward_to_siem?: boolean
          id?: string
          include_patterns?: string[]
          max_inspect_bytes?: number | null
          name?: string
          owner?: string | null
          path?: string | null
          policy_id?: string | null
          reconcile_interval_minutes?: number | null
          recursive?: boolean
          retention_days?: number | null
          sensor_device_id?: string
          server?: string | null
          share_or_export?: string | null
          sub_path?: string | null
          tags?: string[]
          target_type?: string
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Relationships: []
      }
      storage_target_status: {
        Row: {
          company_id: string
          errors: Json
          health: string
          last_event_at: string | null
          last_heartbeat_at: string | null
          last_reconcile_at: string | null
          sensor_version: string | null
          target_id: string
          updated_at: string
        }
        Insert: {
          company_id: string
          errors?: Json
          health?: string
          last_event_at?: string | null
          last_heartbeat_at?: string | null
          last_reconcile_at?: string | null
          sensor_version?: string | null
          target_id: string
          updated_at?: string
        }
        Update: {
          company_id?: string
          errors?: Json
          health?: string
          last_event_at?: string | null
          last_heartbeat_at?: string | null
          last_reconcile_at?: string | null
          sensor_version?: string | null
          target_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      storage_events: {
        Row: {
          actor: string | null
          actor_kind: string
          attribution: string
          company_id: string
          correlation_id: string | null
          dest_path: string | null
          details: Json
          device_id: string | null
          event_source: string
          id: string
          object_kind: string
          object_path: string
          occurred_at: string
          operation: string
          operation_basis: string
          policy_id: string | null
          policy_match: boolean
          policy_name: string | null
          received_at: string
          result: string
          severity: string | null
          target_id: string | null
          target_name: string
          trace_id: string | null
        }
        Insert: {
          actor?: string | null
          actor_kind?: string
          attribution: string
          company_id: string
          correlation_id?: string | null
          dest_path?: string | null
          details?: Json
          device_id?: string | null
          event_source: string
          id?: string
          object_kind?: string
          object_path: string
          occurred_at: string
          operation: string
          operation_basis: string
          policy_id?: string | null
          policy_match?: boolean
          policy_name?: string | null
          received_at?: string
          result?: string
          severity?: string | null
          target_id?: string | null
          target_name: string
          trace_id?: string | null
        }
        Update: {
          actor?: string | null
          actor_kind?: string
          attribution?: string
          company_id?: string
          correlation_id?: string | null
          dest_path?: string | null
          details?: Json
          device_id?: string | null
          event_source?: string
          id?: string
          object_kind?: string
          object_path?: string
          occurred_at?: string
          operation?: string
          operation_basis?: string
          policy_id?: string | null
          policy_match?: boolean
          policy_name?: string | null
          received_at?: string
          result?: string
          severity?: string | null
          target_id?: string | null
          target_name?: string
          trace_id?: string | null
        }
        Relationships: []
      }
      storage_target_tests: {
        Row: {
          checks: Json
          company_id: string
          completed_at: string | null
          config: Json
          id: string
          requested_at: string
          requested_by: string | null
          status: string
          target_id: string | null
        }
        Insert: {
          checks?: Json
          company_id: string
          completed_at?: string | null
          config: Json
          id?: string
          requested_at?: string
          requested_by?: string | null
          status?: string
          target_id?: string | null
        }
        Update: {
          checks?: Json
          company_id?: string
          completed_at?: string | null
          config?: Json
          id?: string
          requested_at?: string
          requested_by?: string | null
          status?: string
          target_id?: string | null
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      cleanup_stale_sessions: { Args: never; Returns: number }
      request_storage_target_test: { Args: { _config: Json; _target_id?: string }; Returns: string }
      storage_monitoring_overview: { Args: { _from: string; _to: string }; Returns: Json }
      storage_target_recent_counts: { Args: never; Returns: { target_id: string; event_count: number }[] }
      activate_license: {
        Args: { _key: string }
        Returns: {
          expires_at: string
          max_seats: number
          plan: string
          status: string
        }[]
      }
      current_user_license_valid: { Args: never; Returns: boolean }
      get_my_license: {
        Args: never
        Returns: {
          expires_at: string | null
          has_license: boolean
          is_platform_admin: boolean
          is_valid: boolean
          max_devices: number | null
          max_seats: number | null
          plan: string | null
          status: string | null
          trial_ends_at: string | null
          used_devices: number
          used_seats: number
        }[]
      }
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
      is_platform_admin: { Args: never; Returns: boolean }
      approve_dlp_policy: {
        Args: { _expected_version: number; _policy_id: string }
        Returns: Database["public"]["Tables"]["dlp_policies"]["Row"]
      }
      get_activity_timeline: {
        Args: {
          _categories?: string[]
          _cursor_id?: string
          _cursor_ts?: number
          _device_ids?: string[]
          _from: string
          _limit?: number
          _search?: string
          _to: string
          _types?: string[]
          _usernames?: string[]
        }
        Returns: {
          app: string | null
          category: string
          device_id: string
          domain: string | null
          duration_seconds: number | null
          duration_source: string
          end_at: string | null
          event_ts: number
          event_type: string
          id: string
          redacted: boolean
          start_at: string
          start_ts: number
          title: string | null
          url: string | null
          username: string | null
        }[]
      }
      employee_activity_totals: {
        Args: { _from: string; _to: string }
        Returns: {
          active_seconds: number
          department_id: string | null
          device_id: string | null
          employee_id: string | null
          employee_name: string | null
          idle_seconds: number
          neutral_seconds: number
          productive_seconds: number
          undefined_seconds: number
          unproductive_seconds: number
          username: string | null
        }[]
      }
      list_unbound_identities: {
        Args: { _days?: number }
        Returns: {
          active_seconds: number
          device_ids: string[]
          kind: "username" | "device"
          last_seen: string | null
          value: string
        }[]
      }
      create_employees_from_identities: {
        Args: { _usernames: string[]; _department_id?: string | null }
        Returns: number
      }
      productivity_heatmap: {
        Args: { _from: string; _to: string; _department_id?: string | null; _employee_ids?: string[] | null }
        Returns: Json
      }
      productivity_compare: {
        Args: { _from: string; _to: string; _kind: "employee" | "department"; _ids: string[] }
        Returns: Json
      }
      apps_websites: {
        Args: { _from: string; _to: string; _department_id?: string | null; _kind?: "app" | "domain" | "all"; _category?: string | null; _rating?: string | null }
        Returns: Json
      }
      uncategorized_items: {
        Args: { _days?: number }
        Returns: { active_seconds: number; app: string; domain: string; first_seen: string; item_id: number; people: number }[]
      }
      categorize_items: { Args: { _item_ids: number[]; _category: string }; Returns: number }
      send_report_now: { Args: { _schedule_id: string }; Returns: number }
      my_profile: { Args: never; Returns: Json }
      settings_overview: { Args: never; Returns: Json }
      retention_change_preview: { Args: { _data_type: string; _days: number }; Returns: Json }
      revert_setting_change: { Args: { p_audit_id: number; p_reason: string }; Returns: Json }
      my_day: { Args: { _day: string }; Returns: Json }
      my_period: { Args: { _from: string; _to: string }; Returns: Json }
      system_status: { Args: never; Returns: Json }
      storage_estimate: { Args: never; Returns: Json }
      system_logs_query: {
        Args: { _from: string; _to: string; _severities?: number[] | null; _sources?: string[] | null; _modules?: string[] | null; _device_id?: string | null; _correlation_id?: string | null; _q?: string | null; _company_id?: string | null; _group?: boolean; _cursor?: Json | null; _since_id?: number | null; _limit?: number }
        Returns: Json
      }
      system_logs_facets: { Args: { _from: string; _to: string; _severities?: number[] | null; _sources?: string[] | null; _modules?: string[] | null; _device_id?: string | null; _correlation_id?: string | null; _q?: string | null; _company_id?: string | null }; Returns: Json }
      system_logs_export: { Args: { _from: string; _to: string; _format: string; _severities?: number[] | null; _sources?: string[] | null; _modules?: string[] | null; _device_id?: string | null; _correlation_id?: string | null; _q?: string | null; _company_id?: string | null; _cursor?: Json | null }; Returns: Json }
      system_logs_delete: { Args: { _before: string; _max_severity: number; _reason: string; _company_id?: string | null }; Returns: Json }
      system_logs_summary: { Args: { _company_id?: string | null }; Returns: Json }
      agent_health: { Args: { _sort?: string; _limit?: number; _company_id?: string | null }; Returns: Json }
      log_client_event: {
        Args: { _severity: number; _module: string; _message: string; _event?: string | null; _stack?: string | null; _correlation_id?: string | null; _context?: Json | null }
        Returns: Json
      }
      set_device_log_level: { Args: { _device_id: string; _level: string | null; _minutes?: number }; Returns: Json }
      activity_lanes: {
        Args: { _day: string; _department_id?: string | null; _employee_ids?: string[] | null; _app?: string | null; _offset?: number; _limit?: number }
        Returns: Json
      }
      events_report: {
        Args: { _from: string; _to: string; _department_id?: string | null; _rule_ids?: string[] | null }
        Returns: Json
      }
      rotate_webhook_secret: { Args: { _channel_id: string }; Returns: string }
      send_test_notification: { Args: { _channel_id: string }; Returns: number }
      attendance_days: {
        Args: { _from: string; _to: string; _department_id?: string | null; _employee_ids?: string[] | null; _with_totals?: boolean }
        Returns: {
          absent: boolean
          active_seconds: number
          at_work_seconds: number | null
          calendar_name: string | null
          day: string
          day_type: "workday" | "weekend" | "holiday" | "time_off" | "no_schedule"
          department_id: string | null
          early_seconds: number | null
          employee_id: string
          employee_name: string
          first_activity: string | null
          idle_seconds: number
          last_activity: string | null
          late_seconds: number | null
          neutral_seconds: number
          offline_seconds: number
          productive_seconds: number
          schedule_id: string | null
          schedule_name: string | null
          scheduled_end: string | null
          scheduled_seconds: number | null
          scheduled_start: string | null
          time_off_kind: string | null
          timezone: string
          unproductive_seconds: number
        }[]
      }
      attendance_counts: {
        Args: { _from: string; _to: string; _department_id?: string | null; _employee_ids?: string[] | null }
        Returns: Json
      }
      decide_offline_activity: {
        Args: { _id: string; _approve: boolean; _note?: string | null }
        Returns: string
      }
      can_manage_employee: { Args: { _employee_id: string }; Returns: boolean }
      dashboard_summary: {
        Args: { _from: string; _to: string; _department_id?: string | null; _employee_ids?: string[] | null }
        Returns: Json
      }
      live_status: {
        Args: { _department_id?: string | null }
        Returns: {
          active_today: number
          current_app: string | null
          current_domain: string | null
          department_id: string | null
          device_id: string
          employee_id: string | null
          employee_name: string | null
          last_seen: string | null
          since: string | null
          state: "active" | "idle" | "away" | "off" | null
          status: "online" | "offline"
          username: string | null
          work_related_today: number
        }[]
      }
      activity_rollup_status: {
        Args: never
        Returns: { last_run_at: string | null; watermark: string }[]
      }
      has_any_role: { Args: { _roles: Database["public"]["Enums"]["app_role"][] }; Returns: boolean }
      list_activity_categories: { Args: never; Returns: { category: string }[] }
      log_audit_event: {
        Args: {
          _action: string
          _details?: Json
          _outcome?: string
          _purpose?: string
          _target_id?: string
          _target_type?: string
        }
        Returns: number
      }
      retention_days_for: { Args: { _company: string; _data_type: string }; Returns: number }
      verify_audit_chain: {
        Args: { _from_id?: number; _max_rows?: number }
        Returns: { broken_id: number; reason: string }[]
      }
      platform_create_company: { Args: { _name: string }; Returns: string }
      platform_license_overview: {
        Args: never
        Returns: {
          company_id: string
          company_name: string
          device_limit_override: number | null
          expires_at: string | null
          is_default: boolean
          is_valid: boolean
          license_id: string | null
          max_devices: number | null
          max_seats: number | null
          notes: string | null
          plan: string | null
          status: string | null
          trial_ends_at: string | null
          updated_at: string | null
          used_devices: number
          used_seats: number
        }[]
      }
      screenshot_object_in_user_company: {
        Args: { _name: string; _user_id: string }
        Returns: boolean
      }
      setup_company: {
        Args: { _company_name: string; _user_id: string }
        Returns: string
      }
      touch_agent_session: {
        Args: {
          _idle_seconds: number
          _ip_address: string
          _session_id: string
          _status: string
        }
        Returns: undefined
      }
    }
    Enums: {
      app_role: "admin" | "manager" | "viewer" | "analyst" | "auditor" | "employee"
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
      app_role: ["admin", "manager", "viewer", "analyst", "auditor", "employee"],
    },
  },
} as const
