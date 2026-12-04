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
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      app_state: {
        Row: {
          id: number
          memberships_enabled: boolean
          pricing_version: number
          setup_complete: boolean
        }
        ComputedFields: never
        Insert: {
          id: number
          memberships_enabled?: boolean
          pricing_version?: number
          setup_complete?: boolean
        }
        Update: {
          id?: number
          memberships_enabled?: boolean
          pricing_version?: number
          setup_complete?: boolean
        }
        Relationships: []
      }
      app_users: {
        Row: {
          active: boolean
          created_at: string
          display_name: string
          email: string | null
          id: string
          is_owner: boolean
          permissions_json: Json | null
          role: string
          updated_at: string
          username: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          display_name: string
          email?: string | null
          id: string
          is_owner?: boolean
          permissions_json?: Json | null
          role: string
          updated_at?: string
          username?: string | null
        }
        Update: {
          active?: boolean
          created_at?: string
          display_name?: string
          email?: string | null
          id?: string
          is_owner?: boolean
          permissions_json?: Json | null
          role?: string
          updated_at?: string
          username?: string | null
        }
        Relationships: []
      }
      audit_log: {
        Row: {
          action: string
          actor_id: string
          after_json: Json | null
          before_json: Json | null
          created_at: string
          entity: string
          entity_id: string
          id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id: string
          after_json?: Json | null
          before_json?: Json | null
          created_at?: string
          entity: string
          entity_id: string
          id?: string
        }
        Update: {
          action?: string
          actor_id?: string
          after_json?: Json | null
          before_json?: Json | null
          created_at?: string
          entity?: string
          entity_id?: string
          id?: string
        }
        Relationships: []
      }
      cafe_order_items: {
        Row: {
          category_snapshot: string
          created_at: string
          id: string
          line_minor: number
          menu_item_id: string
          modifiers_snapshot: NonNullable<Json>
          name_snapshot: string
          notes: string | null
          order_id: string
          quantity: number
          recipe_deducted_at: string | null
          recipe_snapshot_json: Json | null
          unit_minor: number
        }
        ComputedFields: never
        Insert: {
          category_snapshot: string
          created_at?: string
          id?: string
          line_minor: number
          menu_item_id: string
          modifiers_snapshot?: NonNullable<Json>
          name_snapshot: string
          notes?: string | null
          order_id: string
          quantity: number
          recipe_deducted_at?: string | null
          recipe_snapshot_json?: Json | null
          unit_minor: number
        }
        Update: {
          category_snapshot?: string
          created_at?: string
          id?: string
          line_minor?: number
          menu_item_id?: string
          modifiers_snapshot?: NonNullable<Json>
          name_snapshot?: string
          notes?: string | null
          order_id?: string
          quantity?: number
          recipe_deducted_at?: string | null
          recipe_snapshot_json?: Json | null
          unit_minor?: number
        }
        Relationships: []
      }
      cafe_orders: {
        Row: {
          created_at: string
          created_by: string
          currency: string
          discount_minor: number
          id: string
          idempotency_key: string | null
          invoice_number: string | null
          paid_minor: number
          payment_method: string | null
          receipt_snapshot_json: Json | null
          settled_at: string | null
          shift_id: string
          station_label: string | null
          status: string
          subtotal_minor: number
          table_id: number | null
          total_minor: number
          updated_by: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by: string
          currency: string
          discount_minor?: number
          id?: string
          idempotency_key?: string | null
          invoice_number?: string | null
          paid_minor?: number
          payment_method?: string | null
          receipt_snapshot_json?: Json | null
          settled_at?: string | null
          shift_id: string
          station_label?: string | null
          status?: string
          subtotal_minor?: number
          table_id?: number | null
          total_minor?: number
          updated_by?: string | null
          version?: number
        }
        Update: {
          created_at?: string
          created_by?: string
          currency?: string
          discount_minor?: number
          id?: string
          idempotency_key?: string | null
          invoice_number?: string | null
          paid_minor?: number
          payment_method?: string | null
          receipt_snapshot_json?: Json | null
          settled_at?: string | null
          shift_id?: string
          station_label?: string | null
          status?: string
          subtotal_minor?: number
          table_id?: number | null
          total_minor?: number
          updated_by?: string | null
          version?: number
        }
        Relationships: []
      }
      cafe_tables: {
        Row: {
          active: boolean
          created_at: string
          created_by: string | null
          id: number
          label: string
          sort_order: number
          updated_at: string
          updated_by: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          id?: never
          label: string
          sort_order?: number
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Update: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          id?: never
          label?: string
          sort_order?: number
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Relationships: []
      }
      cash_movements: {
        Row: {
          amount_minor: number
          created_at: string
          created_by: string
          currency: string
          direction: string
          id: string
          idempotency_key: string | null
          reason: string
          shift_id: string
        }
        ComputedFields: never
        Insert: {
          amount_minor: number
          created_at?: string
          created_by: string
          currency: string
          direction: string
          id?: string
          idempotency_key?: string | null
          reason: string
          shift_id: string
        }
        Update: {
          amount_minor?: number
          created_at?: string
          created_by?: string
          currency?: string
          direction?: string
          id?: string
          idempotency_key?: string | null
          reason?: string
          shift_id?: string
        }
        Relationships: []
      }
      customers: {
        Row: {
          created_at: string
          created_by: string | null
          email: string | null
          id: string
          name: string
          notes: string | null
          phone: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          email?: string | null
          id?: string
          name: string
          notes?: string | null
          phone?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          email?: string | null
          id?: string
          name?: string
          notes?: string | null
          phone?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      event_log: {
        Row: {
          action: string
          actor_id: string | null
          audience_json: NonNullable<Json>
          audience_users_json: NonNullable<Json>
          created_at: string
          entity: string
          entity_id: string
          id: string
          payload_json: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          audience_json?: NonNullable<Json>
          audience_users_json?: NonNullable<Json>
          created_at?: string
          entity: string
          entity_id: string
          id?: string
          payload_json?: NonNullable<Json>
        }
        Update: {
          action?: string
          actor_id?: string | null
          audience_json?: NonNullable<Json>
          audience_users_json?: NonNullable<Json>
          created_at?: string
          entity?: string
          entity_id?: string
          id?: string
          payload_json?: NonNullable<Json>
        }
        Relationships: []
      }
      idempotency_records: {
        Row: {
          actor_id: string
          created_at: string
          idempotency_key: string
          operation: string
          response_json: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          actor_id: string
          created_at?: string
          idempotency_key: string
          operation: string
          response_json: NonNullable<Json>
        }
        Update: {
          actor_id?: string
          created_at?: string
          idempotency_key?: string
          operation?: string
          response_json?: NonNullable<Json>
        }
        Relationships: []
      }
      inventory_items: {
        Row: {
          active: boolean
          category: string | null
          cost_currency: string | null
          cost_minor: number | null
          created_at: string
          description: string | null
          id: string
          image_key: string | null
          name: string
          quantity: number
          reorder_level: number | null
          sku: string | null
          supplier: string | null
          unit: string
          updated_at: string
          updated_by: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          category?: string | null
          cost_currency?: string | null
          cost_minor?: number | null
          created_at?: string
          description?: string | null
          id?: string
          image_key?: string | null
          name: string
          quantity?: number
          reorder_level?: number | null
          sku?: string | null
          supplier?: string | null
          unit: string
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Update: {
          active?: boolean
          category?: string | null
          cost_currency?: string | null
          cost_minor?: number | null
          created_at?: string
          description?: string | null
          id?: string
          image_key?: string | null
          name?: string
          quantity?: number
          reorder_level?: number | null
          sku?: string | null
          supplier?: string | null
          unit?: string
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Relationships: []
      }
      inventory_movements: {
        Row: {
          after_milli: number
          before_milli: number
          created_at: string
          created_by: string
          delta_milli: number
          id: string
          idempotency_key: string | null
          item_id: string
          movement_type: string
          order_id: string | null
          reason: string
        }
        ComputedFields: never
        Insert: {
          after_milli: number
          before_milli: number
          created_at?: string
          created_by: string
          delta_milli: number
          id?: string
          idempotency_key?: string | null
          item_id: string
          movement_type: string
          order_id?: string | null
          reason: string
        }
        Update: {
          after_milli?: number
          before_milli?: number
          created_at?: string
          created_by?: string
          delta_milli?: number
          id?: string
          idempotency_key?: string | null
          item_id?: string
          movement_type?: string
          order_id?: string | null
          reason?: string
        }
        Relationships: []
      }
      inventory_recipe_lines: {
        Row: {
          amount: number
          id: string
          inventory_item_id: string
          recipe_id: string
          unit: string
          waste_percent: number
        }
        ComputedFields: never
        Insert: {
          amount: number
          id?: string
          inventory_item_id: string
          recipe_id: string
          unit: string
          waste_percent?: number
        }
        Update: {
          amount?: number
          id?: string
          inventory_item_id?: string
          recipe_id?: string
          unit?: string
          waste_percent?: number
        }
        Relationships: []
      }
      inventory_recipes: {
        Row: {
          active: boolean
          created_at: string
          created_by: string | null
          id: string
          menu_item_id: string
          version: number
          waste_percent: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          id?: string
          menu_item_id: string
          version: number
          waste_percent?: number
        }
        Update: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          id?: string
          menu_item_id?: string
          version?: number
          waste_percent?: number
        }
        Relationships: []
      }
      inventory_stocktake_lines: {
        Row: {
          counted_milli: number | null
          expected_milli: number
          expected_version: number
          id: string
          inventory_item_id: string
          reason: string | null
          stocktake_id: string
        }
        ComputedFields: never
        Insert: {
          counted_milli?: number | null
          expected_milli: number
          expected_version: number
          id?: string
          inventory_item_id: string
          reason?: string | null
          stocktake_id: string
        }
        Update: {
          counted_milli?: number | null
          expected_milli?: number
          expected_version?: number
          id?: string
          inventory_item_id?: string
          reason?: string | null
          stocktake_id?: string
        }
        Relationships: []
      }
      inventory_stocktakes: {
        Row: {
          created_at: string
          created_by: string
          finalized_at: string | null
          finalized_by: string | null
          id: string
          notes: string | null
          status: string
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by: string
          finalized_at?: string | null
          finalized_by?: string | null
          id?: string
          notes?: string | null
          status?: string
          version?: number
        }
        Update: {
          created_at?: string
          created_by?: string
          finalized_at?: string | null
          finalized_by?: string | null
          id?: string
          notes?: string | null
          status?: string
          version?: number
        }
        Relationships: []
      }
      kids_daily_sequences: {
        Row: {
          business_date: string
          last_number: number
        }
        ComputedFields: never
        Insert: {
          business_date: string
          last_number?: number
        }
        Update: {
          business_date?: string
          last_number?: number
        }
        Relationships: []
      }
      kids_tickets: {
        Row: {
          base_minor: number
          business_date: string | null
          checked_out_at: string | null
          child_age: number | null
          child_name: string
          code: number | null
          companion_count: number | null
          created_at: string
          created_by: string
          currency: string
          customer_id: string | null
          daily_number: number | null
          discount_minor: number
          duration_minutes: number
          expected_end_at: string
          expiration_notified_at: string | null
          id: string
          invoice_number: string | null
          membership_id: string | null
          overtime_billed_intervals: number
          paid_minor: number
          parent_name: string | null
          parent_phone: string | null
          pricing_snapshot: NonNullable<Json>
          receipt_snapshot_json: Json | null
          shift_id: string
          sibling_names_json: NonNullable<Json>
          siblings: number
          started_at: string
          status: string
          supervisors: number
          total_minor: number
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          base_minor?: number
          business_date?: string | null
          checked_out_at?: string | null
          child_age?: number | null
          child_name: string
          code?: number | null
          companion_count?: number | null
          created_at?: string
          created_by: string
          currency: string
          customer_id?: string | null
          daily_number?: number | null
          discount_minor?: number
          duration_minutes: number
          expected_end_at: string
          expiration_notified_at?: string | null
          id: string
          invoice_number?: string | null
          membership_id?: string | null
          overtime_billed_intervals?: number
          paid_minor?: number
          parent_name?: string | null
          parent_phone?: string | null
          pricing_snapshot?: NonNullable<Json>
          receipt_snapshot_json?: Json | null
          shift_id: string
          sibling_names_json?: NonNullable<Json>
          siblings?: number
          started_at: string
          status?: string
          supervisors?: number
          total_minor?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          base_minor?: number
          business_date?: string | null
          checked_out_at?: string | null
          child_age?: number | null
          child_name?: string
          code?: number | null
          companion_count?: number | null
          created_at?: string
          created_by?: string
          currency?: string
          customer_id?: string | null
          daily_number?: number | null
          discount_minor?: number
          duration_minutes?: number
          expected_end_at?: string
          expiration_notified_at?: string | null
          id?: string
          invoice_number?: string | null
          membership_id?: string | null
          overtime_billed_intervals?: number
          paid_minor?: number
          parent_name?: string | null
          parent_phone?: string | null
          pricing_snapshot?: NonNullable<Json>
          receipt_snapshot_json?: Json | null
          shift_id?: string
          sibling_names_json?: NonNullable<Json>
          siblings?: number
          started_at?: string
          status?: string
          supervisors?: number
          total_minor?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      membership_plans: {
        Row: {
          active: boolean
          covered_children: number
          created_at: string
          created_by: string | null
          currency: string
          description: string | null
          discount_percent: number
          id: string
          name: string
          price_minor: number
          usage_limit: number | null
          validity_days: number
          version: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          covered_children?: number
          created_at?: string
          created_by?: string | null
          currency: string
          description?: string | null
          discount_percent: number
          id?: string
          name: string
          price_minor: number
          usage_limit?: number | null
          validity_days: number
          version?: number
        }
        Update: {
          active?: boolean
          covered_children?: number
          created_at?: string
          created_by?: string | null
          currency?: string
          description?: string | null
          discount_percent?: number
          id?: string
          name?: string
          price_minor?: number
          usage_limit?: number | null
          validity_days?: number
          version?: number
        }
        Relationships: []
      }
      membership_versions: {
        Row: {
          membership_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          membership_id: string
          version?: number
        }
        Update: {
          membership_id?: string
          version?: number
        }
        Relationships: []
      }
      memberships: {
        Row: {
          created_at: string
          created_by: string | null
          customer_id: string
          expires_at: string
          id: string
          plan_id: string
          plan_snapshot: NonNullable<Json>
          previous_membership_id: string | null
          starts_at: string
          status: string
          uses_count: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          customer_id: string
          expires_at: string
          id?: string
          plan_id: string
          plan_snapshot?: NonNullable<Json>
          previous_membership_id?: string | null
          starts_at: string
          status?: string
          uses_count?: number
        }
        Update: {
          created_at?: string
          created_by?: string | null
          customer_id?: string
          expires_at?: string
          id?: string
          plan_id?: string
          plan_snapshot?: NonNullable<Json>
          previous_membership_id?: string | null
          starts_at?: string
          status?: string
          uses_count?: number
        }
        Relationships: []
      }
      menu_categories: {
        Row: {
          active: boolean
          created_at: string
          id: string
          name: string
          name_ar: string | null
          sort_order: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          name: string
          name_ar?: string | null
          sort_order?: number
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          name?: string
          name_ar?: string | null
          sort_order?: number
        }
        Relationships: []
      }
      menu_import_items: {
        Row: {
          action: string
          confidence: number
          created_at: string
          extracted_json: NonNullable<Json>
          id: string
          import_id: string
          match_menu_item_id: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          version: number
          warnings_json: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          action?: string
          confidence?: number
          created_at?: string
          extracted_json?: NonNullable<Json>
          id?: string
          import_id: string
          match_menu_item_id?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          version?: number
          warnings_json?: NonNullable<Json>
        }
        Update: {
          action?: string
          confidence?: number
          created_at?: string
          extracted_json?: NonNullable<Json>
          id?: string
          import_id?: string
          match_menu_item_id?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          version?: number
          warnings_json?: NonNullable<Json>
        }
        Relationships: []
      }
      menu_imports: {
        Row: {
          confirmed_at: string | null
          confirmed_by: string | null
          created_at: string
          created_by: string
          extracted_count: number
          filename: string
          id: string
          source_sha256: string
          status: string
          summary_json: NonNullable<Json>
          version: number
        }
        ComputedFields: never
        Insert: {
          confirmed_at?: string | null
          confirmed_by?: string | null
          created_at?: string
          created_by: string
          extracted_count?: number
          filename: string
          id?: string
          source_sha256: string
          status?: string
          summary_json?: NonNullable<Json>
          version?: number
        }
        Update: {
          confirmed_at?: string | null
          confirmed_by?: string | null
          created_at?: string
          created_by?: string
          extracted_count?: number
          filename?: string
          id?: string
          source_sha256?: string
          status?: string
          summary_json?: NonNullable<Json>
          version?: number
        }
        Relationships: []
      }
      menu_items: {
        Row: {
          active: boolean
          addons_json: NonNullable<Json>
          category_id: string
          created_at: string
          created_by: string | null
          currency: string
          description: string | null
          id: string
          image_key: string | null
          name: string
          name_ar: string | null
          price_minor: number
          updated_at: string
          updated_by: string | null
          variants_json: NonNullable<Json>
          version: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          addons_json?: NonNullable<Json>
          category_id: string
          created_at?: string
          created_by?: string | null
          currency: string
          description?: string | null
          id?: string
          image_key?: string | null
          name: string
          name_ar?: string | null
          price_minor: number
          updated_at?: string
          updated_by?: string | null
          variants_json?: NonNullable<Json>
          version?: number
        }
        Update: {
          active?: boolean
          addons_json?: NonNullable<Json>
          category_id?: string
          created_at?: string
          created_by?: string | null
          currency?: string
          description?: string | null
          id?: string
          image_key?: string | null
          name?: string
          name_ar?: string | null
          price_minor?: number
          updated_at?: string
          updated_by?: string | null
          variants_json?: NonNullable<Json>
          version?: number
        }
        Relationships: []
      }
      payments: {
        Row: {
          amount_minor: number
          business_id: string
          business_type: string
          created_at: string
          created_by: string
          currency: string
          id: string
          idempotency_key: string | null
          kind: string
          method: string
          shift_id: string | null
        }
        ComputedFields: never
        Insert: {
          amount_minor: number
          business_id: string
          business_type: string
          created_at?: string
          created_by: string
          currency: string
          id?: string
          idempotency_key?: string | null
          kind: string
          method: string
          shift_id?: string | null
        }
        Update: {
          amount_minor?: number
          business_id?: string
          business_type?: string
          created_at?: string
          created_by?: string
          currency?: string
          id?: string
          idempotency_key?: string | null
          kind?: string
          method?: string
          shift_id?: string | null
        }
        Relationships: []
      }
      pricing_config: {
        Row: {
          companion_fee_minor: number | null
          companion_free_count: number | null
          currency: string
          id: number
          interval_minutes: number
          interval_rates: NonNullable<Json>
          membership_discount_percent: number
          membership_enabled: boolean
          overtime_grace_minutes: number | null
          overtime_half_hour_minor: number | null
          promotions: NonNullable<Json>
          sibling_discount_percent: number | null
          timezone: string
          version: number
        }
        ComputedFields: never
        Insert: {
          companion_fee_minor?: number | null
          companion_free_count?: number | null
          currency?: string
          id: number
          interval_minutes?: number
          interval_rates?: NonNullable<Json>
          membership_discount_percent?: number
          membership_enabled?: boolean
          overtime_grace_minutes?: number | null
          overtime_half_hour_minor?: number | null
          promotions?: NonNullable<Json>
          sibling_discount_percent?: number | null
          timezone?: string
          version?: number
        }
        Update: {
          companion_fee_minor?: number | null
          companion_free_count?: number | null
          currency?: string
          id?: number
          interval_minutes?: number
          interval_rates?: NonNullable<Json>
          membership_discount_percent?: number
          membership_enabled?: boolean
          overtime_grace_minutes?: number | null
          overtime_half_hour_minor?: number | null
          promotions?: NonNullable<Json>
          sibling_discount_percent?: number | null
          timezone?: string
          version?: number
        }
        Relationships: []
      }
      shifts: {
        Row: {
          actual_instapay_minor: number | null
          actual_minor: number | null
          area: string
          closed_at: string | null
          closed_by: string | null
          currency: string
          expected_instapay_minor: number | null
          expected_minor: number
          id: string
          instapay_variance_minor: number | null
          opened_at: string
          opened_by: string
          opening_float_minor: number
          status: string
          variance_minor: number | null
        }
        ComputedFields: never
        Insert: {
          actual_instapay_minor?: number | null
          actual_minor?: number | null
          area: string
          closed_at?: string | null
          closed_by?: string | null
          currency: string
          expected_instapay_minor?: number | null
          expected_minor?: number
          id?: string
          instapay_variance_minor?: number | null
          opened_at?: string
          opened_by: string
          opening_float_minor?: number
          status?: string
          variance_minor?: number | null
        }
        Update: {
          actual_instapay_minor?: number | null
          actual_minor?: number | null
          area?: string
          closed_at?: string | null
          closed_by?: string | null
          currency?: string
          expected_instapay_minor?: number | null
          expected_minor?: number
          id?: string
          instapay_variance_minor?: number | null
          opened_at?: string
          opened_by?: string
          opening_float_minor?: number
          status?: string
          variance_minor?: number | null
        }
        Relationships: []
      }
      team_message_reads: {
        Row: {
          message_id: string
          read_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          message_id: string
          read_at?: string
          user_id: string
        }
        Update: {
          message_id?: string
          read_at?: string
          user_id?: string
        }
        Relationships: []
      }
      team_messages: {
        Row: {
          audience_json: NonNullable<Json>
          body: string
          channel: string
          conversation_key: string
          created_at: string
          id: string
          idempotency_key: string | null
          recipient_id: string | null
          sender_id: string
        }
        ComputedFields: never
        Insert: {
          audience_json?: NonNullable<Json>
          body: string
          channel: string
          conversation_key: string
          created_at?: string
          id?: string
          idempotency_key?: string | null
          recipient_id?: string | null
          sender_id: string
        }
        Update: {
          audience_json?: NonNullable<Json>
          body?: string
          channel?: string
          conversation_key?: string
          created_at?: string
          id?: string
          idempotency_key?: string | null
          recipient_id?: string | null
          sender_id?: string
        }
        Relationships: []
      }
      ticket_overtime_charges: {
        Row: {
          amount_minor: number
          created_at: string
          created_by: string
          currency: string
          grace_minutes: number
          id: string
          interval_number: number
          snapshot_json: NonNullable<Json>
          ticket_id: string
        }
        ComputedFields: never
        Insert: {
          amount_minor: number
          created_at?: string
          created_by: string
          currency: string
          grace_minutes: number
          id?: string
          interval_number: number
          snapshot_json?: NonNullable<Json>
          ticket_id: string
        }
        Update: {
          amount_minor?: number
          created_at?: string
          created_by?: string
          currency?: string
          grace_minutes?: number
          id?: string
          interval_number?: number
          snapshot_json?: NonNullable<Json>
          ticket_id?: string
        }
        Relationships: []
      }
      user_invites: {
        Row: {
          accepted_at: string | null
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string
          role: string
        }
        ComputedFields: never
        Insert: {
          accepted_at?: string | null
          created_at?: string
          email: string
          expires_at: string
          id?: string
          invited_by: string
          role: string
        }
        Update: {
          accepted_at?: string | null
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string
          role?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["pp_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["pp_role"]
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["pp_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      pp_exec_sql: { Args: { query: string }; Returns: Json }
      pp_has_any_role: { Args: { roles: string[] }; Returns: boolean }
      pp_is_active_user: { Args: Record<PropertyKey, never>; Returns: boolean }
    }
    Enums: {
      pp_role: "management" | "kids_cashier" | "cafe_cashier"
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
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
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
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
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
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
      pp_role: ["management", "kids_cashier", "cafe_cashier"],
    },
  },
} as const
