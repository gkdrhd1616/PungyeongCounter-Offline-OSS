-- This Source Code Form is subject to the terms of the Mozilla Public
-- License, v. 2.0. If a copy of the MPL was not distributed with this
-- file, You can obtain one at https://mozilla.org/MPL/2.0/.

-- offline development schema. Shared SQL sources at 493fa2ff590a319975e07777b4b8fd95a1b63f24.

CREATE TYPE public.intake_source AS ENUM (
    'ORDERHUB',
    'WALK_IN',
    'PHONE',
    'REWORK'
);

CREATE TYPE public.intake_state AS ENUM (
    'DRAFT',
    'CONFIRMED',
    'CANCELLED'
);

CREATE TYPE public.integration_state AS ENUM (
    'LOCAL_ONLY',
    'MATCHED',
    'DIFF',
    'STALE',
    'ERROR'
);

CREATE TYPE public.laundry_hold_state AS ENUM (
    'NONE',
    'CUSTOMER_CONFIRMATION',
    'DAMAGE_REVIEW',
    'REWORK'
);

CREATE TYPE public.laundry_payment_state AS ENUM (
    'UNPAID',
    'PARTIAL',
    'PAID',
    'REFUNDED'
);

CREATE TYPE public.laundry_work_state AS ENUM (
    'NOT_INSPECTED',
    'READY',
    'IN_PROCESS',
    'COMPLETED'
);

CREATE TYPE public.outbound_handoff_method AS ENUM (
    'UNDECIDED',
    'STORE_PICKUP',
    'ORDERHUB_DELIVERY'
);

CREATE TYPE public.physical_custody_state AS ENUM (
    'STORE',
    'CUSTOMER',
    'ORDERHUB_DRIVER',
    'LEGACY_RELEASED_UNKNOWN'
);

CREATE TABLE public.laundry_items (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    item_seq integer NOT NULL,
    item_name text NOT NULL,
    treatment text,
    color_or_features text,
    work_state public.laundry_work_state DEFAULT 'NOT_INSPECTED'::public.laundry_work_state NOT NULL,
    hold_state public.laundry_hold_state DEFAULT 'NONE'::public.laundry_hold_state NOT NULL,
    completed_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    catalog_item_id text,
    catalog_item_name_snapshot text,
    base_price_won_snapshot integer,
    surcharge_won_snapshot integer,
    list_price_won_snapshot integer,
    discount_won_snapshot integer,
    final_price_won_snapshot integer,
    price_status_snapshot text,
    price_is_starting_snapshot boolean,
    shipped_at timestamp with time zone,
    laundry_method_id text,
    pricing_override_won_snapshot integer,
    pricing_override_source text,
    storage_location_id uuid,
    storage_revision bigint DEFAULT 0 NOT NULL,
    stored_at timestamp with time zone,
    handoff_method_override public.outbound_handoff_method,
    custody_state public.physical_custody_state DEFAULT 'STORE'::public.physical_custody_state NOT NULL,
    handed_off_at timestamp with time zone,
    handoff_revision bigint DEFAULT 0 NOT NULL,
    attribute_snapshot jsonb,
    payment_timing_snapshot text,
    CONSTRAINT laundry_items_base_price_won_snapshot_check CHECK (((base_price_won_snapshot IS NULL) OR (base_price_won_snapshot >= 0))),
    CONSTRAINT laundry_items_check CHECK (((work_state <> 'COMPLETED'::public.laundry_work_state) OR (completed_at IS NOT NULL))),
    CONSTRAINT laundry_items_discount_won_snapshot_check CHECK (((discount_won_snapshot IS NULL) OR (discount_won_snapshot >= 0))),
    CONSTRAINT laundry_items_final_price_won_snapshot_check CHECK (((final_price_won_snapshot IS NULL) OR (final_price_won_snapshot >= 0))),
    CONSTRAINT laundry_items_handoff_override_check CHECK (((handoff_method_override IS NULL) OR (handoff_method_override = ANY (ARRAY['STORE_PICKUP'::public.outbound_handoff_method, 'ORDERHUB_DELIVERY'::public.outbound_handoff_method])))),
    CONSTRAINT laundry_items_handoff_projection_check CHECK ((((custody_state = 'STORE'::public.physical_custody_state) AND (handed_off_at IS NULL) AND (shipped_at IS NULL)) OR ((custody_state <> 'STORE'::public.physical_custody_state) AND (handed_off_at IS NOT NULL) AND (NOT (shipped_at IS DISTINCT FROM handed_off_at)) AND (handoff_revision > 0) AND (storage_location_id IS NULL) AND (stored_at IS NULL)))),
    CONSTRAINT laundry_items_handoff_revision_check CHECK ((handoff_revision >= 0)),
    CONSTRAINT laundry_items_item_seq_check CHECK ((item_seq > 0)),
    CONSTRAINT laundry_items_list_price_won_snapshot_check CHECK (((list_price_won_snapshot IS NULL) OR (list_price_won_snapshot >= 0))),
    CONSTRAINT laundry_items_payment_timing_snapshot_check CHECK (((payment_timing_snapshot IS NULL) OR (payment_timing_snapshot = ANY (ARRAY['PREPAY'::text, 'POSTPAY'::text])))),
    CONSTRAINT laundry_items_pricing_override_source_check CHECK (((pricing_override_source IS NULL) OR (pricing_override_source = ANY (ARRAY['METHOD'::text, 'MANUAL'::text])))),
    CONSTRAINT laundry_items_pricing_override_won_snapshot_check CHECK (((pricing_override_won_snapshot IS NULL) OR (pricing_override_won_snapshot >= 0))),
    CONSTRAINT laundry_items_storage_initial_revision_check CHECK (((storage_revision > 0) OR ((storage_location_id IS NULL) AND (stored_at IS NULL)))),
    CONSTRAINT laundry_items_storage_operational_check CHECK (((storage_location_id IS NULL) OR ((work_state = 'COMPLETED'::public.laundry_work_state) AND (completed_at IS NOT NULL) AND (cancelled_at IS NULL) AND (shipped_at IS NULL)))),
    CONSTRAINT laundry_items_storage_presence_check CHECK ((((storage_location_id IS NULL) AND (stored_at IS NULL)) OR ((storage_location_id IS NOT NULL) AND (stored_at IS NOT NULL)))),
    CONSTRAINT laundry_items_storage_revision_check CHECK ((storage_revision >= 0)),
    CONSTRAINT laundry_items_surcharge_won_snapshot_check CHECK (((surcharge_won_snapshot IS NULL) OR (surcharge_won_snapshot >= 0)))
);

CREATE TABLE public.customers (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    orderhub_customer_id text,
    name text NOT NULL,
    phone_normalized text,
    address_snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    master_revision bigint DEFAULT 1 NOT NULL,
    CONSTRAINT customers_master_revision_check CHECK ((master_revision > 0))
);

CREATE TABLE public.laundry_intakes (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    intake_no text NOT NULL,
    source public.intake_source NOT NULL,
    source_order_id text,
    source_order_no text,
    intake_state public.intake_state DEFAULT 'DRAFT'::public.intake_state NOT NULL,
    work_state public.laundry_work_state DEFAULT 'NOT_INSPECTED'::public.laundry_work_state NOT NULL,
    hold_state public.laundry_hold_state DEFAULT 'NONE'::public.laundry_hold_state NOT NULL,
    payment_state public.laundry_payment_state DEFAULT 'UNPAID'::public.laundry_payment_state NOT NULL,
    sync_state public.integration_state DEFAULT 'LOCAL_ONLY'::public.integration_state NOT NULL,
    expected_delivery_date date,
    confirmed_at timestamp with time zone,
    completed_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    version bigint DEFAULT 1 NOT NULL,
    created_by uuid,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    price_catalog_version_id text,
    subtotal_won integer DEFAULT 0 NOT NULL,
    discount_basis_points integer DEFAULT 0 NOT NULL,
    discount_won integer DEFAULT 0 NOT NULL,
    service_fee_won integer DEFAULT 0 NOT NULL,
    total_won integer DEFAULT 0 NOT NULL,
    pricing_complete boolean DEFAULT false NOT NULL,
    pricing_has_starting_price boolean DEFAULT false NOT NULL,
    shipped_at timestamp with time zone,
    customer_name_snapshot text NOT NULL,
    customer_phone_snapshot text,
    customer_address_snapshot text,
    customer_memo_snapshot text,
    outbound_handoff_method public.outbound_handoff_method DEFAULT 'UNDECIDED'::public.outbound_handoff_method NOT NULL,
    delivery_plan_snapshot jsonb,
    CONSTRAINT laundry_intakes_check CHECK (((source <> 'ORDERHUB'::public.intake_source) OR (source_order_id IS NOT NULL))),
    CONSTRAINT laundry_intakes_check1 CHECK (((intake_state <> 'CONFIRMED'::public.intake_state) OR (confirmed_at IS NOT NULL))),
    CONSTRAINT laundry_intakes_check2 CHECK (((intake_state <> 'CANCELLED'::public.intake_state) OR (cancelled_at IS NOT NULL))),
    CONSTRAINT laundry_intakes_check3 CHECK (((work_state <> 'COMPLETED'::public.laundry_work_state) OR (completed_at IS NOT NULL))),
    CONSTRAINT laundry_intakes_discount_basis_points_check CHECK ((discount_basis_points BETWEEN 0 AND 10000)),
    CONSTRAINT laundry_intakes_discount_won_check CHECK ((discount_won >= 0)),
    CONSTRAINT laundry_intakes_service_fee_won_check CHECK ((service_fee_won >= 0)),
    CONSTRAINT laundry_intakes_subtotal_won_check CHECK ((subtotal_won >= 0)),
    CONSTRAINT laundry_intakes_total_won_check CHECK ((total_won >= 0)),
    CONSTRAINT laundry_intakes_version_check CHECK ((version > 0))
);

CREATE TABLE public.native_item_options (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    kind text NOT NULL,
    name text NOT NULL,
    normalized_name text NOT NULL,
    color_hex text,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    revision integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_item_options_check CHECK (((kind = 'COLOR'::text) OR (color_hex IS NULL))),
    CONSTRAINT native_item_options_color_hex_check CHECK ((color_hex ~ '^#[0-9A-F]{6}$'::text)),
    CONSTRAINT native_item_options_created_at_check CHECK (isfinite(created_at)),
    CONSTRAINT native_item_options_kind_check CHECK ((kind = ANY (ARRAY['COLOR'::text, 'PATTERN'::text, 'BRAND'::text, 'CONDITION'::text]))),
    CONSTRAINT native_item_options_name_check CHECK ((length(btrim(name)) BETWEEN 1 AND 80)),
    CONSTRAINT native_item_options_normalized_name_check CHECK ((length(btrim(normalized_name)) >= 1)),
    CONSTRAINT native_item_options_revision_check CHECK ((revision >= 0)),
    CONSTRAINT native_item_options_sort_order_check CHECK ((sort_order BETWEEN 0 AND 1000000)),
    CONSTRAINT native_item_options_updated_at_check CHECK (isfinite(updated_at))
);

CREATE TABLE public.native_item_process_lines (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    item_id uuid NOT NULL,
    line_seq integer NOT NULL,
    role text NOT NULL,
    client_line_id uuid,
    label text NOT NULL,
    catalog_item_id text,
    catalog_item_name text,
    catalog_version_id text,
    catalog_revision bigint,
    laundry_method_id text,
    laundry_method_name text,
    method_revision bigint,
    method_pricing_mode text,
    manual_price_won integer,
    base_price_won integer,
    surcharge_won integer,
    list_price_won integer,
    discount_basis_points integer NOT NULL,
    discount_won integer,
    final_price_won integer,
    price_status text,
    is_starting_price boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    source_kind text DEFAULT 'NATIVE_PROCESS'::text NOT NULL,
    original_item_snapshot jsonb,
    addition_id uuid,
    payment_timing_snapshot text,
    CONSTRAINT native_item_process_lines_base_price_won_check CHECK ((base_price_won >= 0)),
    CONSTRAINT native_item_process_lines_catalog_revision_check CHECK ((catalog_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_item_process_lines_check CHECK ((((role = 'BASE'::text) AND (line_seq = 1) AND (client_line_id IS NULL)) OR ((role = 'ADDITIONAL'::text) AND (line_seq > 1) AND (client_line_id IS NOT NULL)))),
    CONSTRAINT native_item_process_lines_check1 CHECK (((role = 'BASE'::text) OR (catalog_item_id IS NOT NULL) OR (laundry_method_id IS NOT NULL))),
    CONSTRAINT native_item_process_lines_check5 CHECK (((method_pricing_mode IS DISTINCT FROM 'REPLACE'::text) OR (discount_basis_points = 0))),
    CONSTRAINT native_item_process_lines_check6 CHECK (((manual_price_won IS NULL) OR (NOT (list_price_won IS DISTINCT FROM manual_price_won)))),
    CONSTRAINT native_item_process_lines_created_at_check CHECK (isfinite(created_at)),
    CONSTRAINT native_item_process_lines_discount_basis_points_check CHECK ((discount_basis_points BETWEEN 0 AND 10000)),
    CONSTRAINT native_item_process_lines_discount_won_check CHECK ((discount_won >= 0)),
    CONSTRAINT native_item_process_lines_final_price_won_check CHECK ((final_price_won >= 0)),
    CONSTRAINT native_item_process_lines_label_check CHECK (((label = btrim(label)) AND (length(label) BETWEEN 1 AND 200))),
    CONSTRAINT native_item_process_lines_line_seq_check CHECK ((line_seq BETWEEN 1 AND 11)),
    CONSTRAINT native_item_process_lines_list_price_won_check CHECK ((list_price_won >= 0)),
    CONSTRAINT native_item_process_lines_manual_price_won_check CHECK ((manual_price_won BETWEEN 0 AND 10000000)),
    CONSTRAINT native_item_process_lines_method_pricing_mode_check CHECK ((method_pricing_mode = ANY (ARRAY['BASE'::text, 'REPLACE'::text]))),
    CONSTRAINT native_item_process_lines_method_revision_check CHECK ((method_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_item_process_lines_payment_timing_snapshot_check CHECK (((payment_timing_snapshot IS NULL) OR (payment_timing_snapshot = ANY (ARRAY['PREPAY'::text, 'POSTPAY'::text])))),
    CONSTRAINT native_item_process_lines_price_status_check CHECK (((price_status = btrim(price_status)) AND (length(price_status) > 0))),
    CONSTRAINT native_item_process_lines_role_check CHECK ((role = ANY (ARRAY['BASE'::text, 'ADDITIONAL'::text]))),
    CONSTRAINT native_item_process_lines_source_kind_check CHECK ((source_kind = ANY (ARRAY['NATIVE_PROCESS'::text, 'ORIGINAL_ITEM_SNAPSHOT'::text]))),
    CONSTRAINT native_item_process_lines_surcharge_won_check CHECK ((surcharge_won >= 0)),
    CONSTRAINT native_process_catalog_source_valid CHECK (((source_kind = 'ORIGINAL_ITEM_SNAPSHOT'::text) OR (((catalog_item_id IS NULL) AND (catalog_item_name IS NULL) AND (catalog_version_id IS NULL) AND (catalog_revision IS NULL)) OR ((catalog_item_id IS NOT NULL) AND (catalog_item_name IS NOT NULL) AND (length(btrim(catalog_item_name)) > 0) AND (catalog_version_id IS NOT NULL) AND (catalog_revision IS NOT NULL))))),
    CONSTRAINT native_process_line_price_terms CHECK ((((list_price_won IS NULL) AND (discount_won IS NULL) AND (final_price_won IS NULL)) OR ((list_price_won IS NOT NULL) AND (discount_won IS NOT NULL) AND (final_price_won IS NOT NULL) AND (final_price_won = (list_price_won - discount_won)) AND (((discount_won)::numeric = round((((list_price_won)::numeric * (discount_basis_points)::numeric) / (10000)::numeric))) OR ((discount_basis_points = 0) AND (discount_won BETWEEN 0 AND list_price_won)))))),
    CONSTRAINT native_process_line_repair_undiscounted CHECK (((method_pricing_mode IS DISTINCT FROM 'REPLACE'::text) OR (discount_won IS NULL) OR (discount_won = 0))),
    CONSTRAINT native_process_method_source_valid CHECK (((source_kind = 'ORIGINAL_ITEM_SNAPSHOT'::text) OR (((laundry_method_id IS NULL) AND (laundry_method_name IS NULL) AND (method_revision IS NULL) AND (method_pricing_mode IS NULL)) OR ((laundry_method_id IS NOT NULL) AND (laundry_method_name IS NOT NULL) AND (length(btrim(laundry_method_name)) > 0) AND (method_revision IS NOT NULL) AND (method_pricing_mode IS NOT NULL))))),
    CONSTRAINT native_process_origin_valid CHECK ((((source_kind = 'NATIVE_PROCESS'::text) AND (original_item_snapshot IS NULL)) OR ((source_kind = 'ORIGINAL_ITEM_SNAPSHOT'::text) AND (role = 'BASE'::text) AND (addition_id IS NOT NULL) AND (original_item_snapshot IS NOT NULL) AND (jsonb_typeof(original_item_snapshot) = 'object'::text))))
);

CREATE TABLE public.native_item_process_price_overrides (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    item_id uuid NOT NULL,
    process_line_id uuid NOT NULL,
    correction_id uuid NOT NULL,
    previous_override_id uuid,
    before_terms jsonb NOT NULL,
    after_terms jsonb NOT NULL,
    line_revision bigint DEFAULT 1 NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_item_process_price_overrides_after_terms_check CHECK ((jsonb_typeof(after_terms) = 'object'::text)),
    CONSTRAINT native_item_process_price_overrides_before_terms_check CHECK ((jsonb_typeof(before_terms) = 'object'::text)),
    CONSTRAINT native_item_process_price_overrides_check CHECK ((previous_override_id IS DISTINCT FROM id)),
    CONSTRAINT native_item_process_price_overrides_line_revision_check CHECK ((line_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_item_process_price_overrides_recorded_at_check CHECK (isfinite(recorded_at))
);

CREATE TABLE public.api_idempotency_keys (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    scope text NOT NULL,
    idempotency_key text NOT NULL,
    request_sha256 text NOT NULL,
    resource_type text NOT NULL,
    resource_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    response_body jsonb,
    CONSTRAINT api_idempotency_keys_request_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE public.item_handoff_events (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    laundry_item_id uuid NOT NULL,
    action text NOT NULL,
    outbound_handoff_method public.outbound_handoff_method NOT NULL,
    from_custody_state public.physical_custody_state NOT NULL,
    to_custody_state public.physical_custody_state NOT NULL,
    before_handoff_revision bigint NOT NULL,
    handoff_revision bigint NOT NULL,
    item_updated_at_before timestamp with time zone NOT NULL,
    intake_version_before bigint NOT NULL,
    payment_state_snapshot public.laundry_payment_state NOT NULL,
    tag_assignment_id uuid NOT NULL,
    storage_location_id uuid,
    storage_location_code text,
    storage_location_label text,
    storage_revision_before bigint NOT NULL,
    reason text,
    idempotency_key text NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    completion_source text DEFAULT 'PREVIOUSLY_COMPLETED'::text NOT NULL,
    completion_status_event_id uuid,
    auto_complete_transaction_id bigint,
    auto_complete_request_sha256 text,
    auto_complete_request jsonb,
    auto_complete_result jsonb,
    CONSTRAINT item_handoff_action_storage_check CHECK ((((action = 'CUSTOMER_HANDOFF'::text) AND (outbound_handoff_method = 'STORE_PICKUP'::public.outbound_handoff_method) AND (from_custody_state = 'STORE'::public.physical_custody_state) AND (to_custody_state = 'CUSTOMER'::public.physical_custody_state) AND (reason IS NULL) AND (((completion_source = 'PREVIOUSLY_COMPLETED'::text) AND (storage_location_id IS NOT NULL) AND (storage_location_code IS NOT NULL) AND (storage_location_label IS NOT NULL)) OR (completion_source = 'HANDOFF_AUTO_COMPLETE'::text))) OR ((action = 'ORDERHUB_DRIVER_HANDOFF'::text) AND (outbound_handoff_method = 'ORDERHUB_DELIVERY'::public.outbound_handoff_method) AND (from_custody_state = 'STORE'::public.physical_custody_state) AND (to_custody_state = 'ORDERHUB_DRIVER'::public.physical_custody_state) AND (storage_location_id IS NOT NULL) AND (storage_location_code IS NOT NULL) AND (storage_location_label IS NOT NULL) AND (reason IS NULL)) OR ((action = 'CORRECT_CUSTOMER_HANDOFF_TO_STORE'::text) AND (outbound_handoff_method = 'STORE_PICKUP'::public.outbound_handoff_method) AND (from_custody_state = 'CUSTOMER'::public.physical_custody_state) AND (to_custody_state = 'STORE'::public.physical_custody_state) AND (storage_location_id IS NULL) AND (storage_location_code IS NULL) AND (storage_location_label IS NULL) AND (reason IS NOT NULL)))),
    CONSTRAINT item_handoff_completion_source_check CHECK ((((completion_source = 'PREVIOUSLY_COMPLETED'::text) AND (completion_status_event_id IS NULL) AND (auto_complete_transaction_id IS NULL) AND (auto_complete_request_sha256 IS NULL) AND (auto_complete_request IS NULL) AND (auto_complete_result IS NULL) AND (storage_revision_before > 0)) OR ((completion_source = 'HANDOFF_AUTO_COMPLETE'::text) AND (action = 'CUSTOMER_HANDOFF'::text) AND (outbound_handoff_method = 'STORE_PICKUP'::public.outbound_handoff_method) AND (from_custody_state = 'STORE'::public.physical_custody_state) AND (to_custody_state = 'CUSTOMER'::public.physical_custody_state) AND (before_handoff_revision = 0) AND (handoff_revision = 1) AND (storage_revision_before = 0) AND (storage_location_id IS NULL) AND (storage_location_code IS NULL) AND (storage_location_label IS NULL) AND (completion_status_event_id IS NOT NULL) AND (auto_complete_transaction_id IS NOT NULL) AND (auto_complete_request_sha256 IS NOT NULL) AND (auto_complete_request_sha256 ~ '^[a-f0-9]{64}$'::text) AND (auto_complete_request IS NOT NULL) AND (jsonb_typeof(auto_complete_request) = 'object'::text) AND (auto_complete_result IS NOT NULL) AND (jsonb_typeof(auto_complete_result) = 'object'::text) AND (reason IS NULL)))),
    CONSTRAINT item_handoff_events_action_check CHECK ((action = ANY (ARRAY['CUSTOMER_HANDOFF'::text, 'ORDERHUB_DRIVER_HANDOFF'::text, 'CORRECT_CUSTOMER_HANDOFF_TO_STORE'::text]))),
    CONSTRAINT item_handoff_events_actor_role_check CHECK (((length(actor_role) BETWEEN 1 AND 40) AND (actor_role = btrim(actor_role)))),
    CONSTRAINT item_handoff_events_before_handoff_revision_check CHECK ((before_handoff_revision >= 0)),
    CONSTRAINT item_handoff_events_check CHECK ((handoff_revision = (before_handoff_revision + 1))),
    CONSTRAINT item_handoff_events_handoff_revision_check CHECK ((handoff_revision > 0)),
    CONSTRAINT item_handoff_events_idempotency_key_check CHECK (((length(idempotency_key) BETWEEN 1 AND 200) AND (idempotency_key = btrim(idempotency_key)))),
    CONSTRAINT item_handoff_events_intake_version_before_check CHECK ((intake_version_before > 0)),
    CONSTRAINT item_handoff_events_outbound_handoff_method_check CHECK ((outbound_handoff_method = ANY (ARRAY['STORE_PICKUP'::public.outbound_handoff_method, 'ORDERHUB_DELIVERY'::public.outbound_handoff_method]))),
    CONSTRAINT item_handoff_events_reason_check CHECK (((reason IS NULL) OR ((length(reason) BETWEEN 4 AND 200) AND (reason = btrim(reason))))),
    CONSTRAINT item_handoff_events_storage_location_code_check CHECK (((storage_location_code IS NULL) OR ((length(storage_location_code) BETWEEN 1 AND 64) AND (storage_location_code = btrim(storage_location_code))))),
    CONSTRAINT item_handoff_events_storage_location_label_check CHECK (((storage_location_label IS NULL) OR ((length(storage_location_label) BETWEEN 1 AND 128) AND (storage_location_label = btrim(storage_location_label)))))
);

CREATE TABLE public.item_storage_events (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    laundry_item_id uuid NOT NULL,
    event_type text NOT NULL,
    from_location_id uuid,
    from_location_code text,
    from_location_label text,
    to_location_id uuid,
    to_location_code text,
    to_location_label text,
    storage_revision bigint NOT NULL,
    idempotency_key text NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    reason text,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT item_storage_events_actor_role_check CHECK (((length(actor_role) BETWEEN 1 AND 40) AND (actor_role = btrim(actor_role)))),
    CONSTRAINT item_storage_events_check CHECK ((((event_type = 'ASSIGNED'::text) AND (from_location_id IS NULL) AND (from_location_code IS NULL) AND (from_location_label IS NULL) AND (to_location_id IS NOT NULL) AND (to_location_code IS NOT NULL) AND (to_location_label IS NOT NULL)) OR ((event_type = 'MOVED'::text) AND (from_location_id IS NOT NULL) AND (from_location_code IS NOT NULL) AND (from_location_label IS NOT NULL) AND (to_location_id IS NOT NULL) AND (to_location_code IS NOT NULL) AND (to_location_label IS NOT NULL) AND (from_location_id <> to_location_id)) OR ((event_type = 'REMOVED'::text) AND (from_location_id IS NOT NULL) AND (from_location_code IS NOT NULL) AND (from_location_label IS NOT NULL) AND (to_location_id IS NULL) AND (to_location_code IS NULL) AND (to_location_label IS NULL)))),
    CONSTRAINT item_storage_events_event_type_check CHECK ((event_type = ANY (ARRAY['ASSIGNED'::text, 'MOVED'::text, 'REMOVED'::text]))),
    CONSTRAINT item_storage_events_from_location_code_check CHECK (((from_location_code IS NULL) OR ((length(from_location_code) BETWEEN 1 AND 64) AND (from_location_code = btrim(from_location_code))))),
    CONSTRAINT item_storage_events_from_location_label_check CHECK (((from_location_label IS NULL) OR ((length(from_location_label) BETWEEN 1 AND 128) AND (from_location_label = btrim(from_location_label))))),
    CONSTRAINT item_storage_events_idempotency_key_check CHECK (((length(idempotency_key) BETWEEN 1 AND 200) AND (idempotency_key = btrim(idempotency_key)))),
    CONSTRAINT item_storage_events_reason_check CHECK (((reason IS NULL) OR ((length(reason) BETWEEN 1 AND 500) AND (reason = btrim(reason))))),
    CONSTRAINT item_storage_events_storage_revision_check CHECK ((storage_revision > 0)),
    CONSTRAINT item_storage_events_to_location_code_check CHECK (((to_location_code IS NULL) OR ((length(to_location_code) BETWEEN 1 AND 64) AND (to_location_code = btrim(to_location_code))))),
    CONSTRAINT item_storage_events_to_location_label_check CHECK (((to_location_label IS NULL) OR ((length(to_location_label) BETWEEN 1 AND 128) AND (to_location_label = btrim(to_location_label)))))
);

CREATE TABLE public.laundry_methods (
    id text NOT NULL,
    store_id uuid NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    pricing_mode text NOT NULL,
    default_price_won integer,
    sort_order integer NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    is_system_default boolean DEFAULT false NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT laundry_methods_check CHECK ((((kind = 'CLEANING'::text) AND (pricing_mode = 'BASE'::text) AND (default_price_won IS NULL)) OR ((kind = 'REPAIR'::text) AND (pricing_mode = 'REPLACE'::text)))),
    CONSTRAINT laundry_methods_code_check CHECK ((code ~ '^[A-Z0-9_]+$'::text)),
    CONSTRAINT laundry_methods_default_price_won_check CHECK (((default_price_won IS NULL) OR (default_price_won >= 0))),
    CONSTRAINT laundry_methods_kind_check CHECK ((kind = ANY (ARRAY['CLEANING'::text, 'REPAIR'::text]))),
    CONSTRAINT laundry_methods_name_check CHECK ((length(btrim(name)) > 0)),
    CONSTRAINT laundry_methods_pricing_mode_check CHECK ((pricing_mode = ANY (ARRAY['BASE'::text, 'REPLACE'::text]))),
    CONSTRAINT laundry_methods_revision_check CHECK ((revision > 0)),
    CONSTRAINT laundry_methods_sort_order_check CHECK ((sort_order > 0))
);

CREATE TABLE public.native_completion_corrections (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    quote_hash text NOT NULL,
    context_fingerprint text NOT NULL,
    before_version bigint NOT NULL,
    after_version bigint NOT NULL,
    selected_item_ids uuid[] NOT NULL,
    plan jsonb NOT NULL,
    result_body jsonb NOT NULL,
    reason text NOT NULL,
    confirmed_in_store boolean NOT NULL,
    confirmed_removed_from_storage boolean NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    transaction_id bigint DEFAULT txid_current() NOT NULL,
    recorded_at timestamp with time zone NOT NULL,
    CONSTRAINT native_completion_correction_confirmed_removed_from_stora_check CHECK (confirmed_removed_from_storage),
    CONSTRAINT native_completion_corrections_actor_role_check CHECK ((actor_role = 'LOCAL_API'::text)),
    CONSTRAINT native_completion_corrections_before_version_check CHECK ((before_version BETWEEN 1 AND '9007199254740990'::bigint)),
    CONSTRAINT native_completion_corrections_check CHECK ((after_version = (before_version + 1))),
    CONSTRAINT native_completion_corrections_confirmed_in_store_check CHECK (confirmed_in_store),
    CONSTRAINT native_completion_corrections_context_fingerprint_check CHECK ((context_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_completion_corrections_operation_key_check CHECK (((length(operation_key) BETWEEN 8 AND 100) AND (operation_key ~ '^[A-Za-z0-9._:-]+$'::text))),
    CONSTRAINT native_completion_corrections_plan_check CHECK ((jsonb_typeof(plan) = 'object'::text)),
    CONSTRAINT native_completion_corrections_quote_hash_check CHECK ((quote_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_completion_corrections_reason_check CHECK (((reason = btrim(reason)) AND (length(reason) BETWEEN 1 AND 500))),
    CONSTRAINT native_completion_corrections_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_completion_corrections_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_completion_corrections_result_body_check CHECK ((jsonb_typeof(result_body) = 'object'::text)),
    CONSTRAINT native_completion_corrections_selected_item_ids_check CHECK ((cardinality(selected_item_ids) BETWEEN 1 AND 200))
);

CREATE TABLE public.native_item_work_checklist_event_lines (
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    item_id uuid NOT NULL,
    event_id uuid NOT NULL,
    checklist_revision bigint NOT NULL,
    process_id uuid NOT NULL,
    before_progress text,
    progress text NOT NULL,
    CONSTRAINT native_item_work_checklist_event_lines_before_progress_check CHECK ((before_progress = ANY (ARRAY['PENDING'::text, 'DONE'::text]))),
    CONSTRAINT native_item_work_checklist_event_lines_progress_check CHECK ((progress = ANY (ARRAY['PENDING'::text, 'DONE'::text])))
);

CREATE TABLE public.native_intake_cancellations (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    quote_hash text NOT NULL,
    expected_payment_ledger_revision text NOT NULL,
    before_version bigint NOT NULL,
    after_version bigint NOT NULL,
    selected_item_ids uuid[] NOT NULL,
    before_price jsonb NOT NULL,
    after_price jsonb NOT NULL,
    before_intake jsonb NOT NULL,
    before_items jsonb NOT NULL,
    before_tags jsonb NOT NULL,
    result_body jsonb NOT NULL,
    reason text NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    transaction_id bigint DEFAULT txid_current() NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_intake_cancellations_actor_role_check CHECK ((actor_role = 'LOCAL_API'::text)),
    CONSTRAINT native_intake_cancellations_after_price_check CHECK ((jsonb_typeof(after_price) = 'object'::text)),
    CONSTRAINT native_intake_cancellations_before_intake_check CHECK ((jsonb_typeof(before_intake) = 'object'::text)),
    CONSTRAINT native_intake_cancellations_before_items_check CHECK ((jsonb_typeof(before_items) = 'array'::text)),
    CONSTRAINT native_intake_cancellations_before_price_check CHECK ((jsonb_typeof(before_price) = 'object'::text)),
    CONSTRAINT native_intake_cancellations_before_tags_check CHECK ((jsonb_typeof(before_tags) = 'array'::text)),
    CONSTRAINT native_intake_cancellations_before_version_check CHECK ((before_version BETWEEN 1 AND '9007199254740990'::bigint)),
    CONSTRAINT native_intake_cancellations_check CHECK ((after_version = (before_version + 1))),
    CONSTRAINT native_intake_cancellations_expected_payment_ledger_revis_check CHECK ((expected_payment_ledger_revision ~ '^(0|[1-9][0-9]*)$'::text)),
    CONSTRAINT native_intake_cancellations_operation_key_check CHECK (((operation_key = btrim(operation_key)) AND (length(operation_key) BETWEEN 8 AND 200))),
    CONSTRAINT native_intake_cancellations_quote_hash_check CHECK ((quote_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_cancellations_reason_check CHECK (((reason = btrim(reason)) AND (length(reason) BETWEEN 1 AND 500))),
    CONSTRAINT native_intake_cancellations_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_intake_cancellations_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_cancellations_result_body_check CHECK ((jsonb_typeof(result_body) = 'object'::text)),
    CONSTRAINT native_intake_cancellations_selected_item_ids_check CHECK ((cardinality(selected_item_ids) BETWEEN 1 AND 200))
);

CREATE TABLE public.native_intake_discount_facts (
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    discount_kind text NOT NULL,
    discount_basis_points integer NOT NULL,
    recorded_by text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT native_intake_discount_fact_kind_rate CHECK (((discount_kind = ANY (ARRAY['NONE'::text, 'FIXED_COUPON'::text, 'RULES'::text])) = (discount_basis_points = 0))),
    CONSTRAINT native_intake_discount_facts_discount_basis_points_check CHECK ((discount_basis_points BETWEEN 0 AND 10000)),
    CONSTRAINT native_intake_discount_facts_discount_kind_check CHECK ((discount_kind = ANY (ARRAY['NONE'::text, 'VISIT'::text, 'PERCENT_COUPON'::text, 'FIXED_COUPON'::text, 'RULES'::text]))),
    CONSTRAINT native_intake_discount_facts_recorded_by_check CHECK ((recorded_by = ANY (ARRAY['NATIVE_CREATE'::text, 'OFFLINE_CENTRAL'::text])))
);

CREATE TABLE public.native_intake_item_additions (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    quote_hash text NOT NULL,
    before_version bigint NOT NULL,
    after_version bigint NOT NULL,
    before_price jsonb NOT NULL,
    after_price jsonb NOT NULL,
    planned_items jsonb NOT NULL,
    added_catalog_version_id text NOT NULL,
    previous_addition_id uuid,
    transaction_id bigint DEFAULT txid_current() NOT NULL,
    result_body jsonb NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_intake_item_additions_actor_role_check CHECK ((actor_role = 'LOCAL_API'::text)),
    CONSTRAINT native_intake_item_additions_after_price_check CHECK ((jsonb_typeof(after_price) = 'object'::text)),
    CONSTRAINT native_intake_item_additions_before_price_check CHECK ((jsonb_typeof(before_price) = 'object'::text)),
    CONSTRAINT native_intake_item_additions_before_version_check CHECK ((before_version BETWEEN 1 AND '9007199254740990'::bigint)),
    CONSTRAINT native_intake_item_additions_check CHECK ((after_version = (before_version + 1))),
    CONSTRAINT native_intake_item_additions_operation_key_check CHECK (((length(btrim(operation_key)) BETWEEN 1 AND 200) AND (operation_key = btrim(operation_key)))),
    CONSTRAINT native_intake_item_additions_planned_items_check CHECK (((jsonb_typeof(planned_items) = 'array'::text) AND (jsonb_array_length(planned_items) BETWEEN 1 AND 100))),
    CONSTRAINT native_intake_item_additions_quote_hash_check CHECK ((quote_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_item_additions_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_intake_item_additions_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_item_additions_result_body_check CHECK ((jsonb_typeof(result_body) = 'object'::text))
);

CREATE TABLE public.native_intake_item_discount_facts (
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    item_id uuid NOT NULL,
    fact_seq integer NOT NULL,
    catalog_item_id text,
    coupon_excluded boolean NOT NULL,
    reason text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT native_intake_item_discount_facts_fact_seq_check CHECK ((fact_seq >= 1)),
    CONSTRAINT native_intake_item_discount_facts_reason_check CHECK ((reason = ANY (ARRAY['CREATE'::text, 'ADD_ITEM'::text, 'PRODUCT_CHANGE'::text, 'OFFLINE_CENTRAL'::text])))
);

CREATE TABLE public.native_intake_process_additions (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    item_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    quote_hash text NOT NULL,
    expected_payment_ledger_revision text NOT NULL,
    before_version bigint NOT NULL,
    after_version bigint NOT NULL,
    before_price jsonb NOT NULL,
    after_price jsonb NOT NULL,
    before_item jsonb NOT NULL,
    after_item jsonb NOT NULL,
    planned_lines jsonb NOT NULL,
    result_body jsonb NOT NULL,
    reason text NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    transaction_id bigint DEFAULT txid_current() NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_intake_process_additi_expected_payment_ledger_revi_check CHECK ((expected_payment_ledger_revision ~ '^(0|[1-9][0-9]*)$'::text)),
    CONSTRAINT native_intake_process_additions_actor_role_check CHECK ((actor_role = 'LOCAL_API'::text)),
    CONSTRAINT native_intake_process_additions_after_item_check CHECK ((jsonb_typeof(after_item) = 'object'::text)),
    CONSTRAINT native_intake_process_additions_after_price_check CHECK ((jsonb_typeof(after_price) = 'object'::text)),
    CONSTRAINT native_intake_process_additions_before_item_check CHECK ((jsonb_typeof(before_item) = 'object'::text)),
    CONSTRAINT native_intake_process_additions_before_price_check CHECK ((jsonb_typeof(before_price) = 'object'::text)),
    CONSTRAINT native_intake_process_additions_before_version_check CHECK ((before_version BETWEEN 1 AND '9007199254740990'::bigint)),
    CONSTRAINT native_intake_process_additions_check CHECK ((after_version = (before_version + 1))),
    CONSTRAINT native_intake_process_additions_operation_key_check CHECK (((operation_key = btrim(operation_key)) AND (length(operation_key) BETWEEN 8 AND 200))),
    CONSTRAINT native_intake_process_additions_planned_lines_check CHECK (((jsonb_typeof(planned_lines) = 'array'::text) AND (jsonb_array_length(planned_lines) BETWEEN 1 AND 11))),
    CONSTRAINT native_intake_process_additions_quote_hash_check CHECK ((quote_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_process_additions_reason_check CHECK (((reason = btrim(reason)) AND (length(reason) BETWEEN 1 AND 500))),
    CONSTRAINT native_intake_process_additions_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_intake_process_additions_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_process_additions_result_body_check CHECK ((jsonb_typeof(result_body) = 'object'::text))
);

CREATE TABLE public.native_intake_process_price_corrections (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    item_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    quote_hash text NOT NULL,
    expected_payment_ledger_revision text NOT NULL,
    before_version bigint NOT NULL,
    after_version bigint NOT NULL,
    before_price jsonb NOT NULL,
    after_price jsonb NOT NULL,
    before_item jsonb NOT NULL,
    after_item jsonb NOT NULL,
    planned_lines jsonb NOT NULL,
    result_body jsonb NOT NULL,
    reason text NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    transaction_id bigint DEFAULT txid_current() NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_intake_process_price__expected_payment_ledger_revi_check CHECK ((expected_payment_ledger_revision ~ '^(0|[1-9][0-9]*)$'::text)),
    CONSTRAINT native_intake_process_price_corrections_actor_role_check CHECK ((actor_role = 'LOCAL_API'::text)),
    CONSTRAINT native_intake_process_price_corrections_after_item_check CHECK ((jsonb_typeof(after_item) = 'object'::text)),
    CONSTRAINT native_intake_process_price_corrections_after_price_check CHECK ((jsonb_typeof(after_price) = 'object'::text)),
    CONSTRAINT native_intake_process_price_corrections_before_item_check CHECK ((jsonb_typeof(before_item) = 'object'::text)),
    CONSTRAINT native_intake_process_price_corrections_before_price_check CHECK ((jsonb_typeof(before_price) = 'object'::text)),
    CONSTRAINT native_intake_process_price_corrections_before_version_check CHECK ((before_version BETWEEN 1 AND '9007199254740990'::bigint)),
    CONSTRAINT native_intake_process_price_corrections_check CHECK ((after_version = (before_version + 1))),
    CONSTRAINT native_intake_process_price_corrections_operation_key_check CHECK (((operation_key = btrim(operation_key)) AND (length(operation_key) BETWEEN 1 AND 200))),
    CONSTRAINT native_intake_process_price_corrections_planned_lines_check CHECK (((jsonb_typeof(planned_lines) = 'array'::text) AND (jsonb_array_length(planned_lines) BETWEEN 1 AND 11))),
    CONSTRAINT native_intake_process_price_corrections_quote_hash_check CHECK ((quote_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_process_price_corrections_reason_check CHECK (((reason = btrim(reason)) AND (length(reason) BETWEEN 1 AND 500))),
    CONSTRAINT native_intake_process_price_corrections_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_intake_process_price_corrections_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_process_price_corrections_result_body_check CHECK ((jsonb_typeof(result_body) = 'object'::text))
);

CREATE TABLE public.native_intake_product_group_base_snapshots (
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    group_id uuid NOT NULL,
    component_key text NOT NULL,
    item_id uuid NOT NULL,
    base_process_line_id uuid NOT NULL,
    label text NOT NULL,
    decision_kind text NOT NULL,
    amount_won integer,
    zero_reason text,
    starting_reference_amount_won integer,
    starting_reference_label text,
    price_revision bigint NOT NULL,
    price_fingerprint text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT native_intake_product_group_base_snapsh_price_fingerprint_check CHECK ((price_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_product_group_base_snapshots_check CHECK ((((decision_kind = 'CONFIRMED_AMOUNT'::text) AND (amount_won BETWEEN 1 AND 10000000) AND (zero_reason IS NULL) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL)) OR ((decision_kind = 'CONFIRMED_ZERO'::text) AND (amount_won IS NULL) AND (zero_reason IS NOT NULL) AND (zero_reason = btrim(zero_reason)) AND (length(zero_reason) BETWEEN 1 AND 500) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL)) OR ((decision_kind = 'UNDECIDED'::text) AND (amount_won IS NULL) AND (zero_reason IS NULL) AND (((starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL)) OR ((starting_reference_amount_won BETWEEN 1 AND 10000000) AND (starting_reference_label = btrim(starting_reference_label)) AND (length(starting_reference_label) BETWEEN 1 AND 200)))))),
    CONSTRAINT native_intake_product_group_base_snapshots_created_at_check CHECK (isfinite(created_at)),
    CONSTRAINT native_intake_product_group_base_snapshots_decision_kind_check CHECK ((decision_kind = ANY (ARRAY['CONFIRMED_AMOUNT'::text, 'CONFIRMED_ZERO'::text, 'UNDECIDED'::text]))),
    CONSTRAINT native_intake_product_group_base_snapshots_label_check CHECK (((label = btrim(label)) AND (length(label) BETWEEN 1 AND 200))),
    CONSTRAINT native_intake_product_group_base_snapshots_price_revision_check CHECK ((price_revision BETWEEN 1 AND '9007199254740991'::bigint))
);

CREATE TABLE public.native_intake_product_group_charges (
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    group_id uuid NOT NULL,
    template_id uuid NOT NULL,
    template_revision bigint NOT NULL,
    charge_key text NOT NULL,
    decision_kind text NOT NULL,
    amount_won integer,
    zero_reason text,
    starting_reference_amount_won integer,
    starting_reference_label text,
    price_basis_source text NOT NULL,
    price_revision bigint NOT NULL,
    price_fingerprint text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT native_intake_product_group__starting_reference_amount_wo_check CHECK ((starting_reference_amount_won BETWEEN 1 AND 10000000)),
    CONSTRAINT native_intake_product_group_char_starting_reference_label_check CHECK (((starting_reference_label IS NULL) OR ((starting_reference_label = btrim(starting_reference_label)) AND (length(starting_reference_label) BETWEEN 1 AND 200)))),
    CONSTRAINT native_intake_product_group_charges_amount_won_check CHECK ((amount_won BETWEEN 0 AND 10000000)),
    CONSTRAINT native_intake_product_group_charges_check CHECK ((((decision_kind = 'CONFIRMED_AMOUNT'::text) AND (amount_won BETWEEN 1 AND 10000000) AND (zero_reason IS NULL) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL)) OR ((decision_kind = 'CONFIRMED_ZERO'::text) AND (amount_won IS NULL) AND (zero_reason IS NOT NULL) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL)) OR ((decision_kind = 'UNDECIDED'::text) AND (amount_won IS NULL) AND (zero_reason IS NULL) AND (((starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL)) OR ((starting_reference_amount_won IS NOT NULL) AND (starting_reference_label IS NOT NULL)))))),
    CONSTRAINT native_intake_product_group_charges_created_at_check CHECK (isfinite(created_at)),
    CONSTRAINT native_intake_product_group_charges_decision_kind_check CHECK ((decision_kind = ANY (ARRAY['CONFIRMED_AMOUNT'::text, 'CONFIRMED_ZERO'::text, 'UNDECIDED'::text]))),
    CONSTRAINT native_intake_product_group_charges_price_basis_source_check CHECK ((price_basis_source = 'PRODUCT_TEMPLATE'::text)),
    CONSTRAINT native_intake_product_group_charges_price_fingerprint_check CHECK ((price_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_product_group_charges_price_revision_check CHECK ((price_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_intake_product_group_charges_zero_reason_check CHECK (((zero_reason IS NULL) OR ((zero_reason = btrim(zero_reason)) AND (length(zero_reason) BETWEEN 1 AND 500))))
);

CREATE TABLE public.native_intake_product_group_components (
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    group_id uuid NOT NULL,
    template_id uuid NOT NULL,
    template_revision bigint NOT NULL,
    component_key text NOT NULL,
    component_sequence integer NOT NULL,
    component_revision bigint NOT NULL,
    client_item_key uuid NOT NULL,
    item_id uuid NOT NULL,
    initial_tag_assignment_id uuid NOT NULL,
    initial_tag_label text NOT NULL,
    catalog_version_id text NOT NULL,
    catalog_item_id text NOT NULL,
    catalog_item_revision bigint NOT NULL,
    item_name text NOT NULL,
    default_laundry_method_id text,
    default_laundry_method_revision bigint,
    default_laundry_method_label text,
    price_decision_kind text NOT NULL,
    amount_won integer,
    zero_reason text,
    starting_reference_amount_won integer,
    starting_reference_label text,
    price_basis_source text,
    price_revision bigint,
    price_fingerprint text,
    group_charge_key text,
    allocation_weight integer,
    hidden_allocated_won integer,
    hidden_allocation_algorithm text,
    allocation_customer_visible boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT native_intake_product_group__default_laundry_method_label_check CHECK (((default_laundry_method_label IS NULL) OR ((default_laundry_method_label = btrim(default_laundry_method_label)) AND (length(default_laundry_method_label) BETWEEN 1 AND 200)))),
    CONSTRAINT native_intake_product_group__default_laundry_method_revis_check CHECK ((default_laundry_method_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_intake_product_group__starting_reference_amount_w_check1 CHECK ((starting_reference_amount_won BETWEEN 1 AND 10000000)),
    CONSTRAINT native_intake_product_group_c_allocation_customer_visible_check CHECK ((allocation_customer_visible = false)),
    CONSTRAINT native_intake_product_group_c_hidden_allocation_algorithm_check CHECK (((hidden_allocation_algorithm IS NULL) OR (hidden_allocation_algorithm = 'WEIGHT_LARGEST_REMAINDER_V1'::text))),
    CONSTRAINT native_intake_product_group_comp_starting_reference_label_check CHECK (((starting_reference_label IS NULL) OR ((starting_reference_label = btrim(starting_reference_label)) AND (length(starting_reference_label) BETWEEN 1 AND 200)))),
    CONSTRAINT native_intake_product_group_compone_catalog_item_revision_check CHECK ((catalog_item_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_intake_product_group_componen_hidden_allocated_won_check CHECK ((hidden_allocated_won BETWEEN 0 AND 10000000)),
    CONSTRAINT native_intake_product_group_component_price_decision_kind_check CHECK ((price_decision_kind = ANY (ARRAY['CONFIRMED_AMOUNT'::text, 'CONFIRMED_ZERO'::text, 'UNDECIDED'::text, 'INCLUDED_IN_GROUP'::text]))),
    CONSTRAINT native_intake_product_group_components_allocation_weight_check CHECK ((allocation_weight BETWEEN 1 AND 1000000)),
    CONSTRAINT native_intake_product_group_components_amount_won_check CHECK ((amount_won BETWEEN 0 AND 10000000)),
    CONSTRAINT native_intake_product_group_components_check CHECK ((((default_laundry_method_id IS NULL) AND (default_laundry_method_revision IS NULL) AND (default_laundry_method_label IS NULL)) OR ((default_laundry_method_id IS NOT NULL) AND (default_laundry_method_revision IS NOT NULL) AND (default_laundry_method_label IS NOT NULL)))),
    CONSTRAINT native_intake_product_group_components_check1 CHECK ((((price_decision_kind = 'CONFIRMED_AMOUNT'::text) AND (amount_won BETWEEN 1 AND 10000000) AND (zero_reason IS NULL) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL) AND (price_basis_source = 'PRODUCT_TEMPLATE'::text) AND (price_revision IS NOT NULL) AND (price_fingerprint IS NOT NULL) AND (group_charge_key IS NULL) AND (allocation_weight IS NULL) AND (hidden_allocated_won IS NULL) AND (hidden_allocation_algorithm IS NULL)) OR ((price_decision_kind = 'CONFIRMED_ZERO'::text) AND (amount_won IS NULL) AND (zero_reason IS NOT NULL) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL) AND (price_basis_source = 'PRODUCT_TEMPLATE'::text) AND (price_revision IS NOT NULL) AND (price_fingerprint IS NOT NULL) AND (group_charge_key IS NULL) AND (allocation_weight IS NULL) AND (hidden_allocated_won IS NULL) AND (hidden_allocation_algorithm IS NULL)) OR ((price_decision_kind = 'UNDECIDED'::text) AND (amount_won IS NULL) AND (zero_reason IS NULL) AND (((starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL)) OR ((starting_reference_amount_won IS NOT NULL) AND (starting_reference_label IS NOT NULL))) AND (price_basis_source = 'PRODUCT_TEMPLATE'::text) AND (price_revision IS NOT NULL) AND (price_fingerprint IS NOT NULL) AND (group_charge_key IS NULL) AND (allocation_weight IS NULL) AND (hidden_allocated_won IS NULL) AND (hidden_allocation_algorithm IS NULL)) OR ((price_decision_kind = 'INCLUDED_IN_GROUP'::text) AND (amount_won IS NULL) AND (zero_reason IS NULL) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL) AND (price_basis_source IS NULL) AND (price_revision IS NULL) AND (price_fingerprint IS NULL) AND (group_charge_key IS NOT NULL) AND (allocation_weight IS NOT NULL) AND (hidden_allocation_algorithm = 'WEIGHT_LARGEST_REMAINDER_V1'::text)))),
    CONSTRAINT native_intake_product_group_components_component_revision_check CHECK ((component_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_intake_product_group_components_component_sequence_check CHECK ((component_sequence BETWEEN 1 AND 100)),
    CONSTRAINT native_intake_product_group_components_created_at_check CHECK (isfinite(created_at)),
    CONSTRAINT native_intake_product_group_components_initial_tag_label_check CHECK (((initial_tag_label = btrim(initial_tag_label)) AND (initial_tag_label ~ '^[0-9]{2}-[0-9]{3}$'::text))),
    CONSTRAINT native_intake_product_group_components_item_name_check CHECK (((item_name = btrim(item_name)) AND (length(item_name) BETWEEN 1 AND 200))),
    CONSTRAINT native_intake_product_group_components_price_basis_source_check CHECK ((price_basis_source = 'PRODUCT_TEMPLATE'::text)),
    CONSTRAINT native_intake_product_group_components_price_fingerprint_check CHECK (((price_fingerprint IS NULL) OR (price_fingerprint ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT native_intake_product_group_components_price_revision_check CHECK ((price_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_intake_product_group_components_zero_reason_check CHECK (((zero_reason IS NULL) OR ((zero_reason = btrim(zero_reason)) AND (length(zero_reason) BETWEEN 1 AND 500))))
);

CREATE TABLE public.native_intake_product_group_price_corrections (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    group_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    quote_hash text NOT NULL,
    expected_payment_ledger_revision text NOT NULL,
    before_version bigint NOT NULL,
    after_version bigint NOT NULL,
    before_price jsonb NOT NULL,
    after_price jsonb NOT NULL,
    before_intake jsonb NOT NULL,
    planned_lines jsonb NOT NULL,
    result_body jsonb NOT NULL,
    reason text NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    transaction_id bigint DEFAULT txid_current() NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_intake_product_group__expected_payment_ledger_revi_check CHECK ((expected_payment_ledger_revision ~ '^(0|[1-9][0-9]*)$'::text)),
    CONSTRAINT native_intake_product_group_price_correcti_before_version_check CHECK ((before_version BETWEEN 1 AND '9007199254740990'::bigint)),
    CONSTRAINT native_intake_product_group_price_correcti_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_product_group_price_correctio_operation_key_check CHECK (((operation_key = btrim(operation_key)) AND (length(operation_key) BETWEEN 8 AND 200))),
    CONSTRAINT native_intake_product_group_price_correctio_planned_lines_check CHECK (((jsonb_typeof(planned_lines) = 'array'::text) AND (jsonb_array_length(planned_lines) BETWEEN 1 AND 100))),
    CONSTRAINT native_intake_product_group_price_corrections_actor_role_check CHECK ((actor_role = 'LOCAL_API'::text)),
    CONSTRAINT native_intake_product_group_price_corrections_check CHECK ((after_version = (before_version + 1))),
    CONSTRAINT native_intake_product_group_price_corrections_quote_hash_check CHECK ((quote_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_product_group_price_corrections_reason_check CHECK (((reason = btrim(reason)) AND (length(reason) BETWEEN 1 AND 500))),
    CONSTRAINT native_intake_product_group_price_corrections_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_intake_product_group_price_corrections_result_body_check CHECK ((jsonb_typeof(result_body) = 'object'::text))
);

CREATE TABLE public.native_intake_product_group_price_overrides (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    group_id uuid NOT NULL,
    correction_id uuid NOT NULL,
    target_kind text NOT NULL,
    target_key text NOT NULL,
    before_decision jsonb NOT NULL,
    after_decision jsonb NOT NULL,
    price_revision bigint NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_intake_product_group_price_override_price_revision_check CHECK ((price_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_intake_product_group_price_overrides_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_intake_product_group_price_overrides_target_key_check CHECK ((length(target_key) BETWEEN 1 AND 300)),
    CONSTRAINT native_intake_product_group_price_overrides_target_kind_check CHECK ((target_kind = ANY (ARRAY['GROUP_BASE'::text, 'STANDALONE_BASE'::text])))
);

CREATE TABLE public.native_intake_product_groups (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    group_sequence integer NOT NULL,
    client_group_key uuid NOT NULL,
    request_sha256 text NOT NULL,
    template_id uuid NOT NULL,
    template_revision bigint NOT NULL,
    template_key text NOT NULL,
    catalog_version_id text NOT NULL,
    component_count integer NOT NULL,
    has_group_charge boolean NOT NULL,
    template_fingerprint text NOT NULL,
    template_name text NOT NULL,
    confirmed_charge_won bigint NOT NULL,
    undecided_charge_count integer NOT NULL,
    pricing_complete boolean NOT NULL,
    snapshot_version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT native_intake_product_groups_check CHECK ((pricing_complete = (undecided_charge_count = 0))),
    CONSTRAINT native_intake_product_groups_component_count_check CHECK ((component_count BETWEEN 1 AND 100)),
    CONSTRAINT native_intake_product_groups_confirmed_charge_won_check CHECK ((confirmed_charge_won BETWEEN 0 AND 1000000000)),
    CONSTRAINT native_intake_product_groups_created_at_check CHECK (isfinite(created_at)),
    CONSTRAINT native_intake_product_groups_group_sequence_check CHECK ((group_sequence BETWEEN 1 AND 100)),
    CONSTRAINT native_intake_product_groups_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_product_groups_snapshot_version_check CHECK ((snapshot_version = 1)),
    CONSTRAINT native_intake_product_groups_template_fingerprint_check CHECK ((template_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_intake_product_groups_template_key_check CHECK (((template_key = lower(btrim(template_key))) AND (template_key ~ '^[a-z0-9][a-z0-9._-]{0,99}$'::text))),
    CONSTRAINT native_intake_product_groups_template_name_check CHECK (((template_name = btrim(template_name)) AND (length(template_name) BETWEEN 1 AND 200))),
    CONSTRAINT native_intake_product_groups_undecided_charge_count_check CHECK ((undecided_charge_count BETWEEN 0 AND 101))
);

CREATE TABLE public.native_item_attribute_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    item_id uuid NOT NULL,
    before_attributes jsonb,
    after_attributes jsonb,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_item_attribute_events_actor_role_check CHECK ((actor_role = 'LOCAL_API'::text)),
    CONSTRAINT native_item_attribute_events_check CHECK ((before_attributes IS DISTINCT FROM after_attributes)),
    CONSTRAINT native_item_attribute_events_recorded_at_check CHECK (isfinite(recorded_at))
);

CREATE TABLE public.native_item_work_checklist_events (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    item_id uuid NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    action text NOT NULL,
    before_checklist_revision bigint NOT NULL,
    checklist_revision bigint NOT NULL,
    intake_version bigint NOT NULL,
    before_item_updated_at timestamp with time zone NOT NULL,
    recorded_at timestamp with time zone NOT NULL,
    active_tag_id uuid NOT NULL,
    process_set_fingerprint text NOT NULL,
    selected_process_ids uuid[] NOT NULL,
    reason text,
    result_body jsonb NOT NULL,
    transaction_id bigint DEFAULT txid_current() NOT NULL,
    CONSTRAINT native_item_work_checklist_even_before_checklist_revision_check CHECK ((before_checklist_revision BETWEEN 0 AND '9007199254740990'::bigint)),
    CONSTRAINT native_item_work_checklist_events_action_check CHECK ((action = ANY (ARRAY['ENROLL'::text, 'COMPLETE'::text, 'REOPEN'::text]))),
    CONSTRAINT native_item_work_checklist_events_before_item_updated_at_check CHECK (isfinite(before_item_updated_at)),
    CONSTRAINT native_item_work_checklist_events_check CHECK ((checklist_revision = (before_checklist_revision + 1))),
    CONSTRAINT native_item_work_checklist_events_check1 CHECK ((isfinite(recorded_at) AND (recorded_at >= (date_trunc('milliseconds'::text, before_item_updated_at) + '00:00:00.001'::interval)))),
    CONSTRAINT native_item_work_checklist_events_check2 CHECK ((((action = 'REOPEN'::text) AND (reason IS NOT NULL) AND (reason = btrim(reason)) AND (length(reason) BETWEEN 1 AND 500)) OR ((action <> 'REOPEN'::text) AND (reason IS NULL)))),
    CONSTRAINT native_item_work_checklist_events_intake_version_check CHECK ((intake_version BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_item_work_checklist_events_operation_key_check CHECK (((length(operation_key) BETWEEN 8 AND 100) AND (operation_key ~ '^[A-Za-z0-9._:-]+$'::text))),
    CONSTRAINT native_item_work_checklist_events_process_set_fingerprint_check CHECK ((process_set_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_item_work_checklist_events_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_item_work_checklist_events_result_body_check CHECK ((jsonb_typeof(result_body) = 'object'::text)),
    CONSTRAINT native_item_work_checklist_events_selected_process_ids_check CHECK (((cardinality(selected_process_ids) BETWEEN 1 AND 11) AND (array_position(selected_process_ids, NULL::uuid) IS NULL)))
);

CREATE TABLE public.native_legacy_item_price_corrections (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    item_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    change_kind text NOT NULL,
    previous_correction_id uuid,
    expected_item_price_revision bigint NOT NULL,
    item_price_revision bigint NOT NULL,
    requested_list_price_won integer NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    quote_hash text NOT NULL,
    expected_payment_ledger_revision text NOT NULL,
    before_version bigint NOT NULL,
    after_version bigint NOT NULL,
    before_price jsonb NOT NULL,
    after_price jsonb NOT NULL,
    before_item jsonb NOT NULL,
    after_item jsonb NOT NULL,
    result_body jsonb NOT NULL,
    reason text NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    transaction_id bigint DEFAULT txid_current() NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_legacy_item_price_cor_expected_item_price_revision_check CHECK ((expected_item_price_revision BETWEEN 0 AND '9007199254740990'::bigint)),
    CONSTRAINT native_legacy_item_price_cor_expected_payment_ledger_revi_check CHECK ((expected_payment_ledger_revision ~ '^(0|[1-9][0-9]*)$'::text)),
    CONSTRAINT native_legacy_item_price_correct_requested_list_price_won_check CHECK ((requested_list_price_won BETWEEN 0 AND 10000000)),
    CONSTRAINT native_legacy_item_price_corrections_actor_role_check CHECK ((actor_role = 'LOCAL_API'::text)),
    CONSTRAINT native_legacy_item_price_corrections_after_item_check CHECK ((jsonb_typeof(after_item) = 'object'::text)),
    CONSTRAINT native_legacy_item_price_corrections_after_price_check CHECK ((jsonb_typeof(after_price) = 'object'::text)),
    CONSTRAINT native_legacy_item_price_corrections_before_item_check CHECK ((jsonb_typeof(before_item) = 'object'::text)),
    CONSTRAINT native_legacy_item_price_corrections_before_price_check CHECK ((jsonb_typeof(before_price) = 'object'::text)),
    CONSTRAINT native_legacy_item_price_corrections_before_version_check CHECK ((before_version BETWEEN 1 AND '9007199254740990'::bigint)),
    CONSTRAINT native_legacy_item_price_corrections_change_kind_check CHECK ((change_kind = ANY (ARRAY['INITIAL_CONFIRMATION'::text, 'CORRECTION'::text]))),
    CONSTRAINT native_legacy_item_price_corrections_check CHECK (((item_price_revision = (expected_item_price_revision + 1)) AND (item_price_revision BETWEEN 1 AND '9007199254740991'::bigint))),
    CONSTRAINT native_legacy_item_price_corrections_check1 CHECK ((after_version = (before_version + 1))),
    CONSTRAINT native_legacy_item_price_corrections_check2 CHECK ((previous_correction_id IS DISTINCT FROM id)),
    CONSTRAINT native_legacy_item_price_corrections_check3 CHECK ((((change_kind = 'INITIAL_CONFIRMATION'::text) AND (previous_correction_id IS NULL) AND (expected_item_price_revision = 0) AND (item_price_revision = 1)) OR ((change_kind = 'CORRECTION'::text) AND (previous_correction_id IS NOT NULL) AND (expected_item_price_revision >= 1) AND (item_price_revision >= 2)))),
    CONSTRAINT native_legacy_item_price_corrections_operation_key_check CHECK (((operation_key = btrim(operation_key)) AND (operation_key ~ '^[A-Za-z0-9._:-]{8,200}$'::text))),
    CONSTRAINT native_legacy_item_price_corrections_quote_hash_check CHECK ((quote_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_legacy_item_price_corrections_reason_check CHECK (((reason = btrim(reason)) AND (length(reason) BETWEEN 1 AND 500))),
    CONSTRAINT native_legacy_item_price_corrections_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_legacy_item_price_corrections_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_legacy_item_price_corrections_result_body_check CHECK ((jsonb_typeof(result_body) = 'object'::text))
);

CREATE TABLE public.native_no_charge_confirmations (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    context_fingerprint text NOT NULL,
    price_fingerprint text NOT NULL,
    intake_version_snapshot bigint NOT NULL,
    expected_review_revision bigint NOT NULL,
    legacy_payment_state_snapshot text NOT NULL,
    confirmed_no_unrecorded_history boolean NOT NULL,
    reason text NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_no_charge_confirmatio_confirmed_no_unrecorded_hist_check CHECK (confirmed_no_unrecorded_history),
    CONSTRAINT native_no_charge_confirmatio_legacy_payment_state_snapsho_check CHECK ((legacy_payment_state_snapshot = ANY (ARRAY['UNPAID'::text, 'PARTIAL'::text, 'PAID'::text, 'REFUNDED'::text]))),
    CONSTRAINT native_no_charge_confirmations_actor_role_check CHECK ((actor_role = 'LOCAL_API'::text)),
    CONSTRAINT native_no_charge_confirmations_context_fingerprint_check CHECK ((context_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_no_charge_confirmations_expected_review_revision_check CHECK ((expected_review_revision >= 0)),
    CONSTRAINT native_no_charge_confirmations_intake_version_snapshot_check CHECK ((intake_version_snapshot > 0)),
    CONSTRAINT native_no_charge_confirmations_operation_key_check CHECK ((operation_key ~ '^[A-Za-z0-9._:-]{8,200}$'::text)),
    CONSTRAINT native_no_charge_confirmations_price_fingerprint_check CHECK ((price_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_no_charge_confirmations_reason_check CHECK (((reason = btrim(reason)) AND (length(reason) BETWEEN 1 AND 500))),
    CONSTRAINT native_no_charge_confirmations_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_no_charge_confirmations_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE public.native_no_charge_invalidations (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_no_charge_invalidations_recorded_at_check CHECK (isfinite(recorded_at))
);

CREATE TABLE public.native_payment_allocations (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    payment_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    amount_won bigint NOT NULL,
    intake_version_snapshot bigint NOT NULL,
    charge_total_snapshot_won bigint NOT NULL,
    original_allocation_id uuid,
    price_fingerprint_snapshot text,
    first_record_confirmation jsonb,
    legacy_payment_state_snapshot text,
    confirmed_charge_snapshot_won bigint,
    confirmed_charge_fingerprint_snapshot text,
    confirmed_charge_basis_version smallint,
    confirmed_charge_basis_snapshot jsonb,
    CONSTRAINT native_payment_allocations_amount_won_check CHECK ((amount_won BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_allocations_charge_total_snapshot_won_check CHECK ((charge_total_snapshot_won BETWEEN 0 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_allocations_check CHECK (((original_allocation_id IS NULL) OR (original_allocation_id <> id))),
    CONSTRAINT native_payment_allocations_first_record_confirmation_check CHECK (((first_record_confirmation IS NULL) OR (jsonb_typeof(first_record_confirmation) = 'object'::text))),
    CONSTRAINT native_payment_allocations_intake_version_snapshot_check CHECK ((intake_version_snapshot > 0)),
    CONSTRAINT native_payment_allocations_legacy_payment_state_snapshot_check CHECK (((legacy_payment_state_snapshot IS NULL) OR (legacy_payment_state_snapshot = ANY (ARRAY['UNPAID'::text, 'PARTIAL'::text, 'PAID'::text, 'REFUNDED'::text])))),
    CONSTRAINT native_payment_allocations_price_fingerprint_snapshot_check CHECK (((price_fingerprint_snapshot IS NULL) OR (price_fingerprint_snapshot ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT native_payment_confirmed_basis_audit_valid CHECK ((((confirmed_charge_basis_version IS NULL) AND (confirmed_charge_basis_snapshot IS NULL)) OR ((confirmed_charge_basis_version IS NOT NULL) AND (confirmed_charge_basis_version = 1) AND (confirmed_charge_basis_snapshot IS NOT NULL) AND (jsonb_typeof(confirmed_charge_basis_snapshot) = 'object'::text) AND (confirmed_charge_snapshot_won IS NOT NULL) AND (confirmed_charge_fingerprint_snapshot IS NOT NULL)))),
    CONSTRAINT native_payment_confirmed_charge_snapshot_valid CHECK ((((confirmed_charge_snapshot_won IS NULL) AND (confirmed_charge_fingerprint_snapshot IS NULL)) OR ((confirmed_charge_snapshot_won BETWEEN 0 AND '9007199254740991'::bigint) AND (confirmed_charge_fingerprint_snapshot ~ '^[a-f0-9]{64}$'::text))))
);

CREATE TABLE public.native_payment_headers (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    operation_kind text NOT NULL,
    amount_won bigint NOT NULL,
    currency text DEFAULT 'KRW'::text NOT NULL,
    provenance text DEFAULT 'COUNTER_NATIVE'::text NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    original_payment_id uuid,
    occurred_at timestamp with time zone NOT NULL,
    reason text,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    external_action_confirmed boolean,
    source_reflection_hold_id uuid,
    charge_basis_mode text,
    CONSTRAINT native_payment_charge_basis_mode_valid CHECK (((charge_basis_mode IS NULL) OR ((charge_basis_mode = 'CONFIRMED_PORTION'::text) AND (external_action_confirmed IS TRUE) AND (source_reflection_hold_id IS NULL)))),
    CONSTRAINT native_payment_headers_actor_role_check CHECK (((actor_role = btrim(actor_role)) AND (length(actor_role) BETWEEN 1 AND 40))),
    CONSTRAINT native_payment_headers_amount_won_check CHECK ((amount_won BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_headers_check CHECK ((((operation_kind = 'PAYMENT'::text) AND (original_payment_id IS NULL)) OR ((operation_kind = ANY (ARRAY['CANCELLATION'::text, 'REFUND'::text])) AND (original_payment_id IS NOT NULL) AND (original_payment_id <> id) AND (reason IS NOT NULL)))),
    CONSTRAINT native_payment_headers_check1 CHECK ((occurred_at <= (recorded_at + '00:05:00'::interval))),
    CONSTRAINT native_payment_headers_currency_check CHECK ((currency = 'KRW'::text)),
    CONSTRAINT native_payment_headers_external_action_confirmed_check CHECK (((external_action_confirmed IS NULL) OR external_action_confirmed)),
    CONSTRAINT native_payment_headers_occurred_at_check CHECK (isfinite(occurred_at)),
    CONSTRAINT native_payment_headers_operation_key_check CHECK (((length(operation_key) BETWEEN 8 AND 200) AND (operation_key ~ '^[A-Za-z0-9._:-]+$'::text))),
    CONSTRAINT native_payment_headers_operation_kind_check CHECK ((operation_kind = ANY (ARRAY['PAYMENT'::text, 'CANCELLATION'::text, 'REFUND'::text]))),
    CONSTRAINT native_payment_headers_provenance_check CHECK ((provenance = 'COUNTER_NATIVE'::text)),
    CONSTRAINT native_payment_headers_reason_check CHECK (((reason IS NULL) OR ((reason = btrim(reason)) AND (length(reason) BETWEEN 4 AND 500)))),
    CONSTRAINT native_payment_headers_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_payment_headers_request_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT native_payment_resolution_source_valid CHECK (((source_reflection_hold_id IS NULL) OR ((operation_kind = 'PAYMENT'::text) AND (original_payment_id IS NULL) AND (external_action_confirmed IS TRUE))))
);

CREATE TABLE public.native_payment_reflection_hold_resolutions (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    hold_id uuid NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    request_body jsonb NOT NULL,
    payment_id uuid NOT NULL,
    payment_allocation_id uuid NOT NULL,
    payment_operation_key text NOT NULL,
    payment_request_sha256 text NOT NULL,
    amount_won bigint NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    charge_basis_fingerprint text CONSTRAINT native_payment_reflection_ho_charge_basis_fingerprint_not_null1 NOT NULL,
    full_price_fingerprint text NOT NULL,
    intake_version_snapshot bigint CONSTRAINT native_payment_reflection_hol_intake_version_snapshot_not_null1 NOT NULL,
    confirmed_charge_won bigint NOT NULL,
    net_recorded_won_before bigint NOT NULL,
    arithmetic_remaining_won_before bigint NOT NULL,
    reference_capacity_won bigint NOT NULL,
    history_coverage_confirmed boolean CONSTRAINT native_payment_reflection__history_coverage_confirmed_not_null1 NOT NULL,
    ledger_revision_before bigint NOT NULL,
    blocked_reasons jsonb NOT NULL,
    quote_sha256 text NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    transaction_id bigint DEFAULT txid_current() NOT NULL,
    result_body jsonb NOT NULL,
    CONSTRAINT native_payment_reflection_hold_history_coverage_confirmed_check CHECK (history_coverage_confirmed),
    CONSTRAINT native_payment_reflection_hold_r_charge_basis_fingerprint_check CHECK ((charge_basis_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_payment_reflection_hold_re_intake_version_snapshot_check CHECK ((intake_version_snapshot BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_reflection_hold_re_net_recorded_won_before_check CHECK ((net_recorded_won_before BETWEEN '-9007199254740991'::bigint AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_reflection_hold_res_full_price_fingerprint_check CHECK ((full_price_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_payment_reflection_hold_res_ledger_revision_before_check CHECK ((ledger_revision_before BETWEEN 0 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_reflection_hold_res_payment_request_sha256_check CHECK ((payment_request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_payment_reflection_hold_reso_payment_operation_key_check CHECK ((payment_operation_key ~ '^[A-Za-z0-9._:-]{8,200}$'::text)),
    CONSTRAINT native_payment_reflection_hold_resol_confirmed_charge_won_check CHECK ((confirmed_charge_won BETWEEN 0 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_reflection_hold_resolutions_actor_role_check CHECK ((actor_role = 'LOCAL_API'::text)),
    CONSTRAINT native_payment_reflection_hold_resolutions_amount_won_check CHECK ((amount_won BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_reflection_hold_resolutions_check CHECK (((arithmetic_remaining_won_before BETWEEN 0 AND '9007199254740991'::bigint) AND (arithmetic_remaining_won_before = GREATEST((confirmed_charge_won - net_recorded_won_before), (0)::bigint)))),
    CONSTRAINT native_payment_reflection_hold_resolutions_check1 CHECK ((reference_capacity_won = arithmetic_remaining_won_before)),
    CONSTRAINT native_payment_reflection_hold_resolutions_check3 CHECK ((operation_key = payment_operation_key)),
    CONSTRAINT native_payment_reflection_hold_resolutions_check4 CHECK (((hold_id <> payment_id) AND (payment_id <> payment_allocation_id))),
    CONSTRAINT native_payment_reflection_hold_resolutions_check5 CHECK ((occurred_at <= (recorded_at + '00:05:00'::interval))),
    CONSTRAINT native_payment_reflection_hold_resolutions_occurred_at_check CHECK (isfinite(occurred_at)),
    CONSTRAINT native_payment_reflection_hold_resolutions_operation_key_check CHECK ((operation_key ~ '^[A-Za-z0-9._:-]{8,200}$'::text)),
    CONSTRAINT native_payment_reflection_hold_resolutions_quote_sha256_check CHECK ((quote_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_payment_reflection_hold_resolutions_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_payment_reflection_hold_resolutions_request_body_check CHECK ((jsonb_typeof(request_body) = 'object'::text)),
    CONSTRAINT native_payment_reflection_hold_resolutions_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_payment_reflection_hold_resolutions_result_body_check CHECK ((jsonb_typeof(result_body) = 'object'::text))
);

CREATE TABLE public.native_payment_reflection_hold_tenders (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    hold_id uuid NOT NULL,
    line_seq integer NOT NULL,
    method text NOT NULL,
    amount_won bigint NOT NULL,
    CONSTRAINT native_payment_reflection_hold_tenders_amount_won_check CHECK ((amount_won BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_reflection_hold_tenders_line_seq_check CHECK ((line_seq BETWEEN 1 AND 20)),
    CONSTRAINT native_payment_reflection_hold_tenders_method_check CHECK ((method = ANY (ARRAY['CASH'::text, 'CARD'::text, 'BANK_TRANSFER'::text])))
);

CREATE TABLE public.native_payment_reflection_holds (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    request_body jsonb NOT NULL,
    payment_operation_key text NOT NULL,
    payment_request_sha256 text NOT NULL,
    amount_won bigint NOT NULL,
    currency text DEFAULT 'KRW'::text NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    confirmed_external_action boolean NOT NULL,
    hold_reason text NOT NULL,
    evidence_kind text NOT NULL,
    evidence_source text NOT NULL,
    external_transaction_id text,
    evidence_sha256 text NOT NULL,
    charge_basis_fingerprint text CONSTRAINT native_payment_reflection_hol_charge_basis_fingerprint_not_null NOT NULL,
    full_price_fingerprint text NOT NULL,
    intake_version_snapshot bigint CONSTRAINT native_payment_reflection_hold_intake_version_snapshot_not_null NOT NULL,
    confirmed_charge_won bigint NOT NULL,
    net_recorded_won bigint NOT NULL,
    arithmetic_remaining_won bigint NOT NULL,
    reference_capacity_won bigint,
    ledger_revision bigint NOT NULL,
    history_coverage_confirmed boolean CONSTRAINT native_payment_reflection_h_history_coverage_confirmed_not_null NOT NULL,
    blocked_reasons jsonb NOT NULL,
    actor_role text DEFAULT 'LOCAL_API'::text NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT native_payment_reflection_holds_actor_role_check CHECK ((actor_role = 'LOCAL_API'::text)),
    CONSTRAINT native_payment_reflection_holds_amount_won_check CHECK ((amount_won BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_reflection_holds_charge_basis_fingerprint_check CHECK ((charge_basis_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_payment_reflection_holds_check CHECK (((arithmetic_remaining_won BETWEEN 0 AND '9007199254740991'::bigint) AND (arithmetic_remaining_won = GREATEST((confirmed_charge_won - net_recorded_won), (0)::bigint)))),
    CONSTRAINT native_payment_reflection_holds_check1 CHECK (((reference_capacity_won IS NULL) OR ((reference_capacity_won BETWEEN 0 AND '9007199254740991'::bigint) AND (reference_capacity_won = arithmetic_remaining_won)))),
    CONSTRAINT native_payment_reflection_holds_check3 CHECK ((operation_key <> payment_operation_key)),
    CONSTRAINT native_payment_reflection_holds_check4 CHECK ((occurred_at <= (recorded_at + '00:05:00'::interval))),
    CONSTRAINT native_payment_reflection_holds_check5 CHECK ((history_coverage_confirmed OR (reference_capacity_won IS NULL))),
    CONSTRAINT native_payment_reflection_holds_check6 CHECK ((((jsonb_array_length(blocked_reasons) = 0) AND (reference_capacity_won IS NOT NULL) AND (reference_capacity_won = arithmetic_remaining_won)) OR ((jsonb_array_length(blocked_reasons) > 0) AND (reference_capacity_won IS NULL)))),
    CONSTRAINT native_payment_reflection_holds_check7 CHECK (((hold_reason <> 'CAPACITY_EXCEEDED'::text) OR (amount_won > arithmetic_remaining_won))),
    CONSTRAINT native_payment_reflection_holds_confirmed_charge_won_check CHECK ((confirmed_charge_won BETWEEN 0 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_reflection_holds_confirmed_external_action_check CHECK (confirmed_external_action),
    CONSTRAINT native_payment_reflection_holds_currency_check CHECK ((currency = 'KRW'::text)),
    CONSTRAINT native_payment_reflection_holds_evidence_kind_check CHECK ((evidence_kind = ANY (ARRAY['OPERATOR_CONFIRMED'::text, 'AUTHORITATIVE_EXTERNAL_RECORD'::text, 'RECEIPT_ARTIFACT'::text]))),
    CONSTRAINT native_payment_reflection_holds_evidence_sha256_check CHECK ((evidence_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_payment_reflection_holds_evidence_source_check CHECK ((evidence_source ~ '^[A-Z][A-Z0-9_]{0,39}$'::text)),
    CONSTRAINT native_payment_reflection_holds_external_transaction_id_check CHECK (((external_transaction_id IS NULL) OR (external_transaction_id ~ '^[A-Za-z0-9._:-]{1,200}$'::text))),
    CONSTRAINT native_payment_reflection_holds_full_price_fingerprint_check CHECK ((full_price_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_payment_reflection_holds_hold_reason_check CHECK ((hold_reason = ANY (ARRAY['PRICE_OR_LEDGER_CHANGED'::text, 'CAPACITY_EXCEEDED'::text, 'HISTORY_COVERAGE_UNKNOWN'::text, 'CHARGE_BASIS_REVIEW_REQUIRED'::text, 'CONFIRMED_PORTION_NOT_SUPPORTED'::text]))),
    CONSTRAINT native_payment_reflection_holds_intake_version_snapshot_check CHECK ((intake_version_snapshot BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_reflection_holds_ledger_revision_check CHECK ((ledger_revision BETWEEN 0 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_reflection_holds_net_recorded_won_check CHECK ((net_recorded_won BETWEEN '-9007199254740991'::bigint AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_reflection_holds_occurred_at_check CHECK (isfinite(occurred_at)),
    CONSTRAINT native_payment_reflection_holds_operation_key_check CHECK ((operation_key ~ '^[A-Za-z0-9._:-]{8,200}$'::text)),
    CONSTRAINT native_payment_reflection_holds_payment_operation_key_check CHECK ((payment_operation_key ~ '^[A-Za-z0-9._:-]{8,200}$'::text)),
    CONSTRAINT native_payment_reflection_holds_payment_request_sha256_check CHECK ((payment_request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_payment_reflection_holds_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT native_payment_reflection_holds_request_body_check CHECK ((jsonb_typeof(request_body) = 'object'::text)),
    CONSTRAINT native_payment_reflection_holds_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE public.native_payment_tenders (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    payment_id uuid NOT NULL,
    method text NOT NULL,
    amount_won bigint NOT NULL,
    original_tender_id uuid,
    CONSTRAINT native_payment_tenders_amount_won_check CHECK ((amount_won BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_payment_tenders_check CHECK (((original_tender_id IS NULL) OR (original_tender_id <> id))),
    CONSTRAINT native_payment_tenders_method_check CHECK ((method = ANY (ARRAY['CASH'::text, 'CARD'::text, 'BANK_TRANSFER'::text])))
);

CREATE TABLE public.native_payment_write_guards (
    store_id uuid NOT NULL,
    revision bigint NOT NULL,
    CONSTRAINT native_payment_write_guards_revision_check CHECK ((revision > 0))
);

CREATE TABLE public.native_product_template_components (
    store_id uuid NOT NULL,
    template_id uuid NOT NULL,
    template_revision bigint NOT NULL,
    component_key text NOT NULL,
    component_sequence integer NOT NULL,
    component_revision bigint NOT NULL,
    catalog_version_id text NOT NULL,
    catalog_item_id text NOT NULL,
    catalog_item_revision bigint NOT NULL,
    item_name text NOT NULL,
    default_laundry_method_id text,
    default_laundry_method_revision bigint,
    default_laundry_method_label text,
    price_decision_kind text NOT NULL,
    amount_won integer,
    zero_reason text,
    starting_reference_amount_won integer,
    starting_reference_label text,
    price_basis_source text,
    price_revision bigint,
    price_fingerprint text,
    group_charge_key text,
    allocation_weight integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT native_product_template_comp_default_laundry_method_label_check CHECK (((default_laundry_method_label IS NULL) OR ((default_laundry_method_label = btrim(default_laundry_method_label)) AND (length(default_laundry_method_label) BETWEEN 1 AND 200)))),
    CONSTRAINT native_product_template_comp_default_laundry_method_revis_check CHECK ((default_laundry_method_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_product_template_comp_starting_reference_amount_wo_check CHECK ((starting_reference_amount_won BETWEEN 1 AND 10000000)),
    CONSTRAINT native_product_template_componen_starting_reference_label_check CHECK (((starting_reference_label IS NULL) OR ((starting_reference_label = btrim(starting_reference_label)) AND (length(starting_reference_label) BETWEEN 1 AND 200)))),
    CONSTRAINT native_product_template_components_allocation_weight_check CHECK ((allocation_weight BETWEEN 1 AND 1000000)),
    CONSTRAINT native_product_template_components_amount_won_check CHECK ((amount_won BETWEEN 0 AND 10000000)),
    CONSTRAINT native_product_template_components_catalog_item_revision_check CHECK ((catalog_item_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_product_template_components_check CHECK ((((default_laundry_method_id IS NULL) AND (default_laundry_method_revision IS NULL) AND (default_laundry_method_label IS NULL)) OR ((default_laundry_method_id IS NOT NULL) AND (default_laundry_method_revision IS NOT NULL) AND (default_laundry_method_label IS NOT NULL)))),
    CONSTRAINT native_product_template_components_check1 CHECK ((((price_decision_kind = 'CONFIRMED_AMOUNT'::text) AND (amount_won BETWEEN 1 AND 10000000) AND (zero_reason IS NULL) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL) AND (price_basis_source = 'PRODUCT_TEMPLATE'::text) AND (price_revision IS NOT NULL) AND (price_fingerprint IS NOT NULL) AND (group_charge_key IS NULL) AND (allocation_weight IS NULL)) OR ((price_decision_kind = 'CONFIRMED_ZERO'::text) AND (amount_won IS NULL) AND (zero_reason IS NOT NULL) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL) AND (price_basis_source = 'PRODUCT_TEMPLATE'::text) AND (price_revision IS NOT NULL) AND (price_fingerprint IS NOT NULL) AND (group_charge_key IS NULL) AND (allocation_weight IS NULL)) OR ((price_decision_kind = 'UNDECIDED'::text) AND (amount_won IS NULL) AND (zero_reason IS NULL) AND (((starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL)) OR ((starting_reference_amount_won IS NOT NULL) AND (starting_reference_label IS NOT NULL))) AND (price_basis_source = 'PRODUCT_TEMPLATE'::text) AND (price_revision IS NOT NULL) AND (price_fingerprint IS NOT NULL) AND (group_charge_key IS NULL) AND (allocation_weight IS NULL)) OR ((price_decision_kind = 'INCLUDED_IN_GROUP'::text) AND (amount_won IS NULL) AND (zero_reason IS NULL) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL) AND (price_basis_source IS NULL) AND (price_revision IS NULL) AND (price_fingerprint IS NULL) AND (group_charge_key IS NOT NULL) AND (allocation_weight IS NOT NULL)))),
    CONSTRAINT native_product_template_components_component_key_check CHECK (((component_key = lower(btrim(component_key))) AND (component_key ~ '^[a-z0-9][a-z0-9._-]{0,99}$'::text))),
    CONSTRAINT native_product_template_components_component_revision_check CHECK ((component_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_product_template_components_component_sequence_check CHECK ((component_sequence BETWEEN 1 AND 100)),
    CONSTRAINT native_product_template_components_created_at_check CHECK (isfinite(created_at)),
    CONSTRAINT native_product_template_components_item_name_check CHECK (((item_name = btrim(item_name)) AND (length(item_name) BETWEEN 1 AND 200))),
    CONSTRAINT native_product_template_components_price_basis_source_check CHECK ((price_basis_source = 'PRODUCT_TEMPLATE'::text)),
    CONSTRAINT native_product_template_components_price_decision_kind_check CHECK ((price_decision_kind = ANY (ARRAY['CONFIRMED_AMOUNT'::text, 'CONFIRMED_ZERO'::text, 'UNDECIDED'::text, 'INCLUDED_IN_GROUP'::text]))),
    CONSTRAINT native_product_template_components_price_fingerprint_check CHECK (((price_fingerprint IS NULL) OR (price_fingerprint ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT native_product_template_components_price_revision_check CHECK ((price_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_product_template_components_zero_reason_check CHECK (((zero_reason IS NULL) OR ((zero_reason = btrim(zero_reason)) AND (length(zero_reason) BETWEEN 1 AND 500))))
);

CREATE TABLE public.native_product_template_group_charges (
    store_id uuid NOT NULL,
    template_id uuid NOT NULL,
    template_revision bigint NOT NULL,
    charge_key text NOT NULL,
    decision_kind text NOT NULL,
    amount_won integer,
    zero_reason text,
    starting_reference_amount_won integer,
    starting_reference_label text,
    price_basis_source text DEFAULT 'PRODUCT_TEMPLATE'::text NOT NULL,
    price_revision bigint NOT NULL,
    price_fingerprint text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT native_product_template_grou_starting_reference_amount_wo_check CHECK ((starting_reference_amount_won BETWEEN 1 AND 10000000)),
    CONSTRAINT native_product_template_group_ch_starting_reference_label_check CHECK (((starting_reference_label IS NULL) OR ((starting_reference_label = btrim(starting_reference_label)) AND (length(starting_reference_label) BETWEEN 1 AND 200)))),
    CONSTRAINT native_product_template_group_charges_amount_won_check CHECK ((amount_won BETWEEN 0 AND 10000000)),
    CONSTRAINT native_product_template_group_charges_charge_key_check CHECK (((charge_key = lower(btrim(charge_key))) AND (charge_key ~ '^[a-z0-9][a-z0-9._-]{0,99}$'::text))),
    CONSTRAINT native_product_template_group_charges_check CHECK ((((decision_kind = 'CONFIRMED_AMOUNT'::text) AND (amount_won BETWEEN 1 AND 10000000) AND (zero_reason IS NULL) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL)) OR ((decision_kind = 'CONFIRMED_ZERO'::text) AND (amount_won IS NULL) AND (zero_reason IS NOT NULL) AND (starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL)) OR ((decision_kind = 'UNDECIDED'::text) AND (amount_won IS NULL) AND (zero_reason IS NULL) AND (((starting_reference_amount_won IS NULL) AND (starting_reference_label IS NULL)) OR ((starting_reference_amount_won IS NOT NULL) AND (starting_reference_label IS NOT NULL)))))),
    CONSTRAINT native_product_template_group_charges_created_at_check CHECK (isfinite(created_at)),
    CONSTRAINT native_product_template_group_charges_decision_kind_check CHECK ((decision_kind = ANY (ARRAY['CONFIRMED_AMOUNT'::text, 'CONFIRMED_ZERO'::text, 'UNDECIDED'::text]))),
    CONSTRAINT native_product_template_group_charges_price_basis_source_check CHECK ((price_basis_source = 'PRODUCT_TEMPLATE'::text)),
    CONSTRAINT native_product_template_group_charges_price_fingerprint_check CHECK ((price_fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_product_template_group_charges_price_revision_check CHECK ((price_revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_product_template_group_charges_zero_reason_check CHECK (((zero_reason IS NULL) OR ((zero_reason = btrim(zero_reason)) AND (length(zero_reason) BETWEEN 1 AND 500))))
);

CREATE TABLE public.native_product_template_revisions (
    store_id uuid NOT NULL,
    template_id uuid NOT NULL,
    revision bigint NOT NULL,
    catalog_version_id text NOT NULL,
    component_count integer NOT NULL,
    has_group_charge boolean NOT NULL,
    fingerprint text NOT NULL,
    template_name text NOT NULL,
    is_active boolean NOT NULL,
    operation_key text NOT NULL,
    request_sha256 text NOT NULL,
    change_reason text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT native_product_template_revisions_change_reason_check CHECK (((change_reason = btrim(change_reason)) AND (length(change_reason) BETWEEN 1 AND 500))),
    CONSTRAINT native_product_template_revisions_component_count_check CHECK ((component_count BETWEEN 1 AND 100)),
    CONSTRAINT native_product_template_revisions_created_at_check CHECK (isfinite(created_at)),
    CONSTRAINT native_product_template_revisions_fingerprint_check CHECK ((fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_product_template_revisions_operation_key_check CHECK (((operation_key = btrim(operation_key)) AND (length(operation_key) BETWEEN 1 AND 200))),
    CONSTRAINT native_product_template_revisions_request_sha256_check CHECK ((request_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT native_product_template_revisions_revision_check CHECK ((revision BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT native_product_template_revisions_template_name_check CHECK (((template_name = btrim(template_name)) AND (length(template_name) BETWEEN 1 AND 200)))
);

CREATE TABLE public.native_product_templates (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    template_key text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT native_product_templates_created_at_check CHECK (isfinite(created_at)),
    CONSTRAINT native_product_templates_template_key_check CHECK (((template_key = lower(btrim(template_key))) AND (template_key ~ '^[a-z0-9][a-z0-9._-]{0,99}$'::text)))
);

CREATE TABLE public.physical_tag_records (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    laundry_item_id uuid NOT NULL,
    slot text NOT NULL,
    seq bigint NOT NULL,
    supersedes_record_id uuid,
    action text NOT NULL,
    kind text,
    kind_version integer,
    fields jsonb,
    printed_label text,
    barcode_payload text,
    entry text,
    identity_rule text,
    identity_key text,
    source text NOT NULL,
    source_ref jsonb NOT NULL,
    reason text,
    check_at_record text NOT NULL,
    check_reasons text[] DEFAULT '{}'::text[] NOT NULL,
    actor_role text NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT physical_tag_records_action_check CHECK ((action = ANY (ARRAY['ATTACH'::text, 'DETACH'::text]))),
    CONSTRAINT physical_tag_records_actor_role_check CHECK (((length(actor_role) BETWEEN 1 AND 40) AND (actor_role = btrim(actor_role)))),
    CONSTRAINT physical_tag_records_barcode_payload_check CHECK (((length(barcode_payload) BETWEEN 1 AND 200) AND (octet_length(barcode_payload) = length(barcode_payload)) AND (barcode_payload ~ '^[ -~]+$'::text) AND (barcode_payload = btrim(barcode_payload)))),
    CONSTRAINT physical_tag_records_check1 CHECK ((((array_ndims(check_reasons) IS NULL) OR (array_ndims(check_reasons) = 1)) AND (array_position(check_reasons, NULL::text) IS NULL) AND (((check_at_record = 'CLEAR'::text) AND (cardinality(check_reasons) = 0)) OR ((check_at_record <> 'CLEAR'::text) AND (cardinality(check_reasons) > 0))))),
    CONSTRAINT physical_tag_records_check2 CHECK ((((seq = 1) AND (supersedes_record_id IS NULL) AND (action = 'ATTACH'::text)) OR ((seq > 1) AND (supersedes_record_id IS NOT NULL)))),
    CONSTRAINT physical_tag_records_check3 CHECK ((((action = 'DETACH'::text) AND (kind IS NULL) AND (kind_version IS NULL) AND (fields IS NULL) AND (printed_label IS NULL) AND (barcode_payload IS NULL) AND (entry IS NULL) AND (identity_rule IS NULL) AND (identity_key IS NULL)) OR ((action = 'ATTACH'::text) AND (kind IS NOT NULL) AND (kind_version IS NOT NULL) AND (fields IS NOT NULL) AND (printed_label IS NOT NULL) AND (entry IS NOT NULL) AND (((identity_rule IS NOT NULL) AND (identity_key IS NOT NULL)) OR ((check_at_record = 'FORMAT'::text) AND (identity_rule IS NULL) AND (identity_key IS NULL)))))),
    CONSTRAINT physical_tag_records_check4 CHECK (((source = 'CORRECTION'::text) OR ((seq = 1) AND (action = 'ATTACH'::text)))),
    CONSTRAINT physical_tag_records_check5 CHECK ((((source = 'CORRECTION'::text) AND (reason IS NOT NULL)) OR ((source <> 'CORRECTION'::text) AND (reason IS NULL)))),
    CONSTRAINT physical_tag_records_check_at_record_check CHECK ((check_at_record = ANY (ARRAY['CLEAR'::text, 'OVERLAP'::text, 'FORMAT'::text]))),
    CONSTRAINT physical_tag_records_entry_check CHECK ((entry = ANY (ARRAY['MANUAL'::text, 'SCAN'::text]))),
    CONSTRAINT physical_tag_records_fields_check CHECK ((jsonb_typeof(fields) = 'object'::text)),
    CONSTRAINT physical_tag_records_identity_key_check CHECK (((length(identity_key) > 0) AND (identity_key = btrim(identity_key)) AND (identity_key !~ '[[:cntrl:]]'::text))),
    CONSTRAINT physical_tag_records_identity_rule_check CHECK (((length(identity_rule) > 0) AND (identity_rule = btrim(identity_rule)) AND (identity_rule !~ '[[:cntrl:]]'::text))),
    CONSTRAINT physical_tag_records_kind_check CHECK ((kind ~ '^[A-Z][A-Z0-9_]{2,39}$'::text)),
    CONSTRAINT physical_tag_records_kind_version_check CHECK ((kind_version BETWEEN 1 AND 999)),
    CONSTRAINT physical_tag_records_printed_label_check CHECK (((length(printed_label) BETWEEN 1 AND 80) AND (printed_label = btrim(printed_label)) AND (printed_label !~ '[[:cntrl:]]'::text))),
    CONSTRAINT physical_tag_records_reason_check CHECK (((reason IS NULL) OR ((reason = btrim(reason)) AND (length(reason) BETWEEN 1 AND 200)))),
    CONSTRAINT physical_tag_records_recorded_at_check CHECK (isfinite(recorded_at)),
    CONSTRAINT physical_tag_records_seq_check CHECK ((seq BETWEEN 1 AND '9007199254740991'::bigint)),
    CONSTRAINT physical_tag_records_slot_check CHECK ((slot ~ '^[A-Z][A-Z0-9_]{1,19}$'::text)),
    CONSTRAINT physical_tag_records_source_check CHECK ((source = ANY (ARRAY['ONLINE_INTAKE'::text, 'OFFLINE_B4'::text, 'CORRECTION'::text])))
);

CREATE TABLE public.price_adjustment_rules (
    id text NOT NULL,
    store_id uuid NOT NULL,
    catalog_version_id text NOT NULL,
    source_key text NOT NULL,
    source_sheet text NOT NULL,
    source_row integer NOT NULL,
    rule_kind text NOT NULL,
    name text NOT NULL,
    applies_to text NOT NULL,
    amount_won integer,
    manual_price_required boolean DEFAULT false NOT NULL,
    application_condition text NOT NULL,
    sort_order integer NOT NULL,
    CONSTRAINT price_adjustment_rules_amount_won_check CHECK (((amount_won IS NULL) OR (amount_won >= 0))),
    CONSTRAINT price_adjustment_rules_check CHECK (((NOT manual_price_required) OR (amount_won IS NULL))),
    CONSTRAINT price_adjustment_rules_sort_order_check CHECK ((sort_order > 0)),
    CONSTRAINT price_adjustment_rules_source_row_check CHECK ((source_row > 0))
);

CREATE TABLE public.price_catalog_categories (
    id text NOT NULL,
    store_id uuid NOT NULL,
    catalog_version_id text NOT NULL,
    name text NOT NULL,
    sort_order integer NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    payment_timing text,
    CONSTRAINT price_catalog_categories_name_check CHECK ((length(btrim(name)) > 0)),
    CONSTRAINT price_catalog_categories_payment_timing_check CHECK (((payment_timing IS NULL) OR (payment_timing = ANY (ARRAY['PREPAY'::text, 'POSTPAY'::text])))),
    CONSTRAINT price_catalog_categories_revision_check CHECK ((revision > 0)),
    CONSTRAINT price_catalog_categories_sort_order_check CHECK ((sort_order > 0))
);

CREATE TABLE public.price_catalog_items (
    id text NOT NULL,
    store_id uuid NOT NULL,
    catalog_version_id text NOT NULL,
    source_key text NOT NULL,
    source_sheet text NOT NULL,
    source_row integer NOT NULL,
    source_item_name text NOT NULL,
    source_category text NOT NULL,
    source_list_price_won integer NOT NULL,
    item_name text NOT NULL,
    category text NOT NULL,
    base_item_name text NOT NULL,
    base_price_won integer NOT NULL,
    surcharge_won integer NOT NULL,
    list_price_won integer NOT NULL,
    price_status text NOT NULL,
    is_starting_price boolean DEFAULT false NOT NULL,
    customer_visible boolean DEFAULT true NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    category_sort integer NOT NULL,
    sort_order integer NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    source_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    payment_timing text,
    coupon_excluded boolean DEFAULT false NOT NULL,
    vendor_consignment boolean DEFAULT false NOT NULL,
    CONSTRAINT price_catalog_items_base_item_name_check CHECK ((length(btrim(base_item_name)) > 0)),
    CONSTRAINT price_catalog_items_base_price_won_check CHECK ((base_price_won >= 0)),
    CONSTRAINT price_catalog_items_category_check CHECK ((length(btrim(category)) > 0)),
    CONSTRAINT price_catalog_items_category_sort_check CHECK ((category_sort > 0)),
    CONSTRAINT price_catalog_items_item_name_check CHECK ((length(btrim(item_name)) > 0)),
    CONSTRAINT price_catalog_items_list_price_won_check CHECK ((list_price_won >= 0)),
    CONSTRAINT price_catalog_items_payment_timing_check CHECK (((payment_timing IS NULL) OR (payment_timing = ANY (ARRAY['PREPAY'::text, 'POSTPAY'::text])))),
    CONSTRAINT price_catalog_items_revision_check CHECK ((revision > 0)),
    CONSTRAINT price_catalog_items_sort_order_check CHECK ((sort_order > 0)),
    CONSTRAINT price_catalog_items_source_list_price_won_check CHECK ((source_list_price_won >= 0)),
    CONSTRAINT price_catalog_items_source_metadata_check CHECK ((jsonb_typeof(source_metadata) = 'object'::text)),
    CONSTRAINT price_catalog_items_source_row_check CHECK ((source_row > 0)),
    CONSTRAINT price_catalog_items_surcharge_won_check CHECK ((surcharge_won >= 0))
);

CREATE TABLE public.price_catalog_versions (
    id text NOT NULL,
    store_id uuid NOT NULL,
    version_key text NOT NULL,
    source_file_name text NOT NULL,
    source_sha256 text NOT NULL,
    visit_discount_basis_points integer DEFAULT 0 NOT NULL,
    pickup_delivery_roundtrip_fee_won integer DEFAULT 0 NOT NULL,
    surcharge_combination text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    imported_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT price_catalog_versions_pickup_delivery_roundtrip_fee_won_check CHECK ((pickup_delivery_roundtrip_fee_won >= 0)),
    CONSTRAINT price_catalog_versions_source_sha256_check CHECK ((source_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT price_catalog_versions_visit_discount_basis_points_check CHECK ((visit_discount_basis_points BETWEEN 0 AND 10000))
);

CREATE TABLE public.discount_rule_revisions (
    store_id uuid NOT NULL,
    rule_id uuid NOT NULL,
    revision integer NOT NULL,
    status text NOT NULL,
    method text NOT NULL,
    value_bps integer,
    value_won integer,
    min_subtotal_won integer DEFAULT 0 NOT NULL,
    target_category_ids text[],
    excluded_catalog_item_ids text[] DEFAULT '{}'::text[] NOT NULL,
    cap_won integer,
    combinable boolean NOT NULL,
    label text NOT NULL,
    content_sha256 text NOT NULL,
    created_by_role text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT discount_rule_revisions_cap_won_check CHECK (((cap_won IS NULL) OR (cap_won >= 0))),
    CONSTRAINT discount_rule_revisions_content_sha256_check CHECK ((content_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT discount_rule_revisions_keys_check CHECK (((array_position(excluded_catalog_item_ids, NULL::text) IS NULL) AND ((target_category_ids IS NULL) OR (array_position(target_category_ids, NULL::text) IS NULL)))),
    CONSTRAINT discount_rule_revisions_label_check CHECK (((label = btrim(label)) AND ((length(label) >= 1) AND (length(label) <= 100)))),
    CONSTRAINT discount_rule_revisions_method_value CHECK ((((method = 'PERCENT'::text) AND (value_bps IS NOT NULL) AND (value_bps >= 0) AND (value_bps <= 10000) AND (value_won IS NULL)) OR ((method = 'FIXED'::text) AND (value_won IS NOT NULL) AND (value_won >= 1) AND (value_bps IS NULL)))),
    CONSTRAINT discount_rule_revisions_min_subtotal_won_check CHECK ((min_subtotal_won >= 0)),
    CONSTRAINT discount_rule_revisions_revision_check CHECK ((revision >= 1)),
    CONSTRAINT discount_rule_revisions_status_check CHECK ((status = ANY (ARRAY['ACTIVE'::text, 'RETIRED'::text])))
);

CREATE TABLE public.discount_rules (
    store_id uuid NOT NULL,
    rule_id uuid NOT NULL,
    rule_key text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT discount_rules_rule_key_check CHECK (((rule_key = btrim(rule_key)) AND ((length(rule_key) >= 1) AND (length(rule_key) <= 100))))
);

CREATE TABLE public.price_operation_discount_applications (
    store_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    app_seq integer NOT NULL,
    kind text NOT NULL,
    rule_id uuid,
    rule_revision integer,
    builtin_rule_id text,
    rule_json jsonb NOT NULL,
    calculator_version text NOT NULL,
    discount_won bigint NOT NULL,
    CONSTRAINT price_operation_discount_applications_app_seq_check CHECK ((app_seq >= 1)),
    CONSTRAINT price_operation_discount_applications_discount_won_check CHECK ((discount_won >= 0)),
    CONSTRAINT price_operation_discount_applications_kind CHECK ((((kind = 'RULE'::text) AND (rule_id IS NOT NULL) AND (rule_revision IS NOT NULL) AND (builtin_rule_id IS NULL)) OR ((kind = 'BUILTIN'::text) AND (rule_id IS NULL) AND (rule_revision IS NULL) AND (builtin_rule_id IS NOT NULL) AND (builtin_rule_id = ANY (ARRAY['builtin:percent-coupon'::text, 'builtin:fixed-coupon'::text]))) OR ((kind = 'VISIT'::text) AND (rule_id IS NULL) AND (rule_revision IS NULL) AND (builtin_rule_id IS NULL)))),
    CONSTRAINT price_operation_discount_applications_rule_json_check CHECK ((jsonb_typeof(rule_json) = 'object'::text))
);

CREATE TABLE public.price_operation_discount_lines (
    store_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    item_seq integer NOT NULL,
    line_seq integer DEFAULT 0 NOT NULL,
    catalog_item_id text,
    catalog_revision bigint,
    category text,
    line_kind text NOT NULL,
    list_won bigint,
    item_starting_price boolean NOT NULL,
    item_fully_priced boolean NOT NULL,
    CONSTRAINT price_operation_discount_lines_line_kind_check CHECK ((line_kind = ANY (ARRAY['PROCESS'::text, 'REPAIR'::text, 'GROUP_COMPONENT'::text]))),
    CONSTRAINT price_operation_discount_lines_list_won_check CHECK (((list_won IS NULL) OR (list_won >= 0))),
    CONSTRAINT price_operation_discount_lines_seq_check CHECK (((item_seq >= 1) AND (line_seq >= 0)))
);

CREATE TABLE public.price_operation_discount_shares (
    store_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    app_seq integer NOT NULL,
    item_seq integer NOT NULL,
    line_seq integer DEFAULT 0 NOT NULL,
    share_won bigint NOT NULL,
    CONSTRAINT price_operation_discount_shares_share_won_check CHECK ((share_won >= 0))
);

CREATE TABLE public.price_operations (
    store_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    kind text NOT NULL,
    operation_key text NOT NULL,
    before_version bigint,
    after_version bigint,
    after_total_won bigint,
    xact_id xid8,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT price_operations_kind_check CHECK ((kind = ANY (ARRAY['INTAKE_CREATE'::text, 'UNPOSTED_EDIT'::text, 'ITEM_ADDITION'::text, 'PROCESS_ADDITION'::text, 'PROCESS_PRICE_CORRECTION'::text, 'LEGACY_PRICE_CORRECTION'::text, 'GROUP_PRICE_CORRECTION'::text, 'CANCELLATION'::text]))),
    CONSTRAINT price_operations_operation_key_check CHECK (((operation_key = btrim(operation_key)) AND ((length(operation_key) >= 1) AND (length(operation_key) <= 200)))),
    CONSTRAINT price_operations_versions CHECK (CASE WHEN (kind = 'INTAKE_CREATE'::text) THEN ((before_version IS NULL) AND ((after_version IS NULL) OR (after_version >= 1))) ELSE ((before_version IS NOT NULL) AND (after_version IS NOT NULL) AND (before_version >= 1) AND (after_version > before_version)) END),
    CONSTRAINT price_operations_after_total_won_check CHECK (((after_total_won IS NULL) OR ((after_total_won >= 0) AND (after_total_won <= 2147483647))))
);

CREATE TABLE public.laundry_method_price_events (
    store_id uuid NOT NULL,
    event_id uuid DEFAULT gen_random_uuid() NOT NULL,
    laundry_method_id text NOT NULL,
    method_revision bigint NOT NULL,
    before_default_price_won integer,
    after_default_price_won integer,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT laundry_method_price_events_changed CHECK ((before_default_price_won IS DISTINCT FROM after_default_price_won)),
    CONSTRAINT laundry_method_price_events_method_revision_check CHECK ((method_revision > 0))
);

CREATE TABLE public.price_option_mappings (
    id text NOT NULL,
    store_id uuid NOT NULL,
    catalog_version_id text NOT NULL,
    catalog_item_id text NOT NULL,
    source_key text NOT NULL,
    source_sheet text NOT NULL,
    source_row integer NOT NULL,
    category text NOT NULL,
    base_item_name text NOT NULL,
    legacy_item_name text NOT NULL,
    catalog_list_price_won integer NOT NULL,
    option_name text NOT NULL,
    option_amount_won integer,
    manual_price_required boolean DEFAULT false NOT NULL,
    resulting_list_price_won integer NOT NULL,
    note text,
    legacy_source_id text,
    sort_order integer NOT NULL,
    CONSTRAINT price_option_mappings_catalog_list_price_won_check CHECK ((catalog_list_price_won >= 0)),
    CONSTRAINT price_option_mappings_check CHECK (((NOT manual_price_required) OR (option_amount_won IS NULL))),
    CONSTRAINT price_option_mappings_option_amount_won_check CHECK (((option_amount_won IS NULL) OR (option_amount_won >= 0))),
    CONSTRAINT price_option_mappings_resulting_list_price_won_check CHECK ((resulting_list_price_won >= 0)),
    CONSTRAINT price_option_mappings_sort_order_check CHECK ((sort_order > 0)),
    CONSTRAINT price_option_mappings_source_row_check CHECK ((source_row > 0))
);

CREATE TABLE public.status_events (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    intake_id uuid NOT NULL,
    laundry_item_id uuid,
    event_type text NOT NULL,
    idempotency_key text,
    before_state jsonb,
    after_state jsonb,
    reason text,
    actor_user_id uuid,
    actor_role text,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.storage_locations (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    code text NOT NULL,
    label text NOT NULL,
    kind text NOT NULL,
    capacity integer,
    is_active boolean DEFAULT true NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT storage_locations_capacity_check CHECK ((capacity BETWEEN 1 AND 10000)),
    CONSTRAINT storage_locations_code_check CHECK (((length(code) BETWEEN 1 AND 64) AND (code = btrim(code)))),
    CONSTRAINT storage_locations_kind_check CHECK (((length(kind) BETWEEN 1 AND 40) AND (kind = btrim(kind)))),
    CONSTRAINT storage_locations_label_check CHECK (((length(label) BETWEEN 1 AND 128) AND (label = btrim(label)))),
    CONSTRAINT storage_locations_version_check CHECK ((version > 0))
);

CREATE TABLE public.stores (
    id uuid NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    timezone text DEFAULT 'Asia/Seoul'::text NOT NULL,
    default_turnaround_business_days integer DEFAULT 3 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT stores_default_turnaround_business_days_check CHECK ((default_turnaround_business_days BETWEEN 1 AND 30))
);

CREATE TABLE public.tag_assignments (
    id uuid NOT NULL,
    store_id uuid NOT NULL,
    laundry_item_id uuid NOT NULL,
    provider text DEFAULT 'PAPER_TAG'::text NOT NULL,
    tag_label text NOT NULL,
    assigned_by uuid,
    released_by uuid,
    release_reason text,
    assigned_at timestamp with time zone DEFAULT now() NOT NULL,
    released_at timestamp with time zone,
    CONSTRAINT tag_assignments_check CHECK (((released_at IS NULL) OR (length(btrim(release_reason)) > 0)))
);

CREATE VIEW public.native_effective_item_process_lines AS
 SELECT p.id,
    p.store_id,
    p.intake_id,
    p.item_id,
    p.line_seq,
    p.role,
    p.client_line_id,
    p.label,
    p.catalog_item_id,
    p.catalog_item_name,
    p.catalog_version_id,
    p.catalog_revision,
    p.laundry_method_id,
    p.laundry_method_name,
    p.method_revision,
    p.method_pricing_mode,
        CASE
            WHEN (o.id IS NULL) THEN p.manual_price_won
            ELSE ((o.after_terms ->> 'manualPriceWon'::text))::integer
        END AS manual_price_won,
        CASE
            WHEN (o.id IS NULL) THEN p.base_price_won
            ELSE ((o.after_terms ->> 'basePriceWon'::text))::integer
        END AS base_price_won,
        CASE
            WHEN (o.id IS NULL) THEN p.surcharge_won
            ELSE ((o.after_terms ->> 'surchargeWon'::text))::integer
        END AS surcharge_won,
        CASE
            WHEN (o.id IS NULL) THEN p.list_price_won
            ELSE ((o.after_terms ->> 'listPriceWon'::text))::integer
        END AS list_price_won,
    p.discount_basis_points,
        CASE
            WHEN (o.id IS NULL) THEN p.discount_won
            ELSE ((o.after_terms ->> 'discountWon'::text))::integer
        END AS discount_won,
        CASE
            WHEN (o.id IS NULL) THEN p.final_price_won
            ELSE ((o.after_terms ->> 'finalPriceWon'::text))::integer
        END AS final_price_won,
        CASE
            WHEN (o.id IS NULL) THEN p.price_status
            ELSE (o.after_terms ->> 'priceStatus'::text)
        END AS price_status,
        CASE
            WHEN (o.id IS NULL) THEN p.is_starting_price
            ELSE ((o.after_terms ->> 'isStartingPrice'::text))::boolean
        END AS is_starting_price,
    p.created_at,
    o.id AS override_id,
    o.correction_id,
    COALESCE(o.line_revision, (0)::bigint) AS price_revision
   FROM (public.native_item_process_lines p
     LEFT JOIN LATERAL ( SELECT o_1.id,
            o_1.store_id,
            o_1.intake_id,
            o_1.item_id,
            o_1.process_line_id,
            o_1.correction_id,
            o_1.previous_override_id,
            o_1.before_terms,
            o_1.after_terms,
            o_1.line_revision,
            o_1.recorded_at
           FROM public.native_item_process_price_overrides o_1
          WHERE ((o_1.store_id = p.store_id) AND (o_1.intake_id = p.intake_id) AND (o_1.item_id = p.item_id) AND (o_1.process_line_id = p.id))
          ORDER BY o_1.line_revision DESC
         LIMIT 1) o ON (true));

CREATE VIEW public.native_current_item_work_checklist AS
 SELECT DISTINCT ON (store_id, item_id, process_id) store_id,
    intake_id,
    item_id,
    process_id,
    progress,
    checklist_revision
   FROM public.native_item_work_checklist_event_lines
  ORDER BY store_id, item_id, process_id, checklist_revision DESC;

CREATE OR REPLACE FUNCTION public.price_line_discount(list_won numeric, discount_bps integer) RETURNS numeric
    LANGUAGE sql IMMUTABLE STRICT
    AS $$
  SELECT round(list_won*discount_bps/10000);
$$;

CREATE OR REPLACE FUNCTION public.advance_customer_master_revision() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF ROW(OLD.name,OLD.phone_normalized,OLD.address_snapshot)
    IS DISTINCT FROM ROW(NEW.name,NEW.phone_normalized,NEW.address_snapshot) THEN
    NEW.master_revision:=OLD.master_revision+1;
    NEW.updated_at:=clock_timestamp();
  ELSE
    NEW.master_revision:=OLD.master_revision;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.authorize_native_payment_reflection_resolution() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  resolution native_payment_reflection_hold_resolutions%ROWTYPE;
BEGIN
  SELECT * INTO resolution
  FROM native_payment_reflection_hold_resolutions candidate
  WHERE candidate.store_id = NEW.store_id
    AND (candidate.payment_id = NEW.id
      OR candidate.payment_operation_key = NEW.operation_key)
  LIMIT 1;

  IF NEW.source_reflection_hold_id IS NULL THEN
    IF FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0361',
        MESSAGE = 'payment reflection resolution source link required';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT FOUND
    OR resolution.transaction_id <> txid_current()
    OR resolution.payment_id <> NEW.id
    OR resolution.hold_id <> NEW.source_reflection_hold_id
    OR resolution.customer_id <> NEW.customer_id
    OR resolution.payment_operation_key <> NEW.operation_key
    OR resolution.payment_request_sha256 <> NEW.request_sha256
    OR resolution.amount_won <> NEW.amount_won
    OR resolution.occurred_at <> NEW.occurred_at
    OR resolution.request_body->>'reason' IS DISTINCT FROM NEW.reason
    OR NEW.operation_kind <> 'PAYMENT'
    OR NEW.original_payment_id IS NOT NULL
    OR NEW.external_action_confirmed IS DISTINCT FROM true
    OR NEW.currency <> 'KRW'
    OR NEW.provenance <> 'COUNTER_NATIVE' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0361',
      MESSAGE = 'payment reflection resolution payment not authorized';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_native_payment_operation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_TABLE_NAME = 'native_payment_headers' THEN
    PERFORM validate_native_payment_operation(NEW.id);
  ELSE
    PERFORM validate_native_payment_operation(NEW.payment_id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_native_process_aggregate() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target_item uuid; target_intake uuid; target_store uuid;
BEGIN
  target_store:=CASE WHEN TG_OP='DELETE' THEN OLD.store_id ELSE NEW.store_id END;
  IF TG_TABLE_NAME='native_item_process_lines' THEN
    target_item:=NEW.item_id; target_intake:=NEW.intake_id;
  ELSIF TG_TABLE_NAME='laundry_items' THEN
    target_item:=CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END;
    target_intake:=CASE WHEN TG_OP='DELETE' THEN OLD.intake_id ELSE NEW.intake_id END;
  ELSE target_item:=NULL; target_intake:=NEW.id;
  END IF;
  IF target_item IS NOT NULL THEN PERFORM validate_native_process_item(target_store,target_intake,target_item); END IF;
  PERFORM validate_native_process_intake(target_store,target_intake);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_completion_correction_source_history() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP='TRUNCATE' THEN
    IF EXISTS(SELECT 1 FROM native_completion_corrections) THEN RAISE EXCEPTION USING ERRCODE='P0322',MESSAGE='completion correction source history is immutable'; END IF;
    RETURN NULL;
  END IF;
  IF EXISTS(SELECT 1 FROM native_completion_corrections p WHERE p.store_id=OLD.store_id AND p.intake_id=OLD.intake_id AND
    (OLD.idempotency_key='completion.correction.v1:'||p.operation_key OR EXISTS(SELECT 1 FROM jsonb_array_elements(p.plan->'returns') r WHERE r->>'completionEventId'=OLD.id::text))) THEN
    RAISE EXCEPTION USING ERRCODE='P0322',MESSAGE='completion correction source history is immutable'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.guard_intake_price_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  target_store uuid;
  target_intake uuid;
  changed boolean;
  allowed boolean := false;
  head price_operations%ROWTYPE;
  addition native_intake_item_additions%ROWTYPE;
  line jsonb;
  rate integer;
BEGIN
  -- S5 plan D6: the one price guard of laundry_intakes and laundry_items. It replaces the posted,
  -- legacy, process and fixed-coupon guards and the one-operation-per-transaction guard, in their order:
  --   1 group correction projection (intake UPDATE, before the change check) P0461
  --   2 fixed checkout coupon lock (item UPDATE) P0541
  --   3 legacy price lock (item UPDATE) P0352
  --   4 a changed price tuple needs this transaction's price operation head (P7100); its kind decides as before
  --   5 process price lock (item UPDATE, item_seq included) P0253
  -- An allowed step 3 or 4 on an item UPDATE does not end the check: step 5 still runs, as the later trigger did.
  IF TG_TABLE_NAME = 'laundry_intakes' AND TG_OP = 'UPDATE' AND EXISTS (
      SELECT 1 FROM price_operations operation
      WHERE operation.store_id = OLD.store_id AND operation.intake_id = OLD.id
        AND operation.xact_id = pg_current_xact_id() AND operation.kind = 'GROUP_PRICE_CORRECTION') THEN
    IF native_group_price_correction_intake_update_allowed(OLD, NEW) THEN RETURN NEW; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0461', MESSAGE = 'group correction may only update its exact intake projection';
  END IF;

  IF TG_TABLE_NAME = 'laundry_items' AND TG_OP = 'UPDATE' THEN
    IF COALESCE(OLD.discount_won_snapshot, 0) > 0
      AND NEW.discount_won_snapshot IS DISTINCT FROM OLD.discount_won_snapshot
      AND OLD.price_status_snapshot IS DISTINCT FROM 'EZHARA_IMPORTED' THEN
      SELECT discount_basis_points INTO rate FROM laundry_intakes WHERE store_id = OLD.store_id AND id = OLD.intake_id;
      IF rate = 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'P0541', MESSAGE = 'fixed checkout coupon item price is locked';
      END IF;
    END IF;
    -- S5 ⑨c: a share-locked item (native_discount_share_item_locked) refuses a
    -- changed list price as well. Process additions and process price corrections refuse such an item in their prepare
    -- trigger whatever their amounts. A single fixed amount (today's fixed coupon) keeps only the rule above.
    IF NEW.list_price_won_snapshot IS DISTINCT FROM OLD.list_price_won_snapshot
      AND native_discount_share_item_locked(OLD) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0541', MESSAGE = 'discount share item price is locked';
    END IF;
    IF ROW(
        OLD.pricing_override_won_snapshot, OLD.pricing_override_source, OLD.base_price_won_snapshot, OLD.surcharge_won_snapshot,
        OLD.list_price_won_snapshot, OLD.discount_won_snapshot, OLD.final_price_won_snapshot, OLD.price_status_snapshot,
        OLD.price_is_starting_snapshot
      ) IS DISTINCT FROM ROW(
        NEW.pricing_override_won_snapshot, NEW.pricing_override_source, NEW.base_price_won_snapshot, NEW.surcharge_won_snapshot,
        NEW.list_price_won_snapshot, NEW.discount_won_snapshot, NEW.final_price_won_snapshot, NEW.price_status_snapshot,
        NEW.price_is_starting_snapshot
      ) AND (
        EXISTS (SELECT 1 FROM native_legacy_item_price_corrections correction
          WHERE correction.store_id = OLD.store_id AND correction.item_id = OLD.id)
        OR (OLD.cancelled_at IS NULL AND OLD.price_is_starting_snapshot IS NOT DISTINCT FROM false
          AND OLD.list_price_won_snapshot IS NULL AND OLD.discount_won_snapshot IS NULL AND OLD.final_price_won_snapshot IS NULL
          AND NOT EXISTS (SELECT 1 FROM native_item_process_lines process
            WHERE process.store_id = OLD.store_id AND process.item_id = OLD.id))
      ) AND (native_legacy_item_price_correction_item_update_allowed(OLD, NEW)
        OR native_process_addition_item_update_allowed(OLD, NEW)
        OR native_process_price_correction_item_update_allowed(OLD, NEW)) IS NOT TRUE THEN
      RAISE EXCEPTION USING ERRCODE = 'P0352', MESSAGE = 'legacy item price confirmation or correction required';
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'laundry_intakes' THEN
    target_store := OLD.store_id;
    target_intake := OLD.id;
    changed := ROW(
      OLD.store_id, OLD.customer_id, OLD.price_catalog_version_id, OLD.subtotal_won,
      OLD.discount_basis_points, OLD.discount_won, OLD.service_fee_won, OLD.total_won,
      OLD.pricing_complete, OLD.pricing_has_starting_price, OLD.intake_state = 'CANCELLED'
    ) IS DISTINCT FROM ROW(
      NEW.store_id, NEW.customer_id, NEW.price_catalog_version_id, NEW.subtotal_won,
      NEW.discount_basis_points, NEW.discount_won, NEW.service_fee_won, NEW.total_won,
      NEW.pricing_complete, NEW.pricing_has_starting_price, NEW.intake_state = 'CANCELLED'
    );
  ELSE
    target_store := COALESCE(OLD.store_id, NEW.store_id);
    target_intake := COALESCE(OLD.intake_id, NEW.intake_id);
    changed := TG_OP <> 'UPDATE' OR ROW(
      OLD.id, OLD.store_id, OLD.intake_id, OLD.item_name, OLD.catalog_item_id,
      OLD.catalog_item_name_snapshot, OLD.laundry_method_id,
      OLD.pricing_override_won_snapshot, OLD.pricing_override_source,
      OLD.base_price_won_snapshot, OLD.surcharge_won_snapshot,
      OLD.list_price_won_snapshot, OLD.discount_won_snapshot,
      OLD.final_price_won_snapshot, OLD.price_status_snapshot,
      OLD.price_is_starting_snapshot, OLD.cancelled_at IS NULL
    ) IS DISTINCT FROM ROW(
      NEW.id, NEW.store_id, NEW.intake_id, NEW.item_name, NEW.catalog_item_id,
      NEW.catalog_item_name_snapshot, NEW.laundry_method_id,
      NEW.pricing_override_won_snapshot, NEW.pricing_override_source,
      NEW.base_price_won_snapshot, NEW.surcharge_won_snapshot,
      NEW.list_price_won_snapshot, NEW.discount_won_snapshot,
      NEW.final_price_won_snapshot, NEW.price_status_snapshot,
      NEW.price_is_starting_snapshot, NEW.cancelled_at IS NULL
    );
  END IF;

  IF changed THEN
    PERFORM id FROM stores WHERE id = target_store FOR UPDATE;
    PERFORM id FROM laundry_intakes WHERE store_id = target_store AND id = target_intake FOR UPDATE;
    SELECT * INTO head FROM price_operations operation
    WHERE operation.store_id = target_store AND operation.intake_id = target_intake AND operation.xact_id = pg_current_xact_id();
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P7100', MESSAGE = 'price operation required',
        DETAIL = format('%s %s', TG_TABLE_NAME, TG_OP);
    END IF;

    -- Each branch names OLD and NEW only in statements that run for their own table: PL/pgSQL prepares a whole
    -- expression against the trigger's row type, so one expression may not mix intake and item calls.
    IF head.kind = 'LEGACY_PRICE_CORRECTION' THEN
      IF TG_TABLE_NAME = 'laundry_intakes' THEN
        allowed := native_legacy_item_price_correction_intake_update_allowed(OLD, NEW);
      ELSIF TG_OP = 'UPDATE' THEN
        allowed := native_legacy_item_price_correction_item_update_allowed(OLD, NEW);
      END IF;
      IF allowed IS NOT TRUE THEN
        RAISE EXCEPTION USING ERRCODE = 'P0352', MESSAGE = 'legacy item price may only update exact planned facts';
      END IF;
    ELSIF head.kind = 'CANCELLATION' THEN
      IF TG_TABLE_NAME = 'laundry_intakes' THEN
        allowed := native_intake_cancellation_intake_update_allowed(OLD, NEW);
      ELSIF TG_OP = 'UPDATE' THEN
        allowed := native_intake_cancellation_item_update_allowed(OLD, NEW);
      END IF;
      IF allowed IS NOT TRUE THEN
        RAISE EXCEPTION USING ERRCODE = 'P0302', MESSAGE = 'cancellation may only update its exact planned facts';
      END IF;
    ELSIF head.kind = 'PROCESS_ADDITION' THEN
      IF TG_TABLE_NAME = 'laundry_intakes' THEN
        allowed := native_process_addition_intake_update_allowed(OLD, NEW);
      ELSIF TG_OP = 'UPDATE' THEN
        allowed := native_process_addition_item_update_allowed(OLD, NEW);
      END IF;
      IF allowed IS NOT TRUE THEN
        RAISE EXCEPTION USING ERRCODE = 'P0292', MESSAGE = 'process addition may only update planned price projections';
      END IF;
    ELSIF head.kind = 'PROCESS_PRICE_CORRECTION' THEN
      IF TG_TABLE_NAME = 'laundry_intakes' THEN
        allowed := native_process_price_correction_intake_update_allowed(OLD, NEW);
      ELSIF TG_OP = 'UPDATE' THEN
        allowed := native_process_price_correction_item_update_allowed(OLD, NEW);
      END IF;
      IF allowed IS NOT TRUE THEN
        RAISE EXCEPTION USING ERRCODE = 'P0262', MESSAGE = 'process correction may only update its planned price projection';
      END IF;
    ELSIF head.kind = 'ITEM_ADDITION' THEN
      SELECT * INTO addition FROM native_intake_item_additions operation
      WHERE operation.store_id = head.store_id AND operation.id = head.operation_id;
      IF TG_TABLE_NAME = 'laundry_items' THEN
        IF TG_OP = 'INSERT' THEN
          SELECT value INTO line FROM jsonb_array_elements(addition.planned_items) WHERE value->'item'->>'id' = NEW.id::text;
          allowed := line IS NOT NULL AND native_intake_addition_item_snapshot(NEW) = line->'item'
            AND NEW.work_state = 'READY' AND NEW.hold_state = 'NONE' AND NEW.completed_at IS NULL
            AND NEW.cancelled_at IS NULL AND NEW.shipped_at IS NULL AND NEW.custody_state = 'STORE'
            AND NEW.handed_off_at IS NULL AND NEW.handoff_revision = 0
            AND NEW.storage_location_id IS NULL AND NEW.stored_at IS NULL
            AND NEW.storage_revision = 0 AND NEW.handoff_method_override IS NULL;
        END IF;
      ELSE
        allowed := NEW.store_id = OLD.store_id AND NEW.customer_id = OLD.customer_id AND NEW.id = OLD.id
          AND OLD.version = addition.before_version AND NEW.version = addition.after_version
          AND NEW.intake_state = 'CONFIRMED' AND NEW.cancelled_at IS NULL
          AND jsonb_build_array(
            NEW.id, NEW.price_catalog_version_id, NEW.subtotal_won,
            NEW.discount_basis_points, NEW.discount_won, NEW.service_fee_won,
            NEW.total_won, NEW.pricing_complete, NEW.pricing_has_starting_price
          ) = addition.after_price->'intake';
      END IF;
      IF allowed IS NOT TRUE THEN
        RAISE EXCEPTION USING ERRCODE = 'P0232', MESSAGE = 'item addition may only insert planned items and increment charge';
      END IF;
    ELSE
      -- INTAKE_CREATE, UNPOSTED_EDIT and an item write under a group correction keep today's path with no operation row:
      -- a fingerprinted payment refuses (P0221), and so does moving an item into an intake that has one.
      IF EXISTS (
          SELECT 1 FROM native_payment_allocations allocation
          WHERE allocation.store_id = target_store AND allocation.intake_id = target_intake
            AND allocation.price_fingerprint_snapshot IS NOT NULL) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0221', MESSAGE = 'native payment price correction required';
      END IF;
      IF TG_TABLE_NAME = 'laundry_items' AND TG_OP <> 'DELETE' THEN
        IF ROW(NEW.store_id, NEW.intake_id) IS DISTINCT FROM ROW(target_store, target_intake) THEN
          PERFORM id FROM stores WHERE id = NEW.store_id FOR UPDATE;
          PERFORM id FROM laundry_intakes WHERE store_id = NEW.store_id AND id = NEW.intake_id FOR UPDATE;
          IF EXISTS (
              SELECT 1 FROM native_payment_allocations allocation
              WHERE allocation.store_id = NEW.store_id AND allocation.intake_id = NEW.intake_id
                AND allocation.price_fingerprint_snapshot IS NOT NULL) THEN
            RAISE EXCEPTION USING ERRCODE = 'P0221', MESSAGE = 'native payment price correction required';
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'laundry_items' AND TG_OP = 'UPDATE' THEN
    IF EXISTS (SELECT 1 FROM native_item_process_lines p WHERE p.store_id = OLD.store_id AND p.item_id = OLD.id)
      AND ROW(OLD.id, OLD.store_id, OLD.intake_id, OLD.item_seq, OLD.item_name, OLD.catalog_item_id, OLD.catalog_item_name_snapshot,
        OLD.laundry_method_id, OLD.pricing_override_won_snapshot, OLD.pricing_override_source, OLD.base_price_won_snapshot,
        OLD.surcharge_won_snapshot, OLD.list_price_won_snapshot, OLD.discount_won_snapshot, OLD.final_price_won_snapshot,
        OLD.price_status_snapshot, OLD.price_is_starting_snapshot)
      IS DISTINCT FROM ROW(NEW.id, NEW.store_id, NEW.intake_id, NEW.item_seq, NEW.item_name, NEW.catalog_item_id,
        NEW.catalog_item_name_snapshot, NEW.laundry_method_id, NEW.pricing_override_won_snapshot, NEW.pricing_override_source,
        NEW.base_price_won_snapshot, NEW.surcharge_won_snapshot, NEW.list_price_won_snapshot, NEW.discount_won_snapshot,
        NEW.final_price_won_snapshot, NEW.price_status_snapshot, NEW.price_is_starting_snapshot)
      AND (native_process_addition_item_update_allowed(OLD, NEW) OR native_process_price_correction_item_update_allowed(OLD, NEW)) IS NOT TRUE THEN
      RAISE EXCEPTION USING ERRCODE = 'P0253', MESSAGE = 'native process price correction required';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_native_completion_regression() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.work_state='COMPLETED' AND (NEW.work_state<>'COMPLETED' OR NEW.completed_at IS DISTINCT FROM OLD.completed_at)
    AND NOT native_completion_correction_item_update_allowed(OLD,NEW) THEN
    RAISE EXCEPTION USING ERRCODE='P0320',MESSAGE='completion regression requires its exact correction ledger'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.guard_native_handoff_auto_complete_projection() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.work_state<>'COMPLETED' AND NEW.custody_state='CUSTOMER'
    AND NOT coalesce(native_handoff_auto_complete_storage_transition_allowed(OLD,NEW),false) THEN
    RAISE EXCEPTION USING ERRCODE='P0510',MESSAGE='fresh auto-completion requires its exact same-transaction handoff proof';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.guard_native_handoff_auto_completion_history() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP='TRUNCATE' THEN
    IF EXISTS(SELECT 1 FROM item_handoff_events WHERE completion_source='HANDOFF_AUTO_COMPLETE') THEN
      RAISE EXCEPTION USING ERRCODE='P0511',MESSAGE='auto-completion handoff proof is append-only';
    END IF;
    RETURN NULL;
  END IF;
  IF EXISTS(SELECT 1 FROM item_handoff_events e
    WHERE e.store_id=OLD.store_id AND e.completion_status_event_id=OLD.id) THEN
    RAISE EXCEPTION USING ERRCODE='P0511',MESSAGE='auto-completion source event is append-only';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.guard_native_intake_discount_fact() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE header_rate integer;
BEGIN
  SELECT discount_basis_points INTO header_rate FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id;
  IF header_rate IS DISTINCT FROM NEW.discount_basis_points THEN
    RAISE EXCEPTION USING ERRCODE='P0562',MESSAGE='intake discount fact rate differs from the intake';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM status_events event WHERE event.store_id=NEW.store_id AND event.intake_id=NEW.intake_id
      AND event.event_type='INTAKE_CREATED' AND native_product_group_row_is_uncommitted(event.xmin)) THEN
    RAISE EXCEPTION USING ERRCODE='P0562',MESSAGE='intake discount fact requires its intake creation transaction';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_native_intake_item_discount_fact() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent native_intake_discount_facts%ROWTYPE; parent_xmin xid; item laundry_items%ROWTYPE; item_xmin xid;
BEGIN
  SELECT f.* INTO parent FROM native_intake_discount_facts f WHERE f.store_id=NEW.store_id AND f.intake_id=NEW.intake_id;
  SELECT f.xmin INTO parent_xmin FROM native_intake_discount_facts f WHERE f.store_id=NEW.store_id AND f.intake_id=NEW.intake_id;
  SELECT i.* INTO item FROM laundry_items i WHERE i.store_id=NEW.store_id AND i.intake_id=NEW.intake_id AND i.id=NEW.item_id;
  SELECT i.xmin INTO item_xmin FROM laundry_items i WHERE i.store_id=NEW.store_id AND i.intake_id=NEW.intake_id AND i.id=NEW.item_id;
  IF parent.intake_id IS NULL OR parent.discount_kind<>'PERCENT_COUPON' THEN
    RAISE EXCEPTION USING ERRCODE='P0562',MESSAGE='item discount facts exist only for a percent coupon intake';
  END IF;
  IF item.id IS NULL OR NOT native_product_group_row_is_uncommitted(item_xmin)
    OR item.catalog_item_id IS DISTINCT FROM NEW.catalog_item_id
    OR (NEW.coupon_excluded AND COALESCE(item.discount_won_snapshot,0)<>0) THEN
    RAISE EXCEPTION USING ERRCODE='P0562',MESSAGE='item discount fact must describe an item written in this transaction';
  END IF;
  IF NEW.fact_seq<>COALESCE((SELECT max(x.fact_seq) FROM native_intake_item_discount_facts x
      WHERE x.store_id=NEW.store_id AND x.item_id=NEW.item_id),0)+1 THEN
    RAISE EXCEPTION USING ERRCODE='P0562',MESSAGE='item discount fact sequence must be the next one';
  END IF;
  IF NEW.reason IN ('CREATE','OFFLINE_CENTRAL') AND NOT native_product_group_row_is_uncommitted(parent_xmin) THEN
    RAISE EXCEPTION USING ERRCODE='P0562',MESSAGE='creation item discount facts require the intake fact transaction';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_native_item_attribute_events() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP<>'INSERT' OR pg_trigger_depth()<2 THEN RAISE EXCEPTION 'item attribute history is automatic and append only'; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_native_item_attributes() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE entry jsonb; previous jsonb; option native_item_options%ROWTYPE;
BEGIN
  IF TG_OP='INSERT' AND to_regprocedure('public.counter_offline_intake_plan_row(text,jsonb)') IS NOT NULL THEN
    IF public.counter_offline_intake_plan_row('laundry_items',to_jsonb(NEW)) THEN RETURN NEW; END IF;
  END IF;
  IF TG_OP='UPDATE' AND NEW.attribute_snapshot IS NOT DISTINCT FROM OLD.attribute_snapshot
    AND NEW.store_id=OLD.store_id THEN RETURN NEW; END IF;
  IF NEW.attribute_snapshot IS NULL THEN RETURN NEW; END IF;
  IF jsonb_typeof(NEW.attribute_snapshot)<>'array' THEN RAISE EXCEPTION 'item attributes must be an array'; END IF;
  IF jsonb_array_length(NEW.attribute_snapshot)>20 THEN RAISE EXCEPTION 'too many item attributes'; END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(NEW.attribute_snapshot)) <>
    (SELECT count(DISTINCT value->>'optionId') FROM jsonb_array_elements(NEW.attribute_snapshot)) THEN
    RAISE EXCEPTION 'duplicate item attribute';
  END IF;
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  -- Stable lock order also protects direct inserts; API callers hold store first.
  PERFORM id FROM native_item_options WHERE store_id=NEW.store_id AND id IN
    (SELECT (value->>'optionId')::uuid FROM jsonb_array_elements(NEW.attribute_snapshot)) ORDER BY id FOR SHARE;
  FOR entry IN SELECT value FROM jsonb_array_elements(NEW.attribute_snapshot) LOOP
    IF jsonb_typeof(entry)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(entry))<>5
      OR NOT (entry ?& ARRAY['optionId','kind','name','colorHex','optionRevision']) THEN
      RAISE EXCEPTION 'invalid item attribute snapshot';
    END IF;
    IF TG_OP='UPDATE' AND NEW.store_id=OLD.store_id THEN
      SELECT value INTO previous FROM jsonb_array_elements(COALESCE(OLD.attribute_snapshot,'[]'::jsonb))
        WHERE value=entry;
      IF FOUND THEN CONTINUE; END IF;
    END IF;
    SELECT * INTO option FROM native_item_options WHERE store_id=NEW.store_id AND id=(entry->>'optionId')::uuid;
    IF NOT FOUND OR NOT option.is_active OR entry IS DISTINCT FROM jsonb_build_object(
      'optionId',option.id,'kind',option.kind,'name',option.name,'colorHex',option.color_hex,'optionRevision',option.revision) THEN
      RAISE EXCEPTION 'item attribute must match an active option revision';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_native_item_handoff_projection() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  effective_method outbound_handoff_method;
  correction_recorded boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.custody_state <> 'STORE'
      OR NEW.handed_off_at IS NOT NULL
      OR NEW.shipped_at IS NOT NULL
      OR NEW.handoff_revision <> 0 THEN
      RAISE EXCEPTION 'new native laundry item handoff projection must start in store at revision 0';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.custody_state IS NOT DISTINCT FROM OLD.custody_state
    AND NEW.handed_off_at IS NOT DISTINCT FROM OLD.handed_off_at
    AND NEW.shipped_at IS NOT DISTINCT FROM OLD.shipped_at
    AND NEW.handoff_revision = OLD.handoff_revision THEN
    IF OLD.custody_state <> 'STORE'
      AND NEW.handoff_method_override IS DISTINCT FROM OLD.handoff_method_override THEN
      RAISE EXCEPTION 'recorded item handoff method requires a dedicated correction ledger';
    END IF;
    RETURN NEW;
  END IF;

  -- The previous stable app writes only shipped_at and storage columns. Keep
  -- that exact forward-only shape compatible during a rollback, without
  -- inventing a customer/driver recipient or a new native handoff event.
  -- The current app retires the old HTTP write route; this is schema
  -- compatibility, not another native handoff or correction path.
  IF OLD.custody_state = 'STORE'
    AND OLD.shipped_at IS NULL
    AND OLD.handed_off_at IS NULL
    AND NEW.shipped_at IS NOT NULL
    AND NEW.custody_state = OLD.custody_state
    AND NEW.handed_off_at IS NOT DISTINCT FROM OLD.handed_off_at
    AND NEW.handoff_revision = OLD.handoff_revision
    AND NEW.handoff_method_override IS NOT DISTINCT FROM OLD.handoff_method_override THEN
    IF NEW.work_state <> 'COMPLETED'
      OR NEW.completed_at IS NULL
      OR NEW.cancelled_at IS NOT NULL
      OR NEW.storage_location_id IS NOT NULL
      OR NEW.stored_at IS NOT NULL THEN
      RAISE EXCEPTION 'legacy release compatibility requires an active completed unlocated item';
    END IF;
    NEW.custody_state := 'LEGACY_RELEASED_UNKNOWN';
    NEW.handed_off_at := NEW.shipped_at;
    NEW.handoff_revision := OLD.handoff_revision + 1;
    RETURN NEW;
  END IF;

  IF OLD.custody_state = 'CUSTOMER'
    AND NEW.custody_state = 'STORE' THEN
    IF OLD.handed_off_at IS NULL
      OR OLD.shipped_at IS DISTINCT FROM OLD.handed_off_at
      OR OLD.handoff_revision < 1 THEN
      RAISE EXCEPTION 'customer handoff correction requires a consistent recorded handoff';
    END IF;
    IF NEW.handed_off_at IS NOT NULL OR NEW.shipped_at IS NOT NULL THEN
      RAISE EXCEPTION 'customer handoff correction must clear handoff compatibility timestamps';
    END IF;
    IF NEW.handoff_revision <> OLD.handoff_revision + 1 THEN
      RAISE EXCEPTION 'customer handoff correction revision must advance by exactly one';
    END IF;
    IF NEW.storage_location_id IS NOT NULL OR NEW.stored_at IS NOT NULL THEN
      RAISE EXCEPTION 'corrected customer handoff must return to an unlocated store state';
    END IF;
    IF NEW.storage_revision <> OLD.storage_revision + 1 THEN
      RAISE EXCEPTION 'customer handoff correction storage revision must advance by exactly one';
    END IF;
    IF NEW.handoff_method_override IS DISTINCT FROM OLD.handoff_method_override
      OR NEW.handoff_method_override IS DISTINCT FROM 'STORE_PICKUP'::outbound_handoff_method THEN
      RAISE EXCEPTION 'customer handoff correction must preserve concrete store pickup intent';
    END IF;
    IF NEW.work_state <> 'COMPLETED'
      OR NEW.completed_at IS NULL
      OR NEW.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION 'only an active completed customer handoff can be corrected';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM item_handoff_events correction
      WHERE correction.store_id = NEW.store_id
        AND correction.laundry_item_id = NEW.id
        AND correction.action = 'CORRECT_CUSTOMER_HANDOFF_TO_STORE'
        AND correction.from_custody_state = 'CUSTOMER'
        AND correction.to_custody_state = 'STORE'
        AND correction.before_handoff_revision = OLD.handoff_revision
        AND correction.handoff_revision = NEW.handoff_revision
    ) INTO correction_recorded;
    IF NOT correction_recorded THEN
      RAISE EXCEPTION 'customer handoff state regression requires an append-only correction ledger';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.custody_state <> 'STORE'
    OR OLD.handed_off_at IS NOT NULL
    OR OLD.shipped_at IS NOT NULL THEN
    RAISE EXCEPTION 'recorded item handoff requires a dedicated correction ledger';
  END IF;
  IF NEW.custody_state = 'ORDERHUB_DRIVER' THEN
    RAISE EXCEPTION 'OrderHub driver handoff is not activated before a dedicated outbound link model';
  END IF;
  IF NEW.custody_state <> 'CUSTOMER' THEN
    RAISE EXCEPTION 'native item handoff target must be customer';
  END IF;
  IF NEW.handoff_revision <> OLD.handoff_revision + 1 THEN
    RAISE EXCEPTION 'native item handoff revision must advance by exactly one';
  END IF;
  IF NEW.handed_off_at IS NULL
    OR NEW.shipped_at IS DISTINCT FROM NEW.handed_off_at THEN
    RAISE EXCEPTION 'native item handoff time and compatibility shipped_at must agree';
  END IF;
  IF NEW.work_state <> 'COMPLETED'
    OR NEW.completed_at IS NULL
    OR NEW.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'only an active completed item can leave store custody';
  END IF;
  IF NEW.storage_location_id IS NOT NULL OR NEW.stored_at IS NOT NULL THEN
    RAISE EXCEPTION 'handed-off item cannot retain a current storage location';
  END IF;

  SELECT COALESCE(NEW.handoff_method_override, intake.outbound_handoff_method)
  INTO effective_method
  FROM laundry_intakes intake
  WHERE intake.id = NEW.intake_id AND intake.store_id = NEW.store_id;
  IF effective_method IS NULL THEN
    RAISE EXCEPTION 'native item handoff intake projection is missing';
  END IF;
  IF effective_method <> 'STORE_PICKUP' THEN
    RAISE EXCEPTION 'customer handoff requires store pickup intent';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_native_item_option_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF ROW(NEW.id,NEW.store_id,NEW.kind,NEW.created_at) IS DISTINCT FROM ROW(OLD.id,OLD.store_id,OLD.kind,OLD.created_at) THEN
    RAISE EXCEPTION 'item option identity is immutable';
  END IF;
  IF ROW(NEW.name,NEW.normalized_name,NEW.color_hex,NEW.sort_order,NEW.is_active)
    IS DISTINCT FROM ROW(OLD.name,OLD.normalized_name,OLD.color_hex,OLD.sort_order,OLD.is_active) THEN
    NEW.revision:=OLD.revision+1;
    NEW.updated_at:=clock_timestamp();
  ELSE
    NEW.revision:=OLD.revision;
    NEW.updated_at:=OLD.updated_at;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_native_item_payment_timing_snapshot() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.payment_timing_snapshot IS DISTINCT FROM OLD.payment_timing_snapshot THEN
    RAISE EXCEPTION USING ERRCODE = 'P0430', MESSAGE = 'item payment timing snapshot is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_native_item_storage_projection() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE correction_recorded boolean;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.storage_location_id IS NOT NULL OR NEW.storage_revision<>0 OR NEW.stored_at IS NOT NULL THEN RAISE EXCEPTION 'new laundry item storage projection must start empty at revision 0'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.storage_location_id IS NOT DISTINCT FROM OLD.storage_location_id AND NEW.storage_revision=OLD.storage_revision AND NEW.stored_at IS NOT DISTINCT FROM OLD.stored_at THEN RETURN NEW; END IF;
  IF native_handoff_auto_complete_storage_transition_allowed(OLD,NEW) THEN RETURN NEW; END IF;
  IF native_completion_correction_item_update_allowed(OLD,NEW) THEN RETURN NEW; END IF;
  IF NEW.storage_location_id IS NULL AND OLD.storage_location_id IS NULL AND NEW.stored_at IS NULL AND OLD.stored_at IS NULL
    AND OLD.custody_state='CUSTOMER' AND NEW.custody_state='STORE' AND NEW.handoff_revision=OLD.handoff_revision+1 AND NEW.storage_revision=OLD.storage_revision+1 THEN
    SELECT EXISTS(SELECT 1 FROM item_handoff_events correction WHERE correction.store_id=NEW.store_id AND correction.laundry_item_id=NEW.id
      AND correction.action='CORRECT_CUSTOMER_HANDOFF_TO_STORE' AND correction.handoff_revision=NEW.handoff_revision) INTO correction_recorded;
    IF correction_recorded THEN RETURN NEW; END IF;
  END IF;
  IF NEW.storage_revision<>OLD.storage_revision+1 THEN RAISE EXCEPTION 'laundry item storage revision must advance by exactly one'; END IF;
  IF NEW.storage_location_id IS NOT DISTINCT FROM OLD.storage_location_id THEN RAISE EXCEPTION 'laundry item storage revision requires a location transition'; END IF;
  IF NEW.storage_location_id IS NOT NULL AND OLD.stored_at IS NOT NULL AND NEW.stored_at<OLD.stored_at THEN RAISE EXCEPTION 'laundry item stored_at cannot move backwards'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.guard_native_item_work_checklist_completion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.work_state='COMPLETED' AND OLD.work_state IS DISTINCT FROM NEW.work_state THEN
    PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
    IF native_item_work_checklist_pending_count(NEW.store_id,NEW.id)>0 THEN
      RAISE EXCEPTION USING ERRCODE='P0440',MESSAGE='registered process work remains pending';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.guard_native_no_charge_invalidation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF pg_trigger_depth()<2 THEN RAISE EXCEPTION 'no charge invalidation requires a changed operational fact'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.guard_native_payment_against_reflection_hold() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM native_payment_reflection_holds hold
    WHERE hold.store_id = NEW.store_id
      AND hold.payment_operation_key = NEW.operation_key
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0341',
      MESSAGE = 'native payment operation is preserved as a reflection hold';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_native_payment_write_token() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') OR pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'native payment serialization metadata is trigger-owned';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.invalidate_native_no_charge_confirmation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target_store uuid; target_intake uuid;
BEGIN
  target_store:=COALESCE(NEW.store_id,OLD.store_id);
  IF TG_TABLE_NAME='laundry_intakes' THEN target_intake:=COALESCE(NEW.id,OLD.id);
  ELSE target_intake:=COALESCE(NEW.intake_id,OLD.intake_id); END IF;
  INSERT INTO native_no_charge_invalidations(id,store_id)
    SELECT c.id,c.store_id FROM native_no_charge_confirmations c
    WHERE c.store_id=target_store AND c.intake_id=target_intake
      AND NOT EXISTS(SELECT 1 FROM native_no_charge_invalidations gone WHERE gone.id=c.id)
      AND (NOT native_no_charge_is_eligible(target_store,target_intake)
        OR c.price_fingerprint IS DISTINCT FROM native_payment_price_fingerprint(target_store,target_intake))
    ON CONFLICT (id) DO NOTHING;
  RETURN COALESCE(NEW,OLD);
END $$;

CREATE OR REPLACE FUNCTION public.native_completion_correction_item_update_allowed(old_item public.laundry_items, new_item public.laundry_items) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS(SELECT 1 FROM native_completion_corrections p,jsonb_array_elements(p.plan->'returns') r
    WHERE p.store_id=old_item.store_id AND p.intake_id=old_item.intake_id AND p.transaction_id=txid_current() AND r->>'itemId'=old_item.id::text
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.plan->'snapshot'->'items') original WHERE original=to_jsonb(old_item))
      AND to_jsonb(new_item)=to_jsonb(old_item)||jsonb_build_object('work_state',r->>'returnWorkState','completed_at',NULL,
        'storage_location_id',NULL,'stored_at',NULL,'storage_revision',old_item.storage_revision+1,'updated_at',p.recorded_at));
$$;

CREATE OR REPLACE FUNCTION public.native_intake_effective_price_snapshot(target_store uuid, target_intake uuid, additional_cancelled uuid[] DEFAULT '{}'::uuid[], proposals jsonb DEFAULT '[]'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE effective jsonb; parent laundry_intakes%ROWTYPE; items jsonb;
BEGIN
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=target_store AND id=target_intake;
  effective:=native_intake_effective_price_internal(target_store,target_intake,additional_cancelled,proposals);
  SELECT COALESCE(jsonb_agg(native_intake_item_price_line(item)||CASE WHEN component.group_id IS NULL THEN '[]'::jsonb
    ELSE jsonb_build_array(jsonb_build_object('nativeProductGroupPriceVersion',2,'groupId',component.group_id,
      'effectiveGroup',(SELECT value FROM jsonb_array_elements(effective->'groups') WHERE value->>'groupId'=component.group_id::text))) END
    ORDER BY item.id),'[]'::jsonb) INTO items FROM laundry_items item
    LEFT JOIN native_intake_product_group_components component ON component.store_id=item.store_id
      AND component.intake_id=item.intake_id AND component.item_id=item.id
    WHERE item.store_id=target_store AND item.intake_id=target_intake AND item.cancelled_at IS NULL AND NOT(item.id=ANY(additional_cancelled));
  RETURN jsonb_build_object('intake',jsonb_build_array(parent.id,parent.price_catalog_version_id,effective->'subtotalWon',
    parent.discount_basis_points,effective->'discountWon',effective->'serviceFeeWon',effective->'totalWon',
    effective->'pricingComplete',effective->'hasStartingPrice'),'items',items);
END $$;

CREATE OR REPLACE FUNCTION public.native_intake_has_effective_product_groups(target_store uuid, target_intake uuid) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS(SELECT 1 FROM native_intake_product_group_base_snapshots
    WHERE store_id=target_store AND intake_id=target_intake);
$$;

CREATE OR REPLACE FUNCTION public.native_process_price_terms(line public.native_effective_item_process_lines) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT jsonb_build_object('manualPriceWon',line.manual_price_won,'basePriceWon',line.base_price_won,
    'surchargeWon',line.surcharge_won,'listPriceWon',line.list_price_won,'discountBasisPoints',line.discount_basis_points,
    'discountWon',line.discount_won,'finalPriceWon',line.final_price_won,'priceStatus',line.price_status,'isStartingPrice',line.is_starting_price);
$$;

CREATE OR REPLACE FUNCTION public.native_process_item_price_line(item public.laundry_items, planned_lines jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    AS $$
  SELECT jsonb_build_array(item.id,item.item_name,item.catalog_item_id,item.catalog_item_name_snapshot,
    item.laundry_method_id,item.pricing_override_won_snapshot,item.pricing_override_source,
    item.base_price_won_snapshot,item.surcharge_won_snapshot,item.list_price_won_snapshot,
    item.discount_won_snapshot,item.final_price_won_snapshot,item.price_status_snapshot,item.price_is_starting_snapshot)
    || CASE WHEN original.details IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(
      jsonb_build_object('nativeProcessVersion',1,'lines',original.details)) END
    || CASE WHEN NOT effective.corrected THEN '[]'::jsonb ELSE jsonb_build_array(
      jsonb_build_object('nativeProcessPriceVersion',1,'lines',effective.details)) END
  FROM (SELECT jsonb_agg(jsonb_build_array(p.id,p.line_seq,p.role,p.client_line_id,p.label,
    p.catalog_item_id,p.catalog_item_name,p.catalog_version_id,p.catalog_revision,
    p.laundry_method_id,p.laundry_method_name,p.method_revision,p.method_pricing_mode,
    p.manual_price_won,p.base_price_won,p.surcharge_won,p.list_price_won,p.discount_basis_points,
    p.discount_won,p.final_price_won,p.price_status,p.is_starting_price) ORDER BY p.line_seq,p.id) AS details
    FROM native_item_process_lines p WHERE p.store_id=item.store_id AND p.intake_id=item.intake_id AND p.item_id=item.id) original,
  (SELECT COALESCE(bool_or(p.override_id IS NOT NULL OR proposal.value IS NOT NULL),false) AS corrected,
    jsonb_agg(jsonb_build_array(p.id,p.price_revision+CASE WHEN proposal.value IS NULL THEN 0 ELSE 1 END,
      COALESCE(proposal.value->'after',native_process_price_terms(p))) ORDER BY p.line_seq,p.id) AS details
    FROM native_effective_item_process_lines p LEFT JOIN LATERAL (
      SELECT value FROM jsonb_array_elements(planned_lines) WHERE value->>'processLineId'=p.id::text
    ) proposal ON true
    WHERE p.store_id=item.store_id AND p.intake_id=item.intake_id AND p.item_id=item.id) effective;
$$;

CREATE OR REPLACE FUNCTION public.native_intake_item_price_line(item public.laundry_items) RETURNS jsonb
    LANGUAGE sql STABLE
    AS $$ SELECT native_process_item_price_line(item,'[]'::jsonb); $$;

CREATE OR REPLACE FUNCTION public.native_intake_price_snapshot_before_046(target_store uuid, target_intake uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    AS $$
  SELECT jsonb_build_object('intake',jsonb_build_array(i.id,i.price_catalog_version_id,i.subtotal_won,
    i.discount_basis_points,i.discount_won,i.service_fee_won,i.total_won,i.pricing_complete,i.pricing_has_starting_price),
    'items',COALESCE((SELECT jsonb_agg(native_intake_item_price_line(item) ORDER BY item.id)
      FROM laundry_items item WHERE item.store_id=i.store_id AND item.intake_id=i.id AND item.cancelled_at IS NULL),'[]'::jsonb))
  FROM laundry_intakes i WHERE i.store_id=target_store AND i.id=target_intake;
$$;

CREATE OR REPLACE FUNCTION public.native_intake_price_snapshot(target_store uuid, target_intake uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    AS $$
  SELECT CASE WHEN native_intake_has_effective_product_groups(target_store,target_intake)
    THEN native_intake_effective_price_snapshot(target_store,target_intake)
    ELSE native_intake_price_snapshot_before_046(target_store,target_intake) END;
$$;

CREATE OR REPLACE FUNCTION public.native_intake_snapshot_fingerprint(snapshot jsonb) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT encode(sha256(convert_to(snapshot::text,'UTF8')),'hex');
$$;

CREATE OR REPLACE FUNCTION public.native_payment_price_fingerprint(target_store uuid, target_intake uuid) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  SELECT native_intake_snapshot_fingerprint(native_intake_price_snapshot(target_store,target_intake));
$$;

CREATE OR REPLACE FUNCTION public.native_group_base_snapshot_prepare() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE component native_intake_product_group_components%ROWTYPE; process native_item_process_lines%ROWTYPE;
BEGIN
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO component FROM native_intake_product_group_components WHERE store_id=NEW.store_id
    AND intake_id=NEW.intake_id AND group_id=NEW.group_id AND component_key=NEW.component_key;
  SELECT * INTO process FROM native_item_process_lines WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id
    AND item_id=NEW.item_id AND id=NEW.base_process_line_id;
  IF component.item_id IS DISTINCT FROM NEW.item_id OR process.id IS NULL OR process.role<>'BASE' OR process.line_seq<>1
    OR process.catalog_item_id IS DISTINCT FROM component.catalog_item_id
    OR process.laundry_method_id IS DISTINCT FROM component.default_laundry_method_id
    OR process.list_price_won IS DISTINCT FROM (CASE NEW.decision_kind
      WHEN 'CONFIRMED_AMOUNT' THEN NEW.amount_won WHEN 'CONFIRMED_ZERO' THEN 0 ELSE NULL END) THEN
    RAISE EXCEPTION USING ERRCODE='P0460',MESSAGE='standalone base snapshot must bind exact original component process';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.native_group_current_decision(target_store uuid, target_intake uuid, target_group uuid, kind text, target text, original jsonb, proposals jsonb DEFAULT '[]'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE current_decision jsonb; proposal jsonb;
BEGIN
  SELECT after_decision INTO current_decision FROM native_intake_product_group_price_overrides
    WHERE store_id=target_store AND intake_id=target_intake AND group_id=target_group
      AND target_kind=kind AND target_key=target ORDER BY price_revision DESC LIMIT 1;
  current_decision:=COALESCE(current_decision,original);
  SELECT value->'after' INTO proposal FROM jsonb_array_elements(proposals)
    WHERE value->>'groupId'=target_group::text AND value->>'targetKind'=kind AND value->>'targetKey'=target;
  RETURN COALESCE(proposal,current_decision);
END $$;

CREATE OR REPLACE FUNCTION public.native_group_effective_line(line_key text, kind text, group_id uuid, item_id uuid, process_id uuid, label text, decision jsonb, discount_bps integer) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    AS $$
DECLARE amount bigint; discount bigint;
BEGIN
  PERFORM native_group_price_decision(decision->>'decisionKind',(decision->>'amountWon')::integer,
    decision->>'zeroReason',(decision->>'startingReferenceAmountWon')::integer,decision->>'startingReferenceLabel',
    (decision->>'priceRevision')::bigint,decision->>'basisFingerprint');
  IF discount_bps IS NULL OR discount_bps NOT BETWEEN 0 AND 10000 THEN
    RAISE EXCEPTION USING ERRCODE='P0460',MESSAGE='group discount snapshot invalid'; END IF;
  amount:=CASE decision->>'decisionKind' WHEN 'CONFIRMED_AMOUNT' THEN (decision->>'amountWon')::bigint
    WHEN 'CONFIRMED_ZERO' THEN 0 ELSE NULL END;
  discount:=price_line_discount(amount,discount_bps)::bigint;
  RETURN jsonb_build_object('key',line_key,'kind',kind,'groupId',group_id,'itemId',item_id,'processLineId',process_id,
    'label',label,'decisionKind',decision->'decisionKind','listPriceWon',amount,'discountWon',discount,
    'finalPriceWon',amount-discount,'zeroReason',decision->'zeroReason','isStartingPrice',false,
    'priceRevision',decision->'priceRevision','basisFingerprint',decision->'basisFingerprint',
    'startingReferenceAmountWon',decision->'startingReferenceAmountWon','startingReferenceLabel',decision->'startingReferenceLabel');
END $$;

CREATE OR REPLACE FUNCTION public.valid_counter_intake_delivery_plan(plan jsonb, ready_date date) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
    AS $_$
DECLARE
  days smallint[];
  calculated date;
  day_offset integer;
BEGIN
  IF plan IS NULL THEN RETURN true; END IF;
  IF jsonb_typeof(plan) IS DISTINCT FROM 'object'
    OR ARRAY(SELECT key FROM jsonb_object_keys(plan) AS key ORDER BY key)
      <> ARRAY['plannedDate', 'readyDate', 'schemaVersion', 'weekdays']
    OR plan->'schemaVersion' IS DISTINCT FROM '1'::jsonb THEN RETURN false; END IF;
  IF plan->'readyDate' <> 'null'::jsonb AND (
    jsonb_typeof(plan->'readyDate') <> 'string' OR plan->>'readyDate' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    OR to_char((plan->>'readyDate')::date, 'YYYY-MM-DD') <> plan->>'readyDate'
  ) THEN RETURN false; END IF;
  IF (plan->>'readyDate')::date IS DISTINCT FROM ready_date THEN RETURN false; END IF;
  IF plan->'weekdays' <> 'null'::jsonb THEN
    IF jsonb_typeof(plan->'weekdays') <> 'array'
      OR jsonb_array_length(plan->'weekdays') NOT BETWEEN 1 AND 7 THEN RETURN false; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(plan->'weekdays') AS value
      WHERE jsonb_typeof(value) <> 'number' OR value::text !~ '^[0-6]$') THEN RETURN false; END IF;
    SELECT array_agg(value::smallint ORDER BY ordinal) INTO days
      FROM jsonb_array_elements_text(plan->'weekdays') WITH ORDINALITY AS day(value, ordinal);
    IF NOT valid_counter_delivery_weekdays(days) THEN RETURN false; END IF;
  END IF;
  IF days IS NOT NULL AND ready_date IS NOT NULL THEN
    FOR day_offset IN 0..6 LOOP
      IF extract(dow FROM ready_date + day_offset)::smallint = ANY(days) THEN
        calculated := ready_date + day_offset;
        EXIT;
      END IF;
    END LOOP;
  END IF;
  IF calculated IS NULL THEN RETURN plan->'plannedDate' = 'null'::jsonb; END IF;
  RETURN jsonb_typeof(plan->'plannedDate') = 'string'
    AND plan->>'plannedDate' = to_char(calculated, 'YYYY-MM-DD')
    AND plan->>'plannedDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$_$;

CREATE OR REPLACE FUNCTION public.native_group_price_correction_intake_update_allowed(old_intake public.laundry_intakes, new_intake public.laundry_intakes) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS(SELECT 1 FROM native_intake_product_group_price_corrections p WHERE p.store_id=old_intake.store_id
    AND p.intake_id=old_intake.id AND p.transaction_id=txid_current() AND to_jsonb(old_intake)=p.before_intake
    AND to_jsonb(new_intake)=p.before_intake||jsonb_build_object('subtotal_won',p.after_price->'intake'->2,
      'discount_won',p.after_price->'intake'->4,'service_fee_won',p.after_price->'intake'->5,'total_won',p.after_price->'intake'->6,
      'pricing_complete',p.after_price->'intake'->7,'pricing_has_starting_price',p.after_price->'intake'->8,
      'version',p.after_version,'updated_at',p.recorded_at));
$$;

CREATE OR REPLACE FUNCTION public.native_group_price_correction_plan(target_store uuid, target_intake uuid, target_group uuid, changes jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; effective jsonb; change jsonb; current_line jsonb;
  before_decision jsonb; after_decision jsonb; planned jsonb:='[]'; target_item uuid; revision bigint; fingerprint text;
BEGIN
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=target_store AND id=target_intake;
  IF NOT FOUND OR parent.intake_state<>'CONFIRMED' OR parent.cancelled_at IS NOT NULL
    OR NOT native_intake_has_effective_product_groups(target_store,target_intake)
    OR jsonb_typeof(changes) IS DISTINCT FROM 'array' OR jsonb_array_length(changes) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group correction target or changes invalid'; END IF;
  effective:=native_intake_effective_price(target_store,target_intake);
  IF (SELECT count(DISTINCT (value->>'targetKind',value->>'targetKey')) FROM jsonb_array_elements(changes))<>jsonb_array_length(changes) THEN
    RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='duplicate group correction targets'; END IF;
  FOR change IN SELECT value FROM jsonb_array_elements(changes) ORDER BY value->>'targetKind',value->>'targetKey' LOOP
    IF jsonb_typeof(change) IS DISTINCT FROM 'object' OR change-ARRAY['targetKind','targetKey','decisionKind','amountWon',
      'zeroReason','startingReferenceAmountWon','startingReferenceLabel']<>'{}'::jsonb THEN
      RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group correction fields invalid'; END IF;
    current_line:=NULL; target_item:=NULL;
    IF change->>'targetKind'='GROUP_BASE' AND change->>'targetKey'='GROUP' THEN
      SELECT value INTO current_line FROM jsonb_array_elements(effective->'lines')
        WHERE value->>'groupId'=target_group::text AND value->>'kind'='GROUP_BASE';
    ELSIF change->>'targetKind'='STANDALONE_BASE' THEN
      SELECT item_id INTO target_item FROM native_intake_product_group_components WHERE store_id=target_store
        AND intake_id=target_intake AND group_id=target_group AND component_key=change->>'targetKey';
      SELECT value INTO current_line FROM jsonb_array_elements(effective->'lines')
        WHERE value->>'groupId'=target_group::text AND value->>'kind'='STANDALONE_BASE' AND value->>'itemId'=target_item::text;
    END IF;
    IF current_line IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group correction requires a currently chargeable base line'; END IF;
    before_decision:=native_group_price_decision(current_line->>'decisionKind',
      CASE WHEN current_line->>'decisionKind'='CONFIRMED_AMOUNT' THEN (current_line->>'listPriceWon')::integer ELSE NULL END,
      current_line->>'zeroReason',(current_line->>'startingReferenceAmountWon')::integer,current_line->>'startingReferenceLabel',
      (current_line->>'priceRevision')::bigint,current_line->>'basisFingerprint');
    revision:=(before_decision->>'priceRevision')::bigint+1;
    fingerprint:=native_intake_snapshot_fingerprint(jsonb_build_object('version',2,'storeId',target_store,
      'intakeId',target_intake,'groupId',target_group,'revision',revision,'change',jsonb_build_object(
        'targetKind',change->'targetKind','targetKey',change->'targetKey','decisionKind',change->'decisionKind',
        'amountWon',change->'amountWon','zeroReason',change->'zeroReason',
        'startingReferenceAmountWon',change->'startingReferenceAmountWon','startingReferenceLabel',change->'startingReferenceLabel')));
    after_decision:=native_group_price_decision(change->>'decisionKind',(change->>'amountWon')::integer,
      change->>'zeroReason',(change->>'startingReferenceAmountWon')::integer,change->>'startingReferenceLabel',revision,fingerprint);
    IF before_decision-ARRAY['priceRevision','basisFingerprint']=after_decision-ARRAY['priceRevision','basisFingerprint'] THEN
      RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group correction must change a price decision'; END IF;
    planned:=planned||jsonb_build_array(jsonb_build_object('groupId',target_group,'targetKind',change->'targetKind',
      'targetKey',change->'targetKey','before',before_decision,'after',after_decision));
  END LOOP;
  RETURN jsonb_build_object('beforePrice',native_intake_price_snapshot(target_store,target_intake),
    'afterPrice',native_intake_effective_price_snapshot(target_store,target_intake,'{}',planned),
    'beforeIntake',to_jsonb(parent),'lines',planned);
END $$;

CREATE OR REPLACE FUNCTION public.native_group_price_decision(kind text, amount integer, zero_reason text, reference_amount integer, reference_label text, revision bigint, fingerprint text) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    AS $_$
BEGIN
  IF kind NOT IN ('CONFIRMED_AMOUNT','CONFIRMED_ZERO','UNDECIDED') OR kind IS NULL
    OR revision IS NULL OR revision NOT BETWEEN 1 AND 9007199254740991
    OR fingerprint IS NULL OR fingerprint !~ '^[a-f0-9]{64}$'
    OR (CASE kind WHEN 'CONFIRMED_AMOUNT' THEN amount IS NULL OR amount NOT BETWEEN 1 AND 10000000
        OR zero_reason IS NOT NULL OR reference_amount IS NOT NULL OR reference_label IS NOT NULL
      WHEN 'CONFIRMED_ZERO' THEN amount IS NOT NULL OR zero_reason IS NULL OR zero_reason<>btrim(zero_reason)
        OR length(zero_reason) NOT BETWEEN 1 AND 500 OR reference_amount IS NOT NULL OR reference_label IS NOT NULL
      ELSE amount IS NOT NULL OR zero_reason IS NOT NULL
        OR (reference_amount IS NULL)<>(reference_label IS NULL)
        OR reference_amount NOT BETWEEN 1 AND 10000000 OR reference_label<>btrim(reference_label)
        OR length(reference_label) NOT BETWEEN 1 AND 200 END) THEN
    RAISE EXCEPTION USING ERRCODE='P0460',MESSAGE='group price decision invalid';
  END IF;
  RETURN jsonb_build_object('decisionKind',kind,'amountWon',amount,'zeroReason',zero_reason,
    'startingReferenceAmountWon',reference_amount,'startingReferenceLabel',reference_label,
    'priceRevision',revision,'basisFingerprint',fingerprint);
END $_$;

CREATE OR REPLACE FUNCTION public.native_group_reprice_existing_snapshot(target_store uuid, target_intake uuid, snapshot jsonb, effective jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    AS $$
  SELECT jsonb_build_object('intake',jsonb_build_array(snapshot->'intake'->0,snapshot->'intake'->1,effective->'subtotalWon',
    snapshot->'intake'->3,effective->'discountWon',effective->'serviceFeeWon',effective->'totalWon',effective->'pricingComplete',effective->'hasStartingPrice'),
    'items',COALESCE((SELECT jsonb_agg(item.value||CASE WHEN component.group_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(
      jsonb_build_object('nativeProductGroupPriceVersion',2,'groupId',component.group_id,
        'effectiveGroup',(SELECT value FROM jsonb_array_elements(effective->'groups') WHERE value->>'groupId'=component.group_id::text))) END
      ORDER BY item.value->>0)
      FROM jsonb_array_elements(snapshot->'items') item(value)
      LEFT JOIN native_intake_product_group_components component ON component.store_id=target_store
        AND component.intake_id=target_intake AND component.item_id=(item.value->>0)::uuid),'[]'::jsonb));
$$;

CREATE OR REPLACE FUNCTION public.native_handoff_auto_complete_storage_transition_allowed(old_item public.laundry_items, new_item public.laundry_items) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT old_item.work_state IN ('READY','IN_PROCESS') AND old_item.completed_at IS NULL
    AND old_item.custody_state='STORE' AND old_item.handoff_revision=0
    AND old_item.storage_location_id IS NULL AND old_item.stored_at IS NULL AND old_item.storage_revision=0
    AND new_item.work_state='COMPLETED' AND new_item.completed_at=new_item.handed_off_at
    AND new_item.custody_state='CUSTOMER' AND new_item.handoff_revision=1 AND new_item.storage_revision=1
    AND new_item.storage_location_id IS NULL AND new_item.stored_at IS NULL
    AND new_item.shipped_at=new_item.handed_off_at
    AND EXISTS(SELECT 1 FROM item_handoff_events e
      WHERE e.store_id=new_item.store_id AND e.intake_id=new_item.intake_id AND e.laundry_item_id=new_item.id
        AND e.completion_source='HANDOFF_AUTO_COMPLETE' AND e.auto_complete_transaction_id=txid_current()
        AND e.storage_revision_before=0 AND e.before_handoff_revision=0 AND e.handoff_revision=1
        AND e.item_updated_at_before=old_item.updated_at AND e.occurred_at=new_item.handed_off_at)
$$;

CREATE OR REPLACE FUNCTION public.native_intake_addition_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'item addition audit is append only'; END; $$;

CREATE OR REPLACE FUNCTION public.native_intake_addition_item_snapshot(item public.laundry_items) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT jsonb_build_object('id',item.id,'item_seq',item.item_seq,'item_name',item.item_name,
    'treatment',item.treatment,'color_or_features',item.color_or_features,
    'catalog_item_id',item.catalog_item_id,'catalog_item_name_snapshot',item.catalog_item_name_snapshot,
    'laundry_method_id',item.laundry_method_id,'pricing_override_won_snapshot',item.pricing_override_won_snapshot,
    'pricing_override_source',item.pricing_override_source,'base_price_won_snapshot',item.base_price_won_snapshot,
    'surcharge_won_snapshot',item.surcharge_won_snapshot,'list_price_won_snapshot',item.list_price_won_snapshot,
    'discount_won_snapshot',item.discount_won_snapshot,'final_price_won_snapshot',item.final_price_won_snapshot,
    'price_status_snapshot',item.price_status_snapshot,'price_is_starting_snapshot',item.price_is_starting_snapshot)
    || CASE WHEN item.payment_timing_snapshot IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('payment_timing_snapshot',item.payment_timing_snapshot) END
    || CASE WHEN item.attribute_snapshot IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('attribute_snapshot',item.attribute_snapshot) END;
$$;

CREATE OR REPLACE FUNCTION public.native_intake_price_history_is_current(target_store uuid, target_intake uuid, old_fingerprint text, old_total bigint) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  WITH RECURSIVE edges AS (
    SELECT before_version, after_version, before_price, after_price
    FROM native_intake_item_additions
    WHERE store_id = target_store AND intake_id = target_intake
    UNION ALL
    SELECT before_version, after_version, before_price, after_price
    FROM native_intake_process_price_corrections
    WHERE store_id = target_store AND intake_id = target_intake
    UNION ALL
    SELECT before_version, after_version, before_price, after_price
    FROM native_intake_process_additions
    WHERE store_id = target_store AND intake_id = target_intake
    UNION ALL
    SELECT before_version, after_version, before_price, after_price
    FROM native_intake_cancellations
    WHERE store_id = target_store AND intake_id = target_intake
    UNION ALL
    SELECT before_version, after_version, before_price, after_price
    FROM native_legacy_item_price_corrections
    WHERE store_id = target_store AND intake_id = target_intake
    UNION ALL
    SELECT before_version, after_version, before_price, after_price
    FROM native_intake_product_group_price_corrections
    WHERE store_id = target_store AND intake_id = target_intake
  ), current_price AS (
    SELECT native_intake_price_snapshot(target_store, target_intake) AS snapshot, version
    FROM laundry_intakes
    WHERE store_id = target_store AND id = target_intake
  ), chain AS (
    SELECT snapshot, version + 1 AS ceiling FROM current_price
    UNION ALL
    SELECT edge.before_price, edge.after_version
    FROM edges edge
    JOIN chain next
      ON edge.after_price = next.snapshot AND edge.after_version < next.ceiling
  )
  SELECT COALESCE((
    SELECT (snapshot->'intake'->>6)::bigint = old_total
      AND (old_fingerprint IS NULL
        OR native_intake_snapshot_fingerprint(snapshot) = old_fingerprint)
    FROM current_price
  ), false)
  OR (
    old_fingerprint IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM chain
      WHERE (snapshot->'intake'->>6)::bigint = old_total
        AND native_intake_snapshot_fingerprint(snapshot) = old_fingerprint
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.native_intake_addition_price_is_current(target_store uuid, target_intake uuid, old_fingerprint text, old_total bigint) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$ SELECT native_intake_price_history_is_current(target_store,target_intake,old_fingerprint,old_total); $$;

CREATE OR REPLACE FUNCTION public.native_intake_cancellation_intake_update_allowed(old_intake public.laundry_intakes, new_intake public.laundry_intakes) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS(SELECT 1 FROM native_intake_cancellations p WHERE p.store_id=old_intake.store_id AND p.intake_id=old_intake.id
    AND p.transaction_id=txid_current() AND to_jsonb(old_intake)=p.before_intake
    AND to_jsonb(new_intake)=p.before_intake||jsonb_build_object(
      'subtotal_won',p.after_price->'intake'->2,'discount_won',p.after_price->'intake'->4,
      'service_fee_won',p.after_price->'intake'->5,'total_won',p.after_price->'intake'->6,
      'pricing_complete',p.after_price->'intake'->7,'pricing_has_starting_price',p.after_price->'intake'->8,
      'intake_state',CASE WHEN jsonb_array_length(p.after_price->'items')=0 THEN 'CANCELLED' ELSE 'CONFIRMED' END,
      'cancelled_at',CASE WHEN jsonb_array_length(p.after_price->'items')=0 THEN p.recorded_at ELSE NULL END,
      'version',p.after_version,'updated_at',p.recorded_at));
$$;

CREATE OR REPLACE FUNCTION public.native_intake_cancellation_item_update_allowed(old_item public.laundry_items, new_item public.laundry_items) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS(SELECT 1 FROM native_intake_cancellations p WHERE p.store_id=old_item.store_id AND p.intake_id=old_item.intake_id
    AND p.transaction_id=txid_current() AND old_item.id=ANY(p.selected_item_ids)
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.before_items) original WHERE original=to_jsonb(old_item))
    AND to_jsonb(new_item)=to_jsonb(old_item)||jsonb_build_object('cancelled_at',p.recorded_at,'updated_at',p.recorded_at));
$$;

CREATE OR REPLACE FUNCTION public.native_intake_cancellation_plan(target_store uuid, target_intake uuid, selected uuid[]) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE plan jsonb;
BEGIN
  -- Reuse all exact target, custody and pre-work checks from 030.
  plan:=native_intake_cancellation_plan_before_046(target_store,target_intake,selected);
  IF NOT native_intake_has_effective_product_groups(target_store,target_intake) THEN RETURN plan; END IF;
  RETURN plan||jsonb_build_object('beforePrice',native_intake_price_snapshot(target_store,target_intake),
    'afterPrice',native_intake_effective_price_snapshot(target_store,target_intake,selected));
END $$;

CREATE OR REPLACE FUNCTION public.native_intake_cancellation_plan_before_046(target_store uuid, target_intake uuid, selected uuid[]) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; ids uuid[]; n integer; remaining integer;
  subtotal bigint; discount bigint; fee bigint; complete boolean; starting boolean;
  before_price jsonb; after_price jsonb; before_items jsonb; before_tags jsonb;
BEGIN
  SELECT array_agg(DISTINCT value ORDER BY value) INTO ids FROM unnest(selected) value WHERE value IS NOT NULL;
  IF cardinality(selected) IS NULL OR cardinality(selected) NOT BETWEEN 1 AND 200
    OR cardinality(ids) IS DISTINCT FROM cardinality(selected) THEN
    RAISE EXCEPTION USING ERRCODE='P0300',MESSAGE='cancellation selection must be unique and nonempty'; END IF;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=target_store AND id=target_intake;
  IF parent.id IS NULL OR parent.intake_state<>'CONFIRMED' OR parent.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='P0300',MESSAGE='cancellation requires a confirmed intake'; END IF;
  SELECT count(*)::integer INTO n FROM laundry_items WHERE store_id=target_store AND intake_id=target_intake AND id=ANY(ids)
    AND cancelled_at IS NULL AND work_state IN ('NOT_INSPECTED','READY') AND custody_state='STORE'
    AND completed_at IS NULL AND storage_location_id IS NULL AND stored_at IS NULL AND shipped_at IS NULL AND handed_off_at IS NULL;
  IF n<>cardinality(ids) THEN RAISE EXCEPTION USING ERRCODE='P0300',MESSAGE='only selected pre-work store-held items may be cancelled'; END IF;
  SELECT count(*)::integer,COALESCE(sum(list_price_won_snapshot),0),COALESCE(sum(discount_won_snapshot),0),
    COALESCE(bool_and(list_price_won_snapshot IS NOT NULL),true),COALESCE(bool_or(price_is_starting_snapshot),false)
    INTO remaining,subtotal,discount,complete,starting FROM laundry_items
    WHERE store_id=target_store AND intake_id=target_intake AND cancelled_at IS NULL AND NOT(id=ANY(ids));
  fee:=CASE WHEN remaining=0 THEN 0 ELSE parent.service_fee_won END;
  before_price:=native_intake_price_snapshot(target_store,target_intake);
  SELECT jsonb_build_object('intake',jsonb_build_array(parent.id,parent.price_catalog_version_id,subtotal,
    parent.discount_basis_points,discount,fee,subtotal-discount+fee,complete,starting),
    'items',COALESCE(jsonb_agg(native_intake_item_price_line(item) ORDER BY item.id),'[]'::jsonb)) INTO after_price
    FROM laundry_items item WHERE item.store_id=target_store AND item.intake_id=target_intake AND item.cancelled_at IS NULL AND NOT(item.id=ANY(ids));
  SELECT COALESCE(jsonb_agg(to_jsonb(item) ORDER BY item.id),'[]'::jsonb) INTO before_items
    FROM laundry_items item WHERE item.store_id=target_store AND item.intake_id=target_intake;
  SELECT COALESCE(jsonb_agg(to_jsonb(tag) ORDER BY tag.id),'[]'::jsonb) INTO before_tags FROM tag_assignments tag
    JOIN laundry_items item ON item.store_id=tag.store_id AND item.id=tag.laundry_item_id
    WHERE item.store_id=target_store AND item.intake_id=target_intake;
  RETURN jsonb_build_object('beforePrice',before_price,'afterPrice',after_price,'beforeIntake',to_jsonb(parent),
    'beforeItems',before_items,'beforeTags',before_tags,'selectedItemIds',to_jsonb(ids));
END $$;

CREATE OR REPLACE FUNCTION public.native_intake_discount_fact_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE='P0561',MESSAGE='intake discount facts are append-only';
END;
$$;

CREATE OR REPLACE FUNCTION public.native_intake_effective_price_internal(target_store uuid, target_intake uuid, additional_cancelled uuid[], proposals jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; g native_intake_product_groups%ROWTYPE; c record; p record;
  decision jsonb; line jsonb; proposal jsonb; lines jsonb:='[]'; groups jsonb:='[]'; group_lines jsonb;
  cancelled uuid[]; active_count integer; cancelled_included integer; subtotal bigint; discount bigint;
  confirmed bigint; unknown_count integer; starting boolean; fee bigint; binding_count integer; group_count integer;
BEGIN
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=target_store AND id=target_intake;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0460',MESSAGE='effective price intake not found'; END IF;
  IF additional_cancelled IS NULL OR array_position(additional_cancelled,NULL) IS NOT NULL
    OR EXISTS(SELECT 1 FROM unnest(additional_cancelled) AS selected(item_id) WHERE NOT EXISTS(SELECT 1 FROM laundry_items item
      WHERE item.store_id=target_store AND item.intake_id=target_intake AND item.id=selected.item_id)) THEN
    RAISE EXCEPTION USING ERRCODE='P0460',MESSAGE='effective price cancellation ownership invalid'; END IF;
  SELECT COALESCE(array_agg(id ORDER BY id),'{}'::uuid[]) INTO cancelled FROM laundry_items
    WHERE store_id=target_store AND intake_id=target_intake AND (cancelled_at IS NOT NULL OR id=ANY(additional_cancelled));
  SELECT count(*) INTO active_count FROM laundry_items WHERE store_id=target_store AND intake_id=target_intake AND NOT(id=ANY(cancelled));
  FOR g IN SELECT * FROM native_intake_product_groups WHERE store_id=target_store AND intake_id=target_intake ORDER BY group_sequence,id LOOP
    SELECT count(*),count(b.component_key) INTO group_count,binding_count FROM native_intake_product_group_components component
      LEFT JOIN native_intake_product_group_base_snapshots b ON b.store_id=component.store_id AND b.intake_id=component.intake_id
        AND b.group_id=component.group_id AND b.component_key=component.component_key AND b.item_id=component.item_id
      WHERE component.store_id=target_store AND component.intake_id=target_intake AND component.group_id=g.id;
    IF group_count<>g.component_count OR binding_count<>group_count THEN
      RAISE EXCEPTION USING ERRCODE='P0460',MESSAGE='effective group requires every exact base snapshot binding'; END IF;
    SELECT count(*) INTO cancelled_included FROM native_intake_product_group_components
      WHERE store_id=target_store AND intake_id=target_intake AND group_id=g.id
        AND price_decision_kind='INCLUDED_IN_GROUP' AND item_id=ANY(cancelled);
    group_lines:='[]';
    IF g.has_group_charge AND cancelled_included=0 THEN
      SELECT native_group_price_decision(decision_kind,amount_won,zero_reason,starting_reference_amount_won,
        starting_reference_label,price_revision,price_fingerprint) INTO decision FROM native_intake_product_group_charges
        WHERE store_id=target_store AND intake_id=target_intake AND group_id=g.id;
      IF decision IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0460',MESSAGE='effective group charge missing'; END IF;
      decision:=native_group_current_decision(target_store,target_intake,g.id,'GROUP_BASE','GROUP',decision,proposals);
      line:=native_group_effective_line('group:'||g.id,'GROUP_BASE',g.id,NULL,NULL,g.template_name,decision,parent.discount_basis_points);
      group_lines:=group_lines||jsonb_build_array(line);
    END IF;
    FOR c IN SELECT component.*,b.label AS standalone_label,b.decision_kind AS standalone_kind,b.amount_won AS standalone_amount,
      b.zero_reason AS standalone_zero_reason,b.starting_reference_amount_won AS standalone_reference_amount,
      b.starting_reference_label AS standalone_reference_label,b.price_revision AS standalone_revision,
      b.price_fingerprint AS standalone_fingerprint,b.base_process_line_id,base.discount_basis_points AS standalone_discount_basis_points
      FROM native_intake_product_group_components component JOIN native_intake_product_group_base_snapshots b
        ON b.store_id=component.store_id AND b.intake_id=component.intake_id AND b.group_id=component.group_id
          AND b.component_key=component.component_key AND b.item_id=component.item_id
      JOIN native_item_process_lines base ON base.store_id=b.store_id AND base.intake_id=b.intake_id
        AND base.item_id=b.item_id AND base.id=b.base_process_line_id
      WHERE component.store_id=target_store AND component.intake_id=target_intake AND component.group_id=g.id
        AND NOT(component.item_id=ANY(cancelled)) ORDER BY component.component_sequence LOOP
      IF c.price_decision_kind='INCLUDED_IN_GROUP' AND cancelled_included=0 THEN CONTINUE; END IF;
      IF c.price_decision_kind='INCLUDED_IN_GROUP' THEN
        decision:=native_group_price_decision(c.standalone_kind,c.standalone_amount,c.standalone_zero_reason,
          c.standalone_reference_amount,c.standalone_reference_label,c.standalone_revision,c.standalone_fingerprint);
      ELSE
        decision:=native_group_price_decision(c.price_decision_kind,c.amount_won,c.zero_reason,
          c.starting_reference_amount_won,c.starting_reference_label,c.price_revision,c.price_fingerprint);
      END IF;
      decision:=native_group_current_decision(target_store,target_intake,g.id,'STANDALONE_BASE',c.component_key,decision,proposals);
      line:=native_group_effective_line('component:'||g.id||':'||c.component_key,'STANDALONE_BASE',g.id,c.item_id,
        c.base_process_line_id,c.item_name,decision,c.standalone_discount_basis_points);
      group_lines:=group_lines||jsonb_build_array(line);
    END LOOP;
    lines:=lines||group_lines;
    groups:=groups||jsonb_build_array(jsonb_build_object('groupId',g.id,'label',g.template_name,'templateFingerprint',g.template_fingerprint,
      'componentItemIds',(SELECT jsonb_agg(component.item_id ORDER BY component.component_sequence)
        FROM native_intake_product_group_components component WHERE component.store_id=target_store AND component.intake_id=target_intake AND component.group_id=g.id),
      'activeItemIds',(SELECT COALESCE(jsonb_agg(component.item_id ORDER BY component.component_sequence),'[]'::jsonb)
        FROM native_intake_product_group_components component WHERE component.store_id=target_store AND component.intake_id=target_intake
          AND component.group_id=g.id AND NOT(component.item_id=ANY(cancelled))),
      'basePricingMode',CASE WHEN NOT EXISTS(SELECT 1 FROM native_intake_product_group_components component
        WHERE component.store_id=target_store AND component.intake_id=target_intake AND component.group_id=g.id
          AND NOT(component.item_id=ANY(cancelled))) THEN 'CANCELLED' WHEN cancelled_included>0 OR NOT g.has_group_charge THEN 'STANDALONE' ELSE 'GROUP' END,
      'mode',CASE WHEN cancelled_included>0 THEN 'REMAINING_STANDALONE_BASE_CHARGES' ELSE 'ORIGINAL_BASE_CHARGES' END,
      'cancelledItemIds',(SELECT COALESCE(jsonb_agg(component.item_id ORDER BY component.component_sequence),'[]'::jsonb)
        FROM native_intake_product_group_components component WHERE component.store_id=target_store
          AND component.intake_id=target_intake AND component.group_id=g.id AND component.item_id=ANY(cancelled)),
      'lines',group_lines));
  END LOOP;
  FOR p IN SELECT process.*,b.group_id FROM (
    SELECT * FROM native_effective_item_process_lines
    UNION ALL
    SELECT (jsonb_populate_record(NULL::native_effective_item_process_lines,value||jsonb_build_object('price_revision',0))).*
      FROM jsonb_array_elements(proposals) WHERE value ? 'role' AND value ? 'id'
  ) process
    JOIN laundry_items item ON item.store_id=process.store_id AND item.intake_id=process.intake_id AND item.id=process.item_id
    LEFT JOIN native_intake_product_group_base_snapshots b ON b.store_id=item.store_id AND b.intake_id=item.intake_id AND b.item_id=item.id
    WHERE item.store_id=target_store AND item.intake_id=target_intake AND NOT(item.id=ANY(cancelled))
      AND (b.base_process_line_id IS NULL OR b.base_process_line_id<>process.id) ORDER BY item.item_seq,process.line_seq,process.id LOOP
    SELECT value INTO proposal FROM jsonb_array_elements(proposals) WHERE value->>'processLineId'=p.id::text;
    IF proposal IS NOT NULL THEN
      p.list_price_won:=(proposal->'after'->>'listPriceWon')::integer;
      p.discount_won:=(proposal->'after'->>'discountWon')::integer;
      p.final_price_won:=(proposal->'after'->>'finalPriceWon')::integer;
      p.price_status:=proposal->'after'->>'priceStatus';
      p.is_starting_price:=(proposal->'after'->>'isStartingPrice')::boolean;
      p.price_revision:=p.price_revision+1;
    END IF;
    IF p.final_price_won IS DISTINCT FROM p.list_price_won-p.discount_won OR p.price_revision<0
      OR (p.list_price_won IS NULL)<>(p.final_price_won IS NULL) OR p.price_status IS NULL
      OR (p.final_price_won IS NULL AND (p.is_starting_price OR p.price_status NOT IN ('UNKNOWN','UNDECIDED')))
      OR (p.final_price_won IS NOT NULL AND p.price_status IN ('UNKNOWN','UNDECIDED')) THEN
      RAISE EXCEPTION USING ERRCODE='P0460',MESSAGE='effective process price inconsistent'; END IF;
    lines:=lines||jsonb_build_array(jsonb_build_object('key','process:'||p.id,'kind','PROCESS','groupId',p.group_id,
      'itemId',p.item_id,'processLineId',p.id,'label',p.label,
      'decisionKind',CASE WHEN p.final_price_won IS NULL THEN 'UNDECIDED' WHEN p.final_price_won=0 THEN 'CONFIRMED_ZERO' ELSE 'CONFIRMED_AMOUNT' END,
      'listPriceWon',p.list_price_won,'discountWon',p.discount_won,'finalPriceWon',p.final_price_won,
      'zeroReason',NULL,'isStartingPrice',p.is_starting_price,'priceRevision',p.price_revision,
      'basisFingerprint',native_intake_snapshot_fingerprint(jsonb_build_object('processLineId',p.id,'priceRevision',p.price_revision,
        'listPriceWon',p.list_price_won,'discountWon',p.discount_won,'finalPriceWon',p.final_price_won,'priceStatus',p.price_status,'isStartingPrice',p.is_starting_price)),
      'startingReferenceAmountWon',NULL,'startingReferenceLabel',NULL));
  END LOOP;
  FOR p IN SELECT item.* FROM laundry_items item WHERE item.store_id=target_store AND item.intake_id=target_intake
    AND NOT(item.id=ANY(cancelled)) AND NOT EXISTS(SELECT 1 FROM native_item_process_lines process
      WHERE process.store_id=item.store_id AND process.intake_id=item.intake_id AND process.item_id=item.id)
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(proposals) added
      WHERE added->>'store_id'=item.store_id::text AND added->>'intake_id'=item.intake_id::text
        AND added->>'item_id'=item.id::text AND added->>'role'='BASE') ORDER BY item.item_seq,item.id LOOP
    SELECT value->'legacyItem' INTO proposal FROM jsonb_array_elements(proposals) WHERE value->'legacyItem'->>'id'=p.id::text;
    IF proposal IS NOT NULL THEN p:=jsonb_populate_record(NULL::laundry_items,to_jsonb(p)||proposal); END IF;
    IF EXISTS(SELECT 1 FROM native_intake_product_group_components WHERE store_id=target_store AND intake_id=target_intake AND item_id=p.id)
      OR p.price_status_snapshot='MULTI_PROCESS' OR p.price_is_starting_snapshot IS NULL THEN
      RAISE EXCEPTION USING ERRCODE='P0460',MESSAGE='effective legacy item price inconsistent'; END IF;
    lines:=lines||jsonb_build_array(jsonb_build_object('key','item:'||p.id,'kind','LEGACY_ITEM','groupId',NULL,'itemId',p.id,
      'processLineId',NULL,'label',p.item_name,'decisionKind',CASE WHEN p.final_price_won_snapshot IS NULL THEN 'UNDECIDED'
        WHEN p.final_price_won_snapshot=0 THEN 'CONFIRMED_ZERO' ELSE 'CONFIRMED_AMOUNT' END,
      'listPriceWon',p.list_price_won_snapshot,'discountWon',p.discount_won_snapshot,'finalPriceWon',p.final_price_won_snapshot,
      'zeroReason',NULL,'isStartingPrice',p.price_is_starting_snapshot,'priceRevision',0,
      'basisFingerprint',native_intake_snapshot_fingerprint(native_intake_item_price_line(jsonb_populate_record(NULL::laundry_items,to_jsonb(p)))),
      'startingReferenceAmountWon',NULL,'startingReferenceLabel',NULL));
  END LOOP;
  SELECT COALESCE(sum((value->>'listPriceWon')::bigint),0),COALESCE(sum((value->>'discountWon')::bigint),0),
    COALESCE(sum(CASE WHEN (value->>'isStartingPrice')::boolean THEN 0 ELSE (value->>'finalPriceWon')::bigint END),0),
    count(*) FILTER(WHERE value->>'finalPriceWon' IS NULL),COALESCE(bool_or((value->>'isStartingPrice')::boolean),false)
    INTO subtotal,discount,confirmed,unknown_count,starting FROM jsonb_array_elements(lines);
  fee:=CASE WHEN active_count=0 THEN 0 ELSE parent.service_fee_won END;
  IF least(subtotal,discount,confirmed,fee,subtotal-discount+fee)<0
    OR greatest(subtotal,discount,confirmed+fee,subtotal-discount+fee)>2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='P0460',MESSAGE='effective price aggregate outside integer range'; END IF;
  RETURN jsonb_build_object('version',2,'activeItemCount',active_count,'subtotalWon',subtotal,'discountWon',discount,
    'serviceFeeWon',fee,'totalWon',subtotal-discount+fee,'confirmedChargeWon',confirmed+fee,
    'undecidedChargeCount',unknown_count,'pricingComplete',unknown_count=0,'hasStartingPrice',starting,'lines',lines,'groups',groups);
END $$;

CREATE OR REPLACE FUNCTION public.native_intake_effective_price(target_store uuid, target_intake uuid, additional_cancelled uuid[] DEFAULT '{}'::uuid[]) RETURNS jsonb
    LANGUAGE sql STABLE
    AS $$
  SELECT native_intake_effective_price_internal(target_store,target_intake,additional_cancelled,'[]'::jsonb);
$$;

CREATE OR REPLACE FUNCTION public.native_intake_item_discount_basis(target_store uuid, target_intake uuid, target_item uuid) RETURNS integer
    LANGUAGE sql STABLE
    AS $$
  SELECT CASE WHEN header.discount_basis_points IS DISTINCT FROM fact.discount_basis_points THEN NULL
    WHEN fact.discount_kind<>'PERCENT_COUPON' THEN fact.discount_basis_points
    WHEN latest.fact_seq IS NULL OR item.id IS NULL OR latest.catalog_item_id IS DISTINCT FROM item.catalog_item_id THEN NULL
    WHEN latest.coupon_excluded THEN 0 ELSE fact.discount_basis_points END
  FROM native_intake_discount_facts fact
  JOIN laundry_intakes header ON header.store_id=fact.store_id AND header.id=fact.intake_id
  LEFT JOIN laundry_items item ON item.store_id=fact.store_id AND item.intake_id=fact.intake_id AND item.id=target_item
  LEFT JOIN LATERAL (SELECT x.fact_seq,x.catalog_item_id,x.coupon_excluded FROM native_intake_item_discount_facts x
    WHERE x.store_id=fact.store_id AND x.intake_id=fact.intake_id AND x.item_id=target_item
    ORDER BY x.fact_seq DESC LIMIT 1) latest ON true
  WHERE fact.store_id=target_store AND fact.intake_id=target_intake;
$$;

CREATE OR REPLACE FUNCTION public.native_intake_item_discount_basis_or_refuse(target_store uuid, target_intake uuid, target_item uuid, legacy_rate integer) RETURNS integer
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE basis integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM native_intake_discount_facts f JOIN laundry_intakes header
      ON header.store_id=f.store_id AND header.id=f.intake_id AND header.discount_basis_points=f.discount_basis_points
      WHERE f.store_id=target_store AND f.intake_id=target_intake) THEN
    RETURN legacy_rate;
  END IF;
  basis:=native_intake_item_discount_basis(target_store,target_intake,target_item);
  IF basis IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='P0563',MESSAGE='item discount basis unknown for an intake with a discount fact';
  END IF;
  RETURN basis;
END;
$$;

CREATE OR REPLACE FUNCTION public.native_intake_product_group_complete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE group_id uuid;
BEGIN
  group_id:=COALESCE((to_jsonb(NEW)->>'group_id')::uuid,(to_jsonb(NEW)->>'id')::uuid);
  PERFORM validate_native_intake_product_group(NEW.store_id,NEW.intake_id,group_id);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.native_intake_product_group_write_disabled() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; template native_product_template_revisions%ROWTYPE;
BEGIN
  IF TG_OP='INSERT' AND to_regprocedure('public.counter_offline_intake_plan_row(text,jsonb)') IS NOT NULL THEN
    IF public.counter_offline_intake_plan_row('native_intake_product_groups',to_jsonb(NEW)) THEN RETURN NEW; END IF;
  END IF;
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  IF parent.id IS NULL OR parent.intake_state<>'DRAFT' OR parent.customer_id IS DISTINCT FROM NEW.customer_id
    OR parent.price_catalog_version_id IS DISTINCT FROM NEW.catalog_version_id
    OR parent.created_at IS DISTINCT FROM transaction_timestamp()
    OR EXISTS (SELECT 1 FROM api_idempotency_keys WHERE store_id=NEW.store_id AND resource_id=NEW.intake_id
      AND scope='intake.create.v1')
    OR NOT EXISTS (SELECT 1 FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id
      AND native_product_group_row_is_uncommitted(xmin))
    OR NOT EXISTS (SELECT 1 FROM api_idempotency_keys WHERE store_id=NEW.store_id
      AND scope='intake.create.products.v2' AND resource_type='laundry_intake' AND resource_id=NEW.intake_id
      AND request_sha256=NEW.request_sha256 AND native_product_group_row_is_uncommitted(xmin)) THEN
    RAISE EXCEPTION USING ERRCODE='P0470',MESSAGE='product groups require a new reserved native V2 draft transaction';
  END IF;
  SELECT * INTO template FROM native_product_template_revisions WHERE store_id=NEW.store_id
    AND template_id=NEW.template_id ORDER BY revision DESC LIMIT 1;
  IF template.revision IS NULL OR NOT template.is_active OR template.revision<>NEW.template_revision
    OR ROW(template.catalog_version_id,template.component_count,template.has_group_charge,template.fingerprint,template.template_name)
      IS DISTINCT FROM ROW(NEW.catalog_version_id,NEW.component_count,NEW.has_group_charge,NEW.template_fingerprint,NEW.template_name)
    OR NOT EXISTS (SELECT 1 FROM native_product_templates WHERE store_id=NEW.store_id AND id=NEW.template_id AND template_key=NEW.template_key)
    OR NOT EXISTS (SELECT 1 FROM price_catalog_versions WHERE store_id=NEW.store_id AND id=NEW.catalog_version_id AND is_active)
    OR EXISTS (SELECT 1 FROM native_product_template_components component
      LEFT JOIN price_catalog_items catalog ON catalog.store_id=component.store_id AND catalog.catalog_version_id=component.catalog_version_id AND catalog.id=component.catalog_item_id
      LEFT JOIN laundry_methods method ON method.store_id=component.store_id AND method.id=component.default_laundry_method_id
      WHERE component.store_id=NEW.store_id AND component.template_id=NEW.template_id AND component.template_revision=NEW.template_revision
      AND (catalog.id IS NULL OR NOT catalog.is_active OR catalog.revision<>component.catalog_item_revision
        OR (component.default_laundry_method_id IS NOT NULL AND (method.id IS NULL OR NOT method.is_active OR method.revision<>component.default_laundry_method_revision)))) THEN
    RAISE EXCEPTION USING ERRCODE='P0471',MESSAGE='product group template must be the exact active current revision';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.native_item_process_history_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN RAISE EXCEPTION USING ERRCODE='P0252', MESSAGE='native process history is append only'; END;
$$;

CREATE OR REPLACE FUNCTION public.native_item_work_checklist_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  RAISE EXCEPTION USING ERRCODE='P0442',MESSAGE='item work checklist history is append only';
END $$;

CREATE OR REPLACE FUNCTION public.native_item_work_checklist_pending_count(s uuid, x uuid) RETURNS integer
    LANGUAGE sql STABLE
    AS $$
  SELECT count(*)::integer FROM native_current_item_work_checklist
  WHERE store_id=s AND item_id=x AND progress='PENDING'
$$;

CREATE OR REPLACE FUNCTION public.native_legacy_item_price_correction_intake_update_allowed(old_intake public.laundry_intakes, new_intake public.laundry_intakes) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM native_legacy_item_price_corrections correction
    WHERE correction.store_id = old_intake.store_id
      AND correction.intake_id = old_intake.id
      AND correction.transaction_id = txid_current()
      AND old_intake.version = correction.before_version
      AND new_intake.version = correction.after_version
      AND jsonb_build_array(
        old_intake.id, old_intake.price_catalog_version_id,
        old_intake.subtotal_won, old_intake.discount_basis_points,
        old_intake.discount_won, old_intake.service_fee_won,
        old_intake.total_won, old_intake.pricing_complete,
        old_intake.pricing_has_starting_price
      ) = correction.before_price->'intake'
      AND jsonb_build_array(
        new_intake.id, new_intake.price_catalog_version_id,
        new_intake.subtotal_won, new_intake.discount_basis_points,
        new_intake.discount_won, new_intake.service_fee_won,
        new_intake.total_won, new_intake.pricing_complete,
        new_intake.pricing_has_starting_price
      ) = correction.after_price->'intake'
      AND new_intake.updated_at = correction.recorded_at
      AND (
        to_jsonb(old_intake) - ARRAY[
          'subtotal_won','discount_won','total_won','pricing_complete',
          'pricing_has_starting_price','version','updated_at'
        ]
      ) = (
        to_jsonb(new_intake) - ARRAY[
          'subtotal_won','discount_won','total_won','pricing_complete',
          'pricing_has_starting_price','version','updated_at'
        ]
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.native_legacy_item_price_correction_item_update_allowed(old_item public.laundry_items, new_item public.laundry_items) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM native_legacy_item_price_corrections correction
    WHERE correction.store_id = old_item.store_id
      AND correction.intake_id = old_item.intake_id
      AND correction.item_id = old_item.id
      AND correction.transaction_id = txid_current()
      AND native_intake_addition_item_snapshot(old_item) = correction.before_item
      AND native_intake_addition_item_snapshot(new_item) = correction.after_item
      AND new_item.updated_at = correction.recorded_at
      AND (
        to_jsonb(old_item) - ARRAY[
          'pricing_override_won_snapshot','pricing_override_source',
          'base_price_won_snapshot','surcharge_won_snapshot',
          'list_price_won_snapshot','discount_won_snapshot',
          'final_price_won_snapshot','price_status_snapshot',
          'price_is_starting_snapshot','updated_at'
        ]
      ) = (
        to_jsonb(new_item) - ARRAY[
          'pricing_override_won_snapshot','pricing_override_source',
          'base_price_won_snapshot','surcharge_won_snapshot',
          'list_price_won_snapshot','discount_won_snapshot',
          'final_price_won_snapshot','price_status_snapshot',
          'price_is_starting_snapshot','updated_at'
        ]
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.native_legacy_item_price_correction_plan(target_store uuid, target_intake uuid, target_item uuid, new_list_price integer) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE plan jsonb; effective jsonb;
BEGIN
  plan:=native_legacy_item_price_correction_plan_before_046(target_store,target_intake,target_item,new_list_price);
  IF NOT native_intake_has_effective_product_groups(target_store,target_intake) THEN RETURN plan; END IF;
  effective:=native_intake_effective_price_internal(target_store,target_intake,'{}',jsonb_build_array(jsonb_build_object('legacyItem',plan->'afterItem')));
  RETURN plan||jsonb_build_object('beforePrice',native_intake_price_snapshot(target_store,target_intake),
    'afterPrice',native_group_reprice_existing_snapshot(target_store,target_intake,plan->'afterPrice',effective));
END $$;

CREATE OR REPLACE FUNCTION public.native_legacy_item_price_correction_plan_before_046(target_store uuid, target_intake uuid, target_item uuid, new_list_price integer) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  parent laundry_intakes%ROWTYPE;
  physical laundry_items%ROWTYPE;
  projected laundry_items%ROWTYPE;
  previous native_legacy_item_price_corrections%ROWTYPE;
  before_price jsonb;
  after_price jsonb;
  before_item jsonb;
  after_item jsonb;
  change_kind text;
  action_kind text;
  expected_item_revision bigint;
  next_item_revision bigint;
  item_discount integer;
  item_final integer;
  header_subtotal bigint;
  header_discount bigint;
  header_total bigint;
  header_complete boolean;
  header_starting boolean;
BEGIN
  IF new_list_price IS NULL OR new_list_price NOT BETWEEN 0 AND 10000000 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0350', MESSAGE = 'legacy item price amount invalid';
  END IF;

  SELECT * INTO parent
  FROM laundry_intakes
  WHERE store_id = target_store AND id = target_intake;
  IF NOT FOUND OR parent.intake_state <> 'CONFIRMED' OR parent.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0350', MESSAGE = 'legacy item price intake not active';
  END IF;

  SELECT * INTO physical
  FROM laundry_items
  WHERE store_id = target_store AND intake_id = target_intake AND id = target_item;
  IF NOT FOUND OR physical.cancelled_at IS NOT NULL
    OR physical.price_is_starting_snapshot IS DISTINCT FROM false
    OR EXISTS (
      SELECT 1 FROM native_item_process_lines process
      WHERE process.store_id = target_store
        AND process.intake_id = target_intake
        AND process.item_id = target_item
    ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0350', MESSAGE = 'legacy item price target invalid';
  END IF;

  SELECT * INTO previous
  FROM native_legacy_item_price_corrections correction
  WHERE correction.store_id = target_store
    AND correction.intake_id = target_intake
    AND correction.item_id = target_item
  ORDER BY correction.item_price_revision DESC
  LIMIT 1;

  before_item := native_intake_addition_item_snapshot(physical);
  IF previous.id IS NULL THEN
    IF physical.list_price_won_snapshot IS NOT NULL
      OR physical.discount_won_snapshot IS NOT NULL
      OR physical.final_price_won_snapshot IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'P0350', MESSAGE = 'legacy item initial price already decided';
    END IF;
    change_kind := 'INITIAL_CONFIRMATION';
    action_kind := 'CONFIRM';
    expected_item_revision := 0;
    next_item_revision := 1;
  ELSE
    IF before_item IS DISTINCT FROM previous.after_item THEN
      RAISE EXCEPTION USING ERRCODE = 'P0351', MESSAGE = 'legacy item latest price snapshot stale';
    END IF;
    IF physical.list_price_won_snapshot IS NOT DISTINCT FROM new_list_price THEN
      RAISE EXCEPTION USING ERRCODE = 'P0350', MESSAGE = 'legacy item price did not change';
    END IF;
    change_kind := 'CORRECTION';
    action_kind := 'CORRECT';
    expected_item_revision := previous.item_price_revision;
    next_item_revision := previous.item_price_revision + 1;
  END IF;

  item_discount := price_line_discount(new_list_price, native_intake_item_discount_basis_or_refuse(target_store, target_intake, target_item, parent.discount_basis_points))::integer;
  item_final := new_list_price - item_discount;
  after_item := before_item || jsonb_build_object(
    'pricing_override_won_snapshot', new_list_price,
    'pricing_override_source', 'MANUAL',
    'base_price_won_snapshot', 0,
    'surcharge_won_snapshot', 0,
    'list_price_won_snapshot', new_list_price,
    'discount_won_snapshot', item_discount,
    'final_price_won_snapshot', item_final,
    'price_status_snapshot', 'MANUAL_PRICE',
    'price_is_starting_snapshot', false
  );
  projected := jsonb_populate_record(physical, after_item);

  SELECT
    COALESCE(sum(CASE WHEN item.id = target_item
      THEN new_list_price ELSE item.list_price_won_snapshot END), 0),
    COALESCE(sum(CASE WHEN item.id = target_item
      THEN item_discount ELSE item.discount_won_snapshot END), 0),
    COALESCE(bool_and(CASE WHEN item.id = target_item
      THEN true ELSE item.list_price_won_snapshot IS NOT NULL END), true),
    COALESCE(bool_or(CASE WHEN item.id = target_item
      THEN false ELSE item.price_is_starting_snapshot END), false)
  INTO header_subtotal, header_discount, header_complete, header_starting
  FROM laundry_items item
  WHERE item.store_id = target_store
    AND item.intake_id = target_intake
    AND item.cancelled_at IS NULL;

  header_total := header_subtotal - header_discount + parent.service_fee_won;
  IF greatest(header_subtotal, header_discount, header_total) > 2147483647
    OR least(header_subtotal, header_discount, header_total) < 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0350', MESSAGE = 'legacy item price aggregate out of range';
  END IF;

  before_price := native_intake_price_snapshot(target_store, target_intake);
  SELECT jsonb_build_object(
    'intake', jsonb_build_array(
      parent.id,
      parent.price_catalog_version_id,
      header_subtotal,
      parent.discount_basis_points,
      header_discount,
      parent.service_fee_won,
      header_total,
      header_complete,
      header_starting
    ),
    'items', COALESCE(jsonb_agg(
      CASE WHEN item.id = target_item
        THEN native_intake_item_price_line(projected)
        ELSE native_intake_item_price_line(item) END
      ORDER BY item.id
    ), '[]'::jsonb)
  ) INTO after_price
  FROM laundry_items item
  WHERE item.store_id = target_store
    AND item.intake_id = target_intake
    AND item.cancelled_at IS NULL;

  RETURN jsonb_build_object(
    'actionKind', action_kind,
    'changeKind', change_kind,
    'previousCorrectionId', previous.id,
    'expectedItemPriceRevision', expected_item_revision,
    'itemPriceRevision', next_item_revision,
    'requestedListPriceWon', new_list_price,
    'beforePrice', before_price,
    'afterPrice', after_price,
    'beforeItem', before_item,
    'afterItem', after_item
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.native_no_charge_is_eligible_before_046(target_store uuid, target_intake uuid) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS(SELECT 1 FROM laundry_intakes i WHERE i.store_id=target_store AND i.id=target_intake
    AND i.intake_state='CONFIRMED' AND i.cancelled_at IS NULL AND i.total_won=0
    AND i.pricing_complete AND NOT i.pricing_has_starting_price
    AND EXISTS(SELECT 1 FROM laundry_items item WHERE item.store_id=i.store_id AND item.intake_id=i.id AND item.cancelled_at IS NULL)
    AND NOT EXISTS(SELECT 1 FROM laundry_items item WHERE item.store_id=i.store_id AND item.intake_id=i.id
      AND item.cancelled_at IS NULL AND (item.final_price_won_snapshot IS NULL OR item.price_is_starting_snapshot))
    AND (SELECT sum(item.final_price_won_snapshot) FROM laundry_items item
      WHERE item.store_id=i.store_id AND item.intake_id=i.id AND item.cancelled_at IS NULL)+i.service_fee_won=0
    AND NOT EXISTS(SELECT 1 FROM native_payment_allocations a WHERE a.store_id=i.store_id AND a.intake_id=i.id));
$$;

CREATE OR REPLACE FUNCTION public.native_no_charge_is_eligible(target_store uuid, target_intake uuid) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT CASE WHEN NOT native_intake_has_effective_product_groups(target_store,target_intake)
    THEN native_no_charge_is_eligible_before_046(target_store,target_intake)
    ELSE EXISTS(SELECT 1 FROM laundry_intakes i CROSS JOIN LATERAL native_intake_effective_price(target_store,target_intake) e
      WHERE i.store_id=target_store AND i.id=target_intake AND i.intake_state='CONFIRMED' AND i.cancelled_at IS NULL
        AND i.total_won=0 AND (e->>'activeItemCount')::integer>0 AND (e->>'totalWon')::bigint=0
        AND (e->>'pricingComplete')::boolean AND NOT (e->>'hasStartingPrice')::boolean
        AND NOT EXISTS(SELECT 1 FROM native_payment_allocations WHERE store_id=target_store AND intake_id=target_intake)) END;
$$;

CREATE OR REPLACE FUNCTION public.native_no_charge_current_confirmation(target_store uuid, target_intake uuid) RETURNS uuid
    LANGUAGE sql STABLE
    AS $$
  SELECT c.id FROM native_no_charge_confirmations c JOIN laundry_intakes i
    ON i.store_id=c.store_id AND i.id=c.intake_id AND i.customer_id=c.customer_id
    WHERE c.store_id=target_store AND c.intake_id=target_intake
      AND native_no_charge_is_eligible(target_store,target_intake)
      AND c.price_fingerprint=native_payment_price_fingerprint(target_store,target_intake)
      AND NOT EXISTS(SELECT 1 FROM native_no_charge_invalidations gone WHERE gone.store_id=c.store_id AND gone.id=c.id)
    ORDER BY c.recorded_at DESC,c.id DESC LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.native_payment_confirmed_charge_state(target_store uuid, target_intake uuid, excluded_payment uuid) RETURNS TABLE(customer_id uuid, intake_version bigint, intake_active boolean, legacy_payment_state text, full_charge_won bigint, confirmed_charge_won bigint, net_recorded_won bigint, arithmetic_remaining_won bigint, reference_capacity_won bigint, ledger_revision bigint, payment_count bigint, history_coverage_confirmed boolean, pricing_snapshot_changed boolean, blocked_reasons jsonb, charge_basis_fingerprint text, full_price_fingerprint text)
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE old_state record; effective jsonb; amount bigint; remaining bigint; blockers jsonb; inconsistent boolean;
BEGIN
  IF NOT native_intake_has_effective_product_groups(target_store,target_intake) THEN
    RETURN QUERY SELECT * FROM native_payment_confirmed_charge_state_before_046(target_store,target_intake,excluded_payment); RETURN;
  END IF;
  SELECT * INTO old_state FROM native_payment_confirmed_charge_state_before_046(target_store,target_intake,excluded_payment);
  IF NOT FOUND THEN RETURN; END IF;
  effective:=native_intake_effective_price(target_store,target_intake);
  amount:=(effective->>'confirmedChargeWon')::bigint;
  remaining:=greatest(amount-old_state.net_recorded_won,0);
  inconsistent:=old_state.blocked_reasons ? 'PRICE_BASIS_INCONSISTENT'
    OR old_state.full_charge_won IS DISTINCT FROM (effective->>'totalWon')::bigint;
  SELECT COALESCE(jsonb_agg(to_jsonb(reason) ORDER BY ordinal),'[]'::jsonb) INTO blockers FROM (VALUES
    (1,'PAYMENT_HISTORY_UNCONFIRMED',NOT old_state.history_coverage_confirmed),
    (2,'NEGATIVE_NET_RECORDED',old_state.net_recorded_won<0),
    (3,'NET_RECORDED_EXCEEDS_CONFIRMED_CHARGE',old_state.net_recorded_won>amount),
    (4,'LEGACY_UNPRICED_ITEM',old_state.blocked_reasons ? 'LEGACY_UNPRICED_ITEM'),
    (5,'PRICE_BASIS_INCONSISTENT',inconsistent),
    (6,'PRICE_SNAPSHOT_REVIEW_REQUIRED',old_state.blocked_reasons ? 'PRICE_SNAPSHOT_REVIEW_REQUIRED'),
    (7,'NO_ACTIVE_ITEMS',(effective->>'activeItemCount')::integer=0)
  ) b(ordinal,reason,present) WHERE present;
  RETURN QUERY SELECT old_state.customer_id,old_state.intake_version,old_state.intake_active,old_state.legacy_payment_state,
    (effective->>'totalWon')::bigint,amount,old_state.net_recorded_won,remaining,
    CASE WHEN jsonb_array_length(blockers)=0 THEN remaining ELSE NULL END,
    old_state.ledger_revision,old_state.payment_count,old_state.history_coverage_confirmed,old_state.pricing_snapshot_changed,
    blockers,native_payment_confirmed_portion_fingerprint(target_store,target_intake),native_payment_price_fingerprint(target_store,target_intake);
END $$;

CREATE OR REPLACE FUNCTION public.native_payment_resolution_json_string(value text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT COALESCE(to_json(value)::text, 'null');
$$;

CREATE OR REPLACE FUNCTION public.native_payment_confirmed_portion_fingerprint_before_046(target_store uuid, target_intake uuid) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  WITH anchor AS (
    SELECT intake.id, intake.customer_id, intake.service_fee_won
    FROM laundry_intakes intake
    WHERE intake.store_id = target_store
      AND intake.id = target_intake
  ), item_payload AS (
    SELECT item.item_seq,
      item.id,
      '{"itemId":'
        || native_payment_resolution_json_string(item.id::text)
        || ',"itemSeq":' || item.item_seq::text
        || ',"legacyFinalPriceWon":'
        || CASE WHEN item.final_price_won_snapshot IS NULL THEN 'null'
          ELSE native_payment_resolution_json_string(
            item.final_price_won_snapshot::text
          ) END
        || ',"legacyPriceStatus":'
        || native_payment_resolution_json_string(item.price_status_snapshot)
        || ',"legacyIsStartingPrice":'
        || COALESCE(item.price_is_starting_snapshot::text, 'null')
        || ',"processLines":['
        || COALESCE((
          SELECT string_agg(
            '{"processLineId":'
              || native_payment_resolution_json_string(process.id::text)
              || ',"lineSeq":' || process.line_seq::text
              || ',"role":'
              || native_payment_resolution_json_string(process.role)
              || ',"label":'
              || native_payment_resolution_json_string(process.label)
              || ',"priceRevision":'
              || native_payment_resolution_json_string(
                process.price_revision::text
              )
              || ',"listPriceWon":'
              || CASE WHEN process.list_price_won IS NULL THEN 'null'
                ELSE native_payment_resolution_json_string(
                  process.list_price_won::text
                ) END
              || ',"finalPriceWon":'
              || CASE WHEN process.final_price_won IS NULL THEN 'null'
                ELSE native_payment_resolution_json_string(
                  process.final_price_won::text
                ) END
              || ',"priceStatus":'
              || native_payment_resolution_json_string(process.price_status)
              || ',"isStartingPrice":'
              || process.is_starting_price::text
              || '}',
            ',' ORDER BY process.line_seq, process.id::text COLLATE "C"
          )
          FROM native_effective_item_process_lines process
          WHERE process.store_id = item.store_id
            AND process.intake_id = item.intake_id
            AND process.item_id = item.id
        ), '')
        || ']}' AS value
    FROM laundry_items item
    WHERE item.store_id = target_store
      AND item.intake_id = target_intake
      AND item.cancelled_at IS NULL
  ), payload AS (
    SELECT '{"version":1,"storeId":'
      || native_payment_resolution_json_string(target_store::text)
      || ',"intakeId":'
      || native_payment_resolution_json_string(anchor.id::text)
      || ',"customerId":'
      || native_payment_resolution_json_string(anchor.customer_id::text)
      || ',"serviceFeeWon":'
      || native_payment_resolution_json_string(anchor.service_fee_won::text)
      || ',"items":['
      || COALESCE(string_agg(
        item_payload.value,
        ',' ORDER BY item_payload.item_seq,
          item_payload.id::text COLLATE "C"
      ), '')
      || ']}' AS value
    FROM anchor
    LEFT JOIN item_payload ON true
    GROUP BY anchor.id, anchor.customer_id, anchor.service_fee_won
  )
  SELECT encode(sha256(convert_to(payload.value, 'UTF8')), 'hex')
  FROM payload;
$$;

CREATE OR REPLACE FUNCTION public.native_payment_confirmed_portion_fingerprint(target_store uuid, target_intake uuid) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  SELECT CASE WHEN native_intake_has_effective_product_groups(target_store,target_intake)
    THEN native_intake_snapshot_fingerprint(jsonb_build_object('version',2,'storeId',target_store,'intakeId',target_intake,
      'customerId',(SELECT customer_id FROM laundry_intakes WHERE store_id=target_store AND id=target_intake),
      'effective',native_intake_effective_price(target_store,target_intake)))
    ELSE native_payment_confirmed_portion_fingerprint_before_046(target_store,target_intake) END;
$$;

CREATE OR REPLACE FUNCTION public.native_payment_confirmed_charge_state_before_046(target_store uuid, target_intake uuid, excluded_payment uuid) RETURNS TABLE(customer_id uuid, intake_version bigint, intake_active boolean, legacy_payment_state text, full_charge_won bigint, confirmed_charge_won bigint, net_recorded_won bigint, arithmetic_remaining_won bigint, reference_capacity_won bigint, ledger_revision bigint, payment_count bigint, history_coverage_confirmed boolean, pricing_snapshot_changed boolean, blocked_reasons jsonb, charge_basis_fingerprint text, full_price_fingerprint text)
    LANGUAGE sql STABLE
    AS $$
  WITH anchor AS (
    SELECT intake.*
    FROM laundry_intakes intake
    WHERE intake.store_id = target_store
      AND intake.id = target_intake
  ), active_items AS (
    SELECT item.*
    FROM laundry_items item
    JOIN anchor intake
      ON intake.store_id = item.store_id
     AND intake.id = item.intake_id
    WHERE item.cancelled_at IS NULL
  ), process_stats AS (
    SELECT item.id AS item_id,
      COUNT(*)::bigint AS line_count,
      COUNT(DISTINCT process.line_seq)::bigint AS distinct_line_seq_count,
      MIN(process.line_seq) AS minimum_line_seq,
      MAX(process.line_seq) AS maximum_line_seq,
      COUNT(*) FILTER (
        WHERE process.line_seq = 1 AND process.role = 'BASE'
      )::bigint AS base_count,
      COUNT(*) FILTER (
        WHERE process.line_seq > 1 AND process.role = 'ADDITIONAL'
      )::bigint AS additional_count,
      BOOL_AND(
        process.price_revision >= 0
        AND (process.list_price_won IS NULL)
          = (process.final_price_won IS NULL)
        AND (process.list_price_won IS NULL OR process.list_price_won >= 0)
        AND (process.final_price_won IS NULL OR process.final_price_won >= 0)
        AND process.price_status IS NOT NULL
        AND (
          (process.final_price_won IS NULL
            AND NOT process.is_starting_price
            AND process.price_status IN ('UNDECIDED', 'UNKNOWN'))
          OR (process.final_price_won IS NOT NULL
            AND process.price_status NOT IN ('UNDECIDED', 'UNKNOWN'))
        )
      ) AS lines_valid,
      BOOL_AND(process.final_price_won IS NOT NULL) AS all_final_known,
      COALESCE(SUM(process.final_price_won), 0)::bigint AS all_final_sum,
      COALESCE(SUM(CASE
        WHEN NOT process.is_starting_price
          AND process.final_price_won IS NOT NULL
        THEN process.final_price_won ELSE 0 END), 0)::bigint AS confirmed_sum,
      BOOL_OR(process.is_starting_price) AS has_starting_price
    FROM active_items item
    JOIN native_effective_item_process_lines process
      ON process.store_id = item.store_id
     AND process.intake_id = item.intake_id
     AND process.item_id = item.id
    GROUP BY item.id
  ), item_classification AS (
    SELECT item.id,
      item.item_seq,
      process.item_id IS NOT NULL AS uses_process,
      CASE WHEN process.item_id IS NULL THEN false ELSE NOT (
        process.lines_valid
        AND process.distinct_line_seq_count = process.line_count
        AND process.minimum_line_seq = 1
        AND process.maximum_line_seq = process.line_count
        AND process.base_count = 1
        AND process.additional_count = process.line_count - 1
        AND item.price_status_snapshot = 'MULTI_PROCESS'
        AND item.final_price_won_snapshot IS NOT DISTINCT FROM
          CASE WHEN process.all_final_known
            THEN process.all_final_sum ELSE NULL END
        AND item.price_is_starting_snapshot
          IS NOT DISTINCT FROM process.has_starting_price
      ) END AS process_review_required,
      CASE WHEN process.item_id IS NOT NULL THEN false ELSE (
        item.price_status_snapshot = 'MULTI_PROCESS'
        OR item.price_is_starting_snapshot IS NULL
        OR item.final_price_won_snapshot IS NOT NULL
          AND item.final_price_won_snapshot < 0
        OR CASE WHEN item.final_price_won_snapshot IS NULL
          THEN item.price_is_starting_snapshot IS DISTINCT FROM true
            AND COALESCE(
              item.price_status_snapshot NOT IN ('UNDECIDED', 'UNKNOWN'),
              false
            )
          ELSE item.price_status_snapshot IS NULL
            OR item.price_status_snapshot IN ('UNDECIDED', 'UNKNOWN')
          END
      ) END AS legacy_review_required,
      item.price_is_starting_snapshot,
      item.final_price_won_snapshot,
      process.confirmed_sum
    FROM active_items item
    LEFT JOIN process_stats process ON process.item_id = item.id
  ), item_facts AS (
    SELECT COUNT(*)::bigint AS active_item_count,
      COUNT(DISTINCT item_seq)::bigint AS distinct_item_seq_count,
      COALESCE(SUM(CASE
        WHEN uses_process AND NOT process_review_required
          THEN confirmed_sum
        WHEN NOT uses_process
          AND price_is_starting_snapshot IS FALSE
          AND final_price_won_snapshot IS NOT NULL
          AND NOT legacy_review_required
          THEN final_price_won_snapshot
        ELSE 0 END), 0)::bigint AS item_confirmed_won,
      COALESCE(BOOL_OR(
        process_review_required OR legacy_review_required
      ), false) AS price_basis_inconsistent,
      COALESCE(BOOL_OR(
        NOT uses_process AND final_price_won_snapshot IS NULL
      ), false) AS has_legacy_unpriced_item,
      COALESCE(BOOL_OR(
        NOT uses_process AND (
          price_is_starting_snapshot IS TRUE OR legacy_review_required
        )
      ), false) AS has_price_snapshot_review
    FROM item_classification
  ), ledger AS (
    SELECT COUNT(allocation.id)::bigint AS ledger_revision,
      COUNT(DISTINCT header.id) FILTER (
        WHERE header.operation_kind = 'PAYMENT'
      )::bigint AS payment_count,
      COALESCE(SUM(CASE WHEN header.operation_kind = 'PAYMENT'
        THEN allocation.amount_won ELSE -allocation.amount_won END), 0)::bigint
        AS net_recorded_won,
      COALESCE(BOOL_OR(
        header.operation_kind = 'PAYMENT'
        AND allocation.first_record_confirmation
          ->'confirmedNoUnrecordedHistory' = 'true'::jsonb
      ), false) AS raw_history_coverage_confirmed,
      COALESCE(BOOL_OR(
        header.operation_kind = 'PAYMENT'
        AND NOT native_intake_addition_price_is_current(
          allocation.store_id,
          allocation.intake_id,
          allocation.price_fingerprint_snapshot,
          allocation.charge_total_snapshot_won
        )
      ), false) AS pricing_snapshot_changed
    FROM native_payment_allocations allocation
    JOIN native_payment_headers header
      ON header.store_id = allocation.store_id
     AND header.customer_id = allocation.customer_id
     AND header.id = allocation.payment_id
    JOIN anchor intake
      ON intake.store_id = allocation.store_id
     AND intake.customer_id = allocation.customer_id
     AND intake.id = allocation.intake_id
    WHERE header.id IS DISTINCT FROM excluded_payment
      AND header.provenance = 'COUNTER_NATIVE'
      AND header.currency = 'KRW'
  ), facts AS (
    SELECT anchor.customer_id,
      anchor.version AS intake_version,
      anchor.intake_state = 'CONFIRMED'
        AND anchor.cancelled_at IS NULL AS intake_active,
      anchor.payment_state AS legacy_payment_state,
      anchor.total_won::bigint AS full_charge_won,
      (GREATEST(anchor.service_fee_won, 0)
        + item_facts.item_confirmed_won)::bigint AS confirmed_charge_won,
      ledger.net_recorded_won,
      GREATEST(
        GREATEST(anchor.service_fee_won, 0)
          + item_facts.item_confirmed_won - ledger.net_recorded_won,
        0
      )::bigint AS arithmetic_remaining_won,
      ledger.ledger_revision,
      ledger.payment_count,
      ledger.raw_history_coverage_confirmed
        AND ledger.payment_count > 0 AS history_coverage_confirmed,
      ledger.pricing_snapshot_changed,
      item_facts.active_item_count,
      anchor.service_fee_won < 0
        OR item_facts.distinct_item_seq_count
          <> item_facts.active_item_count
        OR item_facts.price_basis_inconsistent AS price_basis_inconsistent,
      item_facts.has_legacy_unpriced_item,
      item_facts.has_price_snapshot_review,
      native_payment_confirmed_portion_fingerprint(
        target_store,
        target_intake
      ) AS charge_basis_fingerprint,
      native_payment_price_fingerprint(
        target_store,
        target_intake
      ) AS full_price_fingerprint
    FROM anchor CROSS JOIN item_facts CROSS JOIN ledger
  ), with_blockers AS (
    SELECT facts.*,
      COALESCE((
        SELECT jsonb_agg(to_jsonb(reason) ORDER BY ordinal)
        FROM (VALUES
          (1, 'PAYMENT_HISTORY_UNCONFIRMED',
            NOT facts.history_coverage_confirmed),
          (2, 'NEGATIVE_NET_RECORDED', facts.net_recorded_won < 0),
          (3, 'NET_RECORDED_EXCEEDS_CONFIRMED_CHARGE',
            facts.net_recorded_won > facts.confirmed_charge_won),
          (4, 'LEGACY_UNPRICED_ITEM',
            facts.has_legacy_unpriced_item),
          (5, 'PRICE_BASIS_INCONSISTENT',
            facts.price_basis_inconsistent),
          (6, 'PRICE_SNAPSHOT_REVIEW_REQUIRED',
            facts.has_price_snapshot_review),
          (7, 'NO_ACTIVE_ITEMS', facts.active_item_count = 0)
        ) AS blocker(ordinal, reason, present)
        WHERE present
      ), '[]'::jsonb) AS blocked_reasons
    FROM facts
  )
  SELECT customer_id,
    intake_version,
    intake_active,
    legacy_payment_state,
    full_charge_won,
    confirmed_charge_won,
    net_recorded_won,
    arithmetic_remaining_won,
    CASE WHEN jsonb_array_length(blocked_reasons) = 0
      THEN arithmetic_remaining_won ELSE NULL END AS reference_capacity_won,
    ledger_revision,
    payment_count,
    history_coverage_confirmed,
    pricing_snapshot_changed,
    blocked_reasons,
    charge_basis_fingerprint,
    full_price_fingerprint
  FROM with_blockers;
$$;

CREATE OR REPLACE FUNCTION public.native_payment_reflection_blocked_reasons_valid(target jsonb, history_confirmed boolean) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT CASE
    WHEN COALESCE(jsonb_typeof(target), '') <> 'array' THEN false
    ELSE jsonb_array_length(target) <= 16
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(target) AS entry(value)
        WHERE jsonb_typeof(entry.value) <> 'string'
          OR entry.value #>> '{}' NOT IN (
            'PAYMENT_HISTORY_UNCONFIRMED',
            'NEGATIVE_NET_RECORDED',
            'NET_RECORDED_EXCEEDS_CONFIRMED_CHARGE',
            'LEGACY_UNPRICED_ITEM',
            'PRICE_BASIS_INCONSISTENT',
            'PRICE_SNAPSHOT_REVIEW_REQUIRED',
            'NO_ACTIVE_ITEMS'
          )
      )
      AND jsonb_array_length(target) = (
        SELECT COUNT(DISTINCT entry.value #>> '{}')
        FROM jsonb_array_elements(target) AS entry(value)
      )
      AND history_confirmed = NOT (target ? 'PAYMENT_HISTORY_UNCONFIRMED')
  END;
$$;

CREATE OR REPLACE FUNCTION public.native_process_addition_base_line(target_store uuid, target_intake uuid, target_item uuid, base_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE physical laundry_items%ROWTYPE; parent laundry_intakes%ROWTYPE; basis integer;
BEGIN
  SELECT * INTO physical FROM laundry_items WHERE store_id=target_store AND intake_id=target_intake AND id=target_item;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=target_store AND id=target_intake;
  IF physical.id IS NULL OR parent.id IS NULL OR physical.price_status_snapshot='MULTI_PROCESS' THEN RAISE EXCEPTION USING ERRCODE='P0290',MESSAGE='base target missing or existing process evidence invalid'; END IF;
  basis:=CASE WHEN physical.pricing_override_source='METHOD' THEN 0 ELSE native_intake_item_discount_basis_or_refuse(target_store,target_intake,target_item,parent.discount_basis_points) END;
  IF physical.list_price_won_snapshot IS NOT NULL AND physical.discount_won_snapshot IS DISTINCT FROM price_line_discount(physical.list_price_won_snapshot,basis) THEN
    IF physical.discount_won_snapshot=0 THEN basis:=0;
    ELSE RAISE EXCEPTION USING ERRCODE='P0290',MESSAGE='original item discount evidence invalid'; END IF;
  END IF;
  RETURN jsonb_build_object('id',base_id,'store_id',target_store,'intake_id',target_intake,'item_id',target_item,
    'line_seq',1,'role','BASE','client_line_id',NULL,'label',COALESCE(NULLIF(btrim(physical.treatment),''),'기존 접수 공정'),
    'catalog_item_id',physical.catalog_item_id,'catalog_item_name',physical.catalog_item_name_snapshot,
    'catalog_version_id',NULL,'catalog_revision',NULL,'laundry_method_id',physical.laundry_method_id,
    'laundry_method_name',physical.treatment,'method_revision',NULL,
    'method_pricing_mode',CASE WHEN physical.pricing_override_source='METHOD' THEN 'REPLACE' ELSE NULL END,
    'manual_price_won',CASE WHEN physical.pricing_override_source='MANUAL' THEN physical.pricing_override_won_snapshot ELSE NULL END,
    'base_price_won',physical.base_price_won_snapshot,'surcharge_won',physical.surcharge_won_snapshot,
    'list_price_won',physical.list_price_won_snapshot,'discount_basis_points',basis,
    'discount_won',physical.discount_won_snapshot,'final_price_won',physical.final_price_won_snapshot,
    'price_status',physical.price_status_snapshot,'is_starting_price',COALESCE(physical.price_is_starting_snapshot,false),
    'created_at',NULL,'source_kind','ORIGINAL_ITEM_SNAPSHOT','original_item_snapshot',
      CASE WHEN physical.payment_timing_snapshot IS NULL THEN to_jsonb(physical)-'payment_timing_snapshot' ELSE to_jsonb(physical) END,
    'addition_id',NULL,
    'payment_timing_snapshot',physical.payment_timing_snapshot);
END $$;

CREATE OR REPLACE FUNCTION public.native_process_addition_intake_update_allowed(old_intake public.laundry_intakes, new_intake public.laundry_intakes) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS(SELECT 1 FROM native_intake_process_additions p WHERE p.store_id=old_intake.store_id AND p.intake_id=old_intake.id
    AND p.transaction_id=txid_current() AND old_intake.version=p.before_version AND new_intake.version=p.after_version
    AND jsonb_build_array(old_intake.id,old_intake.price_catalog_version_id,old_intake.subtotal_won,old_intake.discount_basis_points,
      old_intake.discount_won,old_intake.service_fee_won,old_intake.total_won,old_intake.pricing_complete,old_intake.pricing_has_starting_price)=p.before_price->'intake'
    AND jsonb_build_array(new_intake.id,new_intake.price_catalog_version_id,new_intake.subtotal_won,new_intake.discount_basis_points,
      new_intake.discount_won,new_intake.service_fee_won,new_intake.total_won,new_intake.pricing_complete,new_intake.pricing_has_starting_price)=p.after_price->'intake'
    AND new_intake.updated_at=p.recorded_at
    AND (to_jsonb(old_intake)-ARRAY['subtotal_won','discount_won','total_won','pricing_complete','pricing_has_starting_price','version','updated_at'])
      =(to_jsonb(new_intake)-ARRAY['subtotal_won','discount_won','total_won','pricing_complete','pricing_has_starting_price','version','updated_at']));
$$;

CREATE OR REPLACE FUNCTION public.native_process_addition_item_price_line(physical public.laundry_items, added jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    AS $$
  WITH proposed AS (SELECT * FROM jsonb_populate_recordset(NULL::native_item_process_lines,added)),
  originals AS (
    SELECT * FROM native_item_process_lines WHERE store_id=physical.store_id AND intake_id=physical.intake_id AND item_id=physical.id
    UNION ALL SELECT * FROM proposed
  ), effective AS (
    SELECT p.id,p.line_seq,p.price_revision,p.override_id,native_process_price_terms(p) AS terms
    FROM native_effective_item_process_lines p WHERE p.store_id=physical.store_id AND p.intake_id=physical.intake_id AND p.item_id=physical.id
    UNION ALL SELECT p.id,p.line_seq,0::bigint,NULL::uuid,jsonb_build_object('manualPriceWon',p.manual_price_won,'basePriceWon',p.base_price_won,
      'surchargeWon',p.surcharge_won,'listPriceWon',p.list_price_won,'discountBasisPoints',p.discount_basis_points,
      'discountWon',p.discount_won,'finalPriceWon',p.final_price_won,'priceStatus',p.price_status,'isStartingPrice',p.is_starting_price) FROM proposed p
  ) SELECT jsonb_build_array(physical.id,physical.item_name,physical.catalog_item_id,physical.catalog_item_name_snapshot,
    physical.laundry_method_id,physical.pricing_override_won_snapshot,physical.pricing_override_source,
    physical.base_price_won_snapshot,physical.surcharge_won_snapshot,physical.list_price_won_snapshot,
    physical.discount_won_snapshot,physical.final_price_won_snapshot,physical.price_status_snapshot,physical.price_is_starting_snapshot)
    || jsonb_build_array(jsonb_build_object('nativeProcessVersion',1,'lines',(SELECT jsonb_agg(jsonb_build_array(
      p.id,p.line_seq,p.role,p.client_line_id,p.label,p.catalog_item_id,p.catalog_item_name,p.catalog_version_id,p.catalog_revision,
      p.laundry_method_id,p.laundry_method_name,p.method_revision,p.method_pricing_mode,p.manual_price_won,p.base_price_won,p.surcharge_won,
      p.list_price_won,p.discount_basis_points,p.discount_won,p.final_price_won,p.price_status,p.is_starting_price) ORDER BY p.line_seq,p.id) FROM originals p)))
    || CASE WHEN (SELECT bool_or(override_id IS NOT NULL) FROM effective) THEN jsonb_build_array(jsonb_build_object(
      'nativeProcessPriceVersion',1,'lines',(SELECT jsonb_agg(jsonb_build_array(id,price_revision,terms) ORDER BY line_seq,id) FROM effective))) ELSE '[]'::jsonb END;
$$;

CREATE OR REPLACE FUNCTION public.native_process_addition_item_update_allowed(old_item public.laundry_items, new_item public.laundry_items) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS(SELECT 1 FROM native_intake_process_additions p WHERE p.store_id=old_item.store_id AND p.intake_id=old_item.intake_id
    AND p.item_id=old_item.id AND p.transaction_id=txid_current() AND to_jsonb(old_item)=p.before_item
    AND (to_jsonb(new_item)-'updated_at')=(p.after_item-'updated_at') AND new_item.updated_at=p.recorded_at
    AND (to_jsonb(old_item)-ARRAY['pricing_override_won_snapshot','pricing_override_source','base_price_won_snapshot','surcharge_won_snapshot',
      'list_price_won_snapshot','discount_won_snapshot','final_price_won_snapshot','price_status_snapshot','price_is_starting_snapshot','updated_at'])
      =(to_jsonb(new_item)-ARRAY['pricing_override_won_snapshot','pricing_override_source','base_price_won_snapshot','surcharge_won_snapshot',
      'list_price_won_snapshot','discount_won_snapshot','final_price_won_snapshot','price_status_snapshot','price_is_starting_snapshot','updated_at']));
$$;

CREATE OR REPLACE FUNCTION public.native_process_addition_plan(target_store uuid, target_intake uuid, target_item uuid, added jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE plan jsonb; effective jsonb;
BEGIN
  plan:=native_process_addition_plan_before_046(target_store,target_intake,target_item,added);
  IF NOT native_intake_has_effective_product_groups(target_store,target_intake) THEN RETURN plan; END IF;
  effective:=native_intake_effective_price_internal(target_store,target_intake,'{}',added);
  RETURN plan||jsonb_build_object('beforePrice',native_intake_price_snapshot(target_store,target_intake),
    'afterPrice',native_group_reprice_existing_snapshot(target_store,target_intake,plan->'afterPrice',effective));
END $$;

CREATE OR REPLACE FUNCTION public.native_process_addition_plan_before_046(target_store uuid, target_intake uuid, target_item uuid, added jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE physical laundry_items%ROWTYPE; parent laundry_intakes%ROWTYPE; projected laundry_items%ROWTYPE;
  after_item jsonb; before_price jsonb; after_price jsonb; line record; base record;
  known boolean:=true; base_known boolean:=true; surcharge_known boolean:=true; starting boolean:=false;
  subtotal bigint:=0; discount bigint:=0; total bigint:=0; base_sum bigint:=0; surcharge_sum bigint:=0;
  header_subtotal bigint; header_discount bigint; header_total bigint; header_known boolean; header_starting boolean;
BEGIN
  SELECT * INTO physical FROM laundry_items WHERE store_id=target_store AND intake_id=target_intake AND id=target_item;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=target_store AND id=target_intake;
  IF physical.id IS NULL OR parent.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0290',MESSAGE='process addition target missing'; END IF;
  FOR line IN SELECT p.role,p.manual_price_won,p.method_pricing_mode,p.base_price_won,p.surcharge_won,p.list_price_won,
      p.discount_won,p.final_price_won,p.is_starting_price FROM native_effective_item_process_lines p
      WHERE p.store_id=target_store AND p.intake_id=target_intake AND p.item_id=target_item
    UNION ALL SELECT p.role,p.manual_price_won,p.method_pricing_mode,p.base_price_won,p.surcharge_won,p.list_price_won,
      p.discount_won,p.final_price_won,p.is_starting_price FROM jsonb_populate_recordset(NULL::native_item_process_lines,added) p LOOP
    IF line.role='BASE' THEN base:=line; END IF;
    known:=known AND line.list_price_won IS NOT NULL; base_known:=base_known AND line.base_price_won IS NOT NULL;
    surcharge_known:=surcharge_known AND line.surcharge_won IS NOT NULL; starting:=starting OR line.is_starting_price;
    subtotal:=subtotal+COALESCE(line.list_price_won,0); discount:=discount+COALESCE(line.discount_won,0);
    total:=total+COALESCE(line.final_price_won,0); base_sum:=base_sum+COALESCE(line.base_price_won,0); surcharge_sum:=surcharge_sum+COALESCE(line.surcharge_won,0);
  END LOOP;
  after_item:=to_jsonb(physical)||jsonb_build_object(
    'pricing_override_won_snapshot',CASE WHEN base.manual_price_won IS NOT NULL OR base.method_pricing_mode='REPLACE' THEN base.list_price_won ELSE NULL END,
    'pricing_override_source',CASE WHEN base.manual_price_won IS NOT NULL THEN 'MANUAL' WHEN base.method_pricing_mode='REPLACE' THEN 'METHOD' ELSE NULL END,
    'base_price_won_snapshot',CASE WHEN base_known THEN base_sum ELSE NULL END,'surcharge_won_snapshot',CASE WHEN surcharge_known THEN surcharge_sum ELSE NULL END,
    'list_price_won_snapshot',CASE WHEN known THEN subtotal ELSE NULL END,'discount_won_snapshot',CASE WHEN known THEN discount ELSE NULL END,
    'final_price_won_snapshot',CASE WHEN known THEN total ELSE NULL END,'price_status_snapshot','MULTI_PROCESS','price_is_starting_snapshot',starting);
  SELECT COALESCE(sum(CASE WHEN i.id=target_item THEN (after_item->>'list_price_won_snapshot')::bigint ELSE i.list_price_won_snapshot END),0),
    COALESCE(sum(CASE WHEN i.id=target_item THEN (after_item->>'discount_won_snapshot')::bigint ELSE i.discount_won_snapshot END),0),
    COALESCE(bool_and(CASE WHEN i.id=target_item THEN after_item->>'list_price_won_snapshot' IS NOT NULL ELSE i.list_price_won_snapshot IS NOT NULL END),true),
    COALESCE(bool_or(CASE WHEN i.id=target_item THEN starting ELSE i.price_is_starting_snapshot END),false)
    INTO header_subtotal,header_discount,header_known,header_starting FROM laundry_items i
    WHERE i.store_id=target_store AND i.intake_id=target_intake AND i.cancelled_at IS NULL;
  header_total:=header_subtotal-header_discount+parent.service_fee_won;
  IF greatest(subtotal,discount,total,base_sum,surcharge_sum,header_subtotal,header_discount,header_total)>2147483647
    OR least(header_subtotal,header_discount,header_total)<0 THEN RAISE EXCEPTION USING ERRCODE='P0290',MESSAGE='process addition amount limit'; END IF;
  projected:=jsonb_populate_record(physical,after_item);
  before_price:=native_intake_price_snapshot(target_store,target_intake);
  SELECT jsonb_build_object('intake',jsonb_build_array(parent.id,parent.price_catalog_version_id,header_subtotal,parent.discount_basis_points,
    header_discount,parent.service_fee_won,header_total,header_known,header_starting),
    'items',jsonb_agg(CASE WHEN i.id=target_item THEN native_process_addition_item_price_line(projected,added)
      ELSE native_intake_item_price_line(i) END ORDER BY i.id)) INTO after_price
    FROM laundry_items i WHERE i.store_id=target_store AND i.intake_id=target_intake AND i.cancelled_at IS NULL;
  RETURN jsonb_build_object('beforePrice',before_price,'afterPrice',after_price,'beforeItem',to_jsonb(physical),'afterItem',after_item);
END $$;

CREATE OR REPLACE FUNCTION public.native_process_manual_price_terms(amount integer, discount_bps integer) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT jsonb_build_object('manualPriceWon',amount,'basePriceWon',0,'surchargeWon',0,'listPriceWon',amount,
    'discountBasisPoints',discount_bps,'discountWon',price_line_discount(amount,discount_bps)::bigint,
    'finalPriceWon',amount-price_line_discount(amount,discount_bps)::bigint,'priceStatus','MANUAL_PRICE','isStartingPrice',false);
$$;

CREATE OR REPLACE FUNCTION public.native_process_price_correction_intake_update_allowed(old_intake public.laundry_intakes, new_intake public.laundry_intakes) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS (SELECT 1 FROM native_intake_process_price_corrections p WHERE p.store_id=old_intake.store_id
    AND p.intake_id=old_intake.id AND p.transaction_id=txid_current()
    AND old_intake.version=p.before_version AND new_intake.version=p.after_version
    AND jsonb_build_array(old_intake.id,old_intake.price_catalog_version_id,old_intake.subtotal_won,old_intake.discount_basis_points,
      old_intake.discount_won,old_intake.service_fee_won,old_intake.total_won,old_intake.pricing_complete,old_intake.pricing_has_starting_price)=p.before_price->'intake'
    AND jsonb_build_array(new_intake.id,new_intake.price_catalog_version_id,new_intake.subtotal_won,new_intake.discount_basis_points,
      new_intake.discount_won,new_intake.service_fee_won,new_intake.total_won,new_intake.pricing_complete,new_intake.pricing_has_starting_price)=p.after_price->'intake'
    AND (to_jsonb(old_intake)-ARRAY['subtotal_won','discount_won','total_won','pricing_complete','pricing_has_starting_price','version','updated_at'])
      =(to_jsonb(new_intake)-ARRAY['subtotal_won','discount_won','total_won','pricing_complete','pricing_has_starting_price','version','updated_at']));
$$;

CREATE OR REPLACE FUNCTION public.native_process_price_correction_item_update_allowed(old_item public.laundry_items, new_item public.laundry_items) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS (SELECT 1 FROM native_intake_process_price_corrections p WHERE p.store_id=old_item.store_id
    AND p.intake_id=old_item.intake_id AND p.item_id=old_item.id AND p.transaction_id=txid_current()
    AND native_intake_addition_item_snapshot(old_item)=p.before_item AND native_intake_addition_item_snapshot(new_item)=p.after_item
    AND (to_jsonb(old_item)-ARRAY['pricing_override_won_snapshot','pricing_override_source','base_price_won_snapshot','surcharge_won_snapshot',
      'list_price_won_snapshot','discount_won_snapshot','final_price_won_snapshot','price_is_starting_snapshot','updated_at'])
      =(to_jsonb(new_item)-ARRAY['pricing_override_won_snapshot','pricing_override_source','base_price_won_snapshot','surcharge_won_snapshot',
      'list_price_won_snapshot','discount_won_snapshot','final_price_won_snapshot','price_is_starting_snapshot','updated_at']));
$$;

CREATE OR REPLACE FUNCTION public.native_process_price_correction_plan(target_store uuid, target_intake uuid, target_item uuid, changes jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE plan jsonb; effective jsonb;
BEGIN
  IF native_intake_has_effective_product_groups(target_store,target_intake) AND EXISTS(
    SELECT 1 FROM native_intake_product_group_base_snapshots b JOIN jsonb_array_elements(changes) change
      ON change->>'processLineId'=b.base_process_line_id::text
    WHERE b.store_id=target_store AND b.intake_id=target_intake AND b.item_id=target_item) THEN
    RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group base price requires explicit group or standalone correction'; END IF;
  plan:=native_process_price_correction_plan_before_046(target_store,target_intake,target_item,changes);
  IF NOT native_intake_has_effective_product_groups(target_store,target_intake) THEN RETURN plan; END IF;
  effective:=native_intake_effective_price_internal(target_store,target_intake,'{}',plan->'lines');
  RETURN plan||jsonb_build_object('beforePrice',native_intake_price_snapshot(target_store,target_intake),
    'afterPrice',native_group_reprice_existing_snapshot(target_store,target_intake,plan->'afterPrice',effective));
END $$;

CREATE OR REPLACE FUNCTION public.native_process_price_correction_plan_before_046(target_store uuid, target_intake uuid, target_item uuid, changes jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $_$
DECLARE parent laundry_intakes%ROWTYPE; physical laundry_items%ROWTYPE; projected laundry_items%ROWTYPE;
  line native_effective_item_process_lines%ROWTYPE; proposed jsonb; before_terms jsonb; after_terms jsonb;
  plans jsonb:='[]'::jsonb; terms jsonb; before_price jsonb; after_price jsonb; before_item jsonb; after_item jsonb;
  n integer; known boolean:=true; base_known boolean:=true; surcharge_known boolean:=true; starting boolean:=false;
  subtotal bigint:=0; discount bigint:=0; total bigint:=0; base_sum bigint:=0; surcharge_sum bigint:=0;
  header_subtotal bigint; header_discount bigint; header_total bigint; header_known boolean; header_starting boolean;
  base_terms jsonb; base_mode text; amount numeric;
BEGIN
  IF jsonb_typeof(changes) IS DISTINCT FROM 'array' OR jsonb_array_length(changes) NOT BETWEEN 1 AND 11 THEN
    RAISE EXCEPTION USING ERRCODE='P0260',MESSAGE='process price changes invalid';
  END IF;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=target_store AND id=target_intake;
  IF NOT FOUND OR parent.intake_state<>'CONFIRMED' OR parent.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='P0261',MESSAGE='process price intake not active';
  END IF;
  SELECT * INTO physical FROM laundry_items WHERE store_id=target_store AND intake_id=target_intake AND id=target_item;
  IF NOT FOUND OR physical.cancelled_at IS NOT NULL OR physical.price_status_snapshot IS DISTINCT FROM 'MULTI_PROCESS' THEN
    RAISE EXCEPTION USING ERRCODE='P0261',MESSAGE='process price item not active';
  END IF;
  FOR proposed IN SELECT value FROM jsonb_array_elements(changes) LOOP
    IF jsonb_typeof(proposed) IS DISTINCT FROM 'object'
      OR proposed-ARRAY['processLineId','newListPriceWon']<>'{}'::jsonb
      OR COALESCE(proposed->>'processLineId','') !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      OR jsonb_typeof(proposed->'newListPriceWon') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION USING ERRCODE='P0260',MESSAGE='process price change fields invalid';
    END IF;
    amount:=(proposed->>'newListPriceWon')::numeric;
    IF amount<0 OR amount>10000000 OR trunc(amount)<>amount THEN
      RAISE EXCEPTION USING ERRCODE='P0260',MESSAGE='process price amount invalid';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM native_effective_item_process_lines p WHERE p.store_id=target_store
      AND p.intake_id=target_intake AND p.item_id=target_item AND p.id=(proposed->>'processLineId')::uuid) THEN
      RAISE EXCEPTION USING ERRCODE='P0261',MESSAGE='process price line target invalid';
    END IF;
  END LOOP;
  IF (SELECT count(DISTINCT (value->>'processLineId')::uuid) FROM jsonb_array_elements(changes))<>jsonb_array_length(changes) THEN
    RAISE EXCEPTION USING ERRCODE='P0260',MESSAGE='duplicate process price line';
  END IF;
  FOR line IN SELECT * FROM native_effective_item_process_lines
    WHERE store_id=target_store AND intake_id=target_intake AND item_id=target_item ORDER BY line_seq LOOP
    before_terms:=native_process_price_terms(line);
    SELECT value INTO proposed FROM jsonb_array_elements(changes) WHERE (value->>'processLineId')::uuid=line.id;
    IF proposed IS NOT NULL THEN
      after_terms:=native_process_manual_price_terms((proposed->>'newListPriceWon')::numeric::integer,line.discount_basis_points);
      IF ROW(after_terms->'listPriceWon',after_terms->'discountWon',after_terms->'finalPriceWon')
        IS DISTINCT FROM ROW(before_terms->'listPriceWon',before_terms->'discountWon',before_terms->'finalPriceWon')
        OR line.is_starting_price THEN
        plans:=plans||jsonb_build_array(jsonb_build_object('processLineId',line.id,'previousOverrideId',line.override_id,
          'before',before_terms,'after',after_terms));
      ELSE after_terms:=before_terms; END IF;
    ELSE after_terms:=before_terms; END IF;
    terms:=after_terms;
    IF line.role='BASE' THEN base_terms:=terms; base_mode:=line.method_pricing_mode; END IF;
    known:=known AND terms->>'listPriceWon' IS NOT NULL;
    base_known:=base_known AND terms->>'basePriceWon' IS NOT NULL;
    surcharge_known:=surcharge_known AND terms->>'surchargeWon' IS NOT NULL;
    starting:=starting OR (terms->>'isStartingPrice')::boolean;
    subtotal:=subtotal+COALESCE((terms->>'listPriceWon')::bigint,0);
    discount:=discount+COALESCE((terms->>'discountWon')::bigint,0);
    total:=total+COALESCE((terms->>'finalPriceWon')::bigint,0);
    base_sum:=base_sum+COALESCE((terms->>'basePriceWon')::bigint,0);
    surcharge_sum:=surcharge_sum+COALESCE((terms->>'surchargeWon')::bigint,0);
  END LOOP;
  n:=jsonb_array_length(plans);
  IF n=0 OR base_terms IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0260',MESSAGE='no process price change'; END IF;
  before_item:=native_intake_addition_item_snapshot(physical);
  after_item:=before_item||jsonb_build_object(
    'pricing_override_won_snapshot',CASE WHEN base_terms->>'manualPriceWon' IS NOT NULL OR base_mode='REPLACE' THEN (base_terms->>'listPriceWon')::integer ELSE NULL END,
    'pricing_override_source',CASE WHEN base_terms->>'manualPriceWon' IS NOT NULL THEN 'MANUAL' WHEN base_mode='REPLACE' THEN 'METHOD' ELSE NULL END,
    'base_price_won_snapshot',CASE WHEN base_known THEN base_sum ELSE NULL END,
    'surcharge_won_snapshot',CASE WHEN surcharge_known THEN surcharge_sum ELSE NULL END,
    'list_price_won_snapshot',CASE WHEN known THEN subtotal ELSE NULL END,
    'discount_won_snapshot',CASE WHEN known THEN discount ELSE NULL END,
    'final_price_won_snapshot',CASE WHEN known THEN total ELSE NULL END,'price_is_starting_snapshot',starting);
  SELECT COALESCE(sum(CASE WHEN i.id=target_item THEN (after_item->>'list_price_won_snapshot')::bigint ELSE i.list_price_won_snapshot END),0),
    COALESCE(sum(CASE WHEN i.id=target_item THEN (after_item->>'discount_won_snapshot')::bigint ELSE i.discount_won_snapshot END),0),
    COALESCE(bool_and(CASE WHEN i.id=target_item THEN after_item->>'list_price_won_snapshot' IS NOT NULL ELSE i.list_price_won_snapshot IS NOT NULL END),true),
    COALESCE(bool_or(CASE WHEN i.id=target_item THEN starting ELSE i.price_is_starting_snapshot END),false)
    INTO header_subtotal,header_discount,header_known,header_starting FROM laundry_items i
    WHERE i.store_id=target_store AND i.intake_id=target_intake AND i.cancelled_at IS NULL;
  header_total:=header_subtotal-header_discount+parent.service_fee_won;
  IF greatest(subtotal,discount,total,base_sum,surcharge_sum,header_subtotal,header_discount,header_total)>2147483647
    OR least(header_subtotal,header_discount,header_total)<0 THEN
    RAISE EXCEPTION USING ERRCODE='P0260',MESSAGE='process price aggregate out of range';
  END IF;
  projected:=jsonb_populate_record(physical,after_item);
  before_price:=native_intake_price_snapshot(target_store,target_intake);
  SELECT jsonb_build_object('intake',jsonb_build_array(parent.id,parent.price_catalog_version_id,
    header_subtotal,parent.discount_basis_points,header_discount,parent.service_fee_won,header_total,header_known,header_starting),
    'items',jsonb_agg(CASE WHEN i.id=target_item THEN native_process_item_price_line(projected,plans)
      ELSE native_intake_item_price_line(i) END ORDER BY i.id)) INTO after_price
    FROM laundry_items i WHERE i.store_id=target_store AND i.intake_id=target_intake AND i.cancelled_at IS NULL;
  RETURN jsonb_build_object('beforePrice',before_price,'afterPrice',after_price,'beforeItem',before_item,'afterItem',after_item,'lines',plans);
END;
$_$;

CREATE OR REPLACE FUNCTION public.native_product_group_history_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'P0374', MESSAGE = 'product group history is append only';
END;
$$;

CREATE OR REPLACE FUNCTION public.native_product_group_row_is_uncommitted(row_xmin xid) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
DECLARE current_id bigint:=txid_current(); row_id bigint:=row_xmin::text::bigint;
  current_low bigint:=mod(current_id,4294967296); full_id bigint;
BEGIN
  full_id:=current_id-current_low+row_id;
  IF row_id-current_low>2147483648 THEN full_id:=full_id-4294967296;
  ELSIF current_low-row_id>2147483648 THEN full_id:=full_id+4294967296; END IF;
  RETURN pg_xact_status(full_id::text::xid8)='in progress';
END $$;

CREATE OR REPLACE FUNCTION public.note_intake_created() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- S5 U5: marks an intake row as created by the current transaction, so its creation price head
  -- can prove it is written in that transaction. The mark is transaction-local: a rolled-back savepoint drops it, a
  -- released one keeps it, and it ends with the transaction. (A row's xmin cannot show this inside a savepoint.)
  PERFORM set_config('counter.created_intakes',
    COALESCE(current_setting('counter.created_intakes', true), '') || NEW.store_id::text || ':' || NEW.id::text || ';', true);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.physical_tag_source_ref_valid(kind text, value jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $_$
  SELECT CASE WHEN jsonb_typeof(value) <> 'object' THEN false ELSE coalesce(
    CASE kind
      WHEN 'ONLINE_INTAKE' THEN
        value - ARRAY['createKey']::text[] = '{}'::jsonb
        AND jsonb_typeof(value->'createKey') = 'string'
        AND value->>'createKey' ~ '^[A-Za-z0-9._:-]{8,200}$'
      WHEN 'OFFLINE_B4' THEN
        value - ARRAY['requestId','originalSha256']::text[] = '{}'::jsonb
        AND jsonb_typeof(value->'requestId') = 'string'
        AND value->>'requestId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND jsonb_typeof(value->'originalSha256') = 'string'
        AND value->>'originalSha256' ~ '^[a-f0-9]{64}$'
      WHEN 'CORRECTION' THEN
        value - ARRAY['operationKey']::text[] = '{}'::jsonb
        AND jsonb_typeof(value->'operationKey') = 'string'
        AND value->>'operationKey' ~ '^[A-Za-z0-9._:-]{8,200}$'
      ELSE false
    END, false) END
$_$;

CREATE OR REPLACE FUNCTION public.prepare_native_group_price_correction() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; plan jsonb; changes jsonb; ledger text;
BEGIN
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  IF parent.id IS NULL OR parent.customer_id IS DISTINCT FROM NEW.customer_id OR parent.version IS DISTINCT FROM NEW.before_version
    OR NEW.recorded_at<=parent.updated_at THEN RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group correction revision stale'; END IF;
  SELECT count(*)::text INTO ledger FROM native_payment_allocations WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id;
  IF ledger IS DISTINCT FROM NEW.expected_payment_ledger_revision THEN
    RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group correction payment revision stale'; END IF;
  IF EXISTS(SELECT 1 FROM native_intake_product_group_price_corrections WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current())
    OR EXISTS(SELECT 1 FROM native_intake_process_price_corrections WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current())
    OR EXISTS(SELECT 1 FROM native_intake_cancellations WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current())
    OR EXISTS(SELECT 1 FROM native_intake_process_additions WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current())
    OR EXISTS(SELECT 1 FROM native_intake_item_additions WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current())
    OR EXISTS(SELECT 1 FROM native_legacy_item_price_corrections WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current()) THEN
    RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='one price operation per intake transaction'; END IF;
  SELECT jsonb_agg(jsonb_build_object('targetKind',value->'targetKind','targetKey',value->'targetKey')
    ||(value->'after')-ARRAY['priceRevision','basisFingerprint']) INTO changes FROM jsonb_array_elements(NEW.planned_lines);
  plan:=native_group_price_correction_plan(NEW.store_id,NEW.intake_id,NEW.group_id,changes);
  IF ROW(NEW.before_price,NEW.after_price,NEW.before_intake,NEW.planned_lines)
    IS DISTINCT FROM ROW(plan->'beforePrice',plan->'afterPrice',plan->'beforeIntake',plan->'lines') THEN
    RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group correction plan differs from current facts'; END IF;
  NEW.transaction_id:=txid_current(); RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.prepare_native_group_price_override() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE header native_intake_product_group_price_corrections%ROWTYPE; planned jsonb;
BEGIN
  SELECT * INTO header FROM native_intake_product_group_price_corrections WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id
    AND group_id=NEW.group_id AND id=NEW.correction_id;
  SELECT value INTO planned FROM jsonb_array_elements(header.planned_lines)
    WHERE value->>'targetKind'=NEW.target_kind AND value->>'targetKey'=NEW.target_key;
  IF header.id IS NULL OR header.transaction_id<>txid_current() OR planned IS NULL
    OR NEW.before_decision IS DISTINCT FROM planned->'before' OR NEW.after_decision IS DISTINCT FROM planned->'after'
    OR NEW.price_revision IS DISTINCT FROM (planned->'after'->>'priceRevision')::bigint
    OR NEW.recorded_at IS DISTINCT FROM header.recorded_at THEN
    RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group price override must match its exact correction'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.prepare_native_handoff_auto_completion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE item laundry_items%ROWTYPE; parent laundry_intakes%ROWTYPE; completion status_events%ROWTYPE;
  tag_count integer; current_tag uuid;
BEGIN
  IF NEW.completion_source<>'HANDOFF_AUTO_COMPLETE' THEN RETURN NEW; END IF;
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  SELECT * INTO item FROM laundry_items
    WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND id=NEW.laundry_item_id FOR UPDATE;
  PERFORM id FROM tag_assignments WHERE store_id=NEW.store_id AND laundry_item_id=NEW.laundry_item_id
    AND released_at IS NULL ORDER BY id FOR UPDATE;
  SELECT count(*)::integer,min(id::text)::uuid INTO tag_count,current_tag FROM tag_assignments
    WHERE store_id=NEW.store_id AND laundry_item_id=NEW.laundry_item_id AND released_at IS NULL;
  SELECT * INTO completion FROM status_events
    WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND laundry_item_id=NEW.laundry_item_id
      AND id=NEW.completion_status_event_id;
  IF parent.id IS NULL OR item.id IS NULL OR parent.intake_state<>'CONFIRMED'
    OR parent.cancelled_at IS NOT NULL OR item.cancelled_at IS NOT NULL
    OR parent.hold_state<>'NONE' OR item.hold_state<>'NONE'
    OR item.work_state NOT IN ('READY','IN_PROCESS') OR item.completed_at IS NOT NULL
    OR item.custody_state<>'STORE' OR item.handed_off_at IS NOT NULL OR item.shipped_at IS NOT NULL
    OR item.handoff_revision<>0 OR item.storage_revision<>0
    OR item.storage_location_id IS NOT NULL OR item.stored_at IS NOT NULL
    OR coalesce(item.handoff_method_override,parent.outbound_handoff_method)='ORDERHUB_DELIVERY'
    OR tag_count<>1 OR current_tag IS DISTINCT FROM NEW.tag_assignment_id
    OR native_item_work_checklist_pending_count(NEW.store_id,item.id)<>0
    OR NEW.auto_complete_transaction_id IS DISTINCT FROM txid_current()
    OR NEW.item_updated_at_before IS DISTINCT FROM item.updated_at
    OR NEW.intake_version_before IS DISTINCT FROM parent.version
    OR NEW.payment_state_snapshot IS DISTINCT FROM parent.payment_state
    OR NOT isfinite(NEW.occurred_at) OR NEW.occurred_at<parent.created_at
    OR NEW.occurred_at>clock_timestamp()+interval '10 minutes'
    OR (NEW.auto_complete_request->>'itemId') IS DISTINCT FROM item.id::text
    OR (NEW.auto_complete_request->>'intakeId') IS DISTINCT FROM parent.id::text
    OR (NEW.auto_complete_request->>'customerId') IS DISTINCT FROM parent.customer_id::text
    OR (NEW.auto_complete_request->>'operationKey') IS DISTINCT FROM NEW.idempotency_key
    OR (NEW.auto_complete_request->>'deviceRecordedAt')::timestamptz IS DISTINCT FROM NEW.occurred_at
    OR completion.id IS NULL OR completion.event_type<>'ITEM_COMPLETED'
    OR completion.occurred_at IS DISTINCT FROM NEW.occurred_at
    OR (completion.before_state->>'workState') IS DISTINCT FROM item.work_state::text
    OR (completion.after_state->>'workState') IS DISTINCT FROM 'COMPLETED'
    OR (completion.after_state->>'source') IS DISTINCT FROM 'HANDOFF_AUTO_COMPLETE'
    OR (completion.after_state->>'completedAt')::timestamptz IS DISTINCT FROM NEW.occurred_at THEN
    RAISE EXCEPTION USING ERRCODE='P0510',MESSAGE='auto-completion handoff evidence differs from active locked item';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.prepare_native_intake_cancellation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; plan jsonb; ledger text;
BEGIN
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  PERFORM id FROM laundry_items WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id ORDER BY id FOR UPDATE;
  PERFORM tag.id FROM tag_assignments tag JOIN laundry_items item ON item.store_id=tag.store_id AND item.id=tag.laundry_item_id
    WHERE item.store_id=NEW.store_id AND item.intake_id=NEW.intake_id ORDER BY tag.id FOR UPDATE OF tag;
  IF parent.id IS NULL OR parent.customer_id IS DISTINCT FROM NEW.customer_id OR parent.version IS DISTINCT FROM NEW.before_version
    OR NEW.recorded_at<=parent.updated_at OR EXISTS(SELECT 1 FROM laundry_items WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND updated_at>=NEW.recorded_at) THEN
    RAISE EXCEPTION USING ERRCODE='P0301',MESSAGE='cancellation intake revision or time stale'; END IF;
  IF EXISTS(SELECT 1 FROM native_intake_cancellations WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current())
    OR EXISTS(SELECT 1 FROM native_intake_item_additions WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current())
    OR EXISTS(SELECT 1 FROM native_intake_process_price_corrections WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current())
    OR EXISTS(SELECT 1 FROM native_intake_process_additions WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current()) THEN
    RAISE EXCEPTION USING ERRCODE='P0302',MESSAGE='one price operation per intake transaction'; END IF;
  SELECT count(*)::text INTO ledger FROM native_payment_allocations WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id;
  IF ledger IS DISTINCT FROM NEW.expected_payment_ledger_revision THEN RAISE EXCEPTION USING ERRCODE='P0301',MESSAGE='cancellation payment revision stale'; END IF;
  plan:=native_intake_cancellation_plan(NEW.store_id,NEW.intake_id,NEW.selected_item_ids);
  IF NEW.before_price IS DISTINCT FROM plan->'beforePrice' OR NEW.after_price IS DISTINCT FROM plan->'afterPrice'
    OR NEW.before_intake IS DISTINCT FROM plan->'beforeIntake' OR NEW.before_items IS DISTINCT FROM plan->'beforeItems'
    OR NEW.before_tags IS DISTINCT FROM plan->'beforeTags' OR to_jsonb(NEW.selected_item_ids) IS DISTINCT FROM plan->'selectedItemIds' THEN
    RAISE EXCEPTION USING ERRCODE='P0302',MESSAGE='cancellation plan differs from current facts'; END IF;
  NEW.transaction_id:=txid_current(); RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.prepare_native_intake_item_addition() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE i laundry_intakes%ROWTYPE; line jsonb; item laundry_items%ROWTYPE; max_seq integer;
  n integer:=0; added_subtotal bigint:=0; added_discount bigint:=0; complete boolean:=true;
  starting boolean:=false; expected_after jsonb; expected_items jsonb; previous_id uuid;
BEGIN
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO i FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  IF NOT FOUND OR i.customer_id<>NEW.customer_id OR i.intake_state<>'CONFIRMED' OR i.cancelled_at IS NOT NULL
    OR i.version<>NEW.before_version OR NEW.before_price IS DISTINCT FROM native_intake_price_snapshot(NEW.store_id,NEW.intake_id) THEN
    RAISE EXCEPTION USING ERRCODE='P0231', MESSAGE='item addition before snapshot stale';
  END IF;
  IF EXISTS(SELECT 1 FROM native_intake_item_additions a WHERE a.store_id=NEW.store_id
    AND a.intake_id=NEW.intake_id AND a.transaction_id=txid_current()) THEN
    RAISE EXCEPTION 'only one ADD_ITEMS per intake and transaction';
  END IF;
  SELECT id INTO previous_id FROM native_intake_item_additions
    WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id ORDER BY after_version DESC LIMIT 1;
  IF NEW.previous_addition_id IS DISTINCT FROM previous_id THEN RAISE EXCEPTION 'item addition chain stale'; END IF;
  IF NOT EXISTS(SELECT 1 FROM price_catalog_versions v WHERE v.store_id=NEW.store_id
    AND v.id=NEW.added_catalog_version_id AND v.is_active) THEN RAISE EXCEPTION 'item addition catalog invalid'; END IF;
  SELECT COALESCE(MAX(item_seq),0) INTO max_seq FROM laundry_items WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id;
  FOR line IN SELECT value FROM jsonb_array_elements(NEW.planned_items) LOOP
    n:=n+1;
    item:=jsonb_populate_record(NULL::laundry_items,line->'item');
    IF native_intake_addition_item_snapshot(item) IS DISTINCT FROM line->'item'
      OR item.id IS NULL OR item.item_seq<>max_seq+n OR item.item_name IS NULL
      OR (line->>'tagId')::uuid IS NULL OR COALESCE(line->>'tagLabel','') !~ '^[0-9]{2}-[0-9]{3}$'
      OR EXISTS(SELECT 1 FROM laundry_items existing WHERE existing.id=item.id)
      OR EXISTS(SELECT 1 FROM tag_assignments tag WHERE tag.id=(line->>'tagId')::uuid
        OR (tag.store_id=NEW.store_id AND upper(btrim(tag.tag_label))=upper(btrim(line->>'tagLabel')))) THEN
      RAISE EXCEPTION 'item addition planned item or tag invalid';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM price_catalog_items c WHERE c.id=item.catalog_item_id AND c.store_id=NEW.store_id
      AND c.catalog_version_id=NEW.added_catalog_version_id AND c.is_active) THEN
      RAISE EXCEPTION 'item addition planned catalog item invalid';
    END IF;
    IF item.laundry_method_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM laundry_methods m
      WHERE m.id=item.laundry_method_id AND m.store_id=NEW.store_id) THEN RAISE EXCEPTION 'item addition method invalid'; END IF;
    IF (item.list_price_won_snapshot IS NULL) IS DISTINCT FROM (item.discount_won_snapshot IS NULL)
      OR (item.list_price_won_snapshot IS NULL) IS DISTINCT FROM (item.final_price_won_snapshot IS NULL)
      OR item.list_price_won_snapshot<0 OR item.discount_won_snapshot<0 OR item.final_price_won_snapshot<0
      OR item.final_price_won_snapshot IS DISTINCT FROM item.list_price_won_snapshot-item.discount_won_snapshot THEN
      RAISE EXCEPTION 'item addition price arithmetic invalid';
    END IF;
    added_subtotal:=added_subtotal+COALESCE(item.list_price_won_snapshot,0);
    added_discount:=added_discount+COALESCE(item.discount_won_snapshot,0);
    complete:=complete AND item.list_price_won_snapshot IS NOT NULL;
    starting:=starting OR COALESCE(item.price_is_starting_snapshot,false);
  END LOOP;
  IF (SELECT COUNT(DISTINCT value->'item'->>'id') FROM jsonb_array_elements(NEW.planned_items))<>n
    OR (SELECT COUNT(DISTINCT value->>'tagId') FROM jsonb_array_elements(NEW.planned_items))<>n
    OR (SELECT COUNT(DISTINCT value->>'tagLabel') FROM jsonb_array_elements(NEW.planned_items))<>n THEN
    RAISE EXCEPTION 'item addition duplicate planned identifiers';
  END IF;
  SELECT jsonb_agg(price ORDER BY price->>0) INTO expected_items FROM (
    SELECT value AS price FROM jsonb_array_elements(NEW.before_price->'items')
    UNION ALL SELECT native_intake_item_price_line(jsonb_populate_record(NULL::laundry_items,value->'item'))
      FROM jsonb_array_elements(NEW.planned_items)
  ) prices;
  expected_after:=jsonb_build_object('intake',jsonb_build_array(i.id,i.price_catalog_version_id,
    i.subtotal_won::bigint+added_subtotal,i.discount_basis_points,i.discount_won::bigint+added_discount,
    i.service_fee_won,i.total_won::bigint+added_subtotal-added_discount,
    i.pricing_complete AND complete,i.pricing_has_starting_price OR starting),'items',expected_items);
  IF NEW.after_price IS DISTINCT FROM expected_after THEN RAISE EXCEPTION 'item addition after snapshot invalid'; END IF;
  NEW.transaction_id:=txid_current();
  RETURN NEW;
END;
$_$;

CREATE OR REPLACE FUNCTION public.prepare_native_item_process_line() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; physical laundry_items%ROWTYPE; planned native_item_process_lines%ROWTYPE;
BEGIN
  IF TG_OP='INSERT' AND to_regprocedure('public.counter_offline_intake_plan_row(text,jsonb)') IS NOT NULL THEN
    IF public.counter_offline_intake_plan_row('native_item_process_lines',to_jsonb(NEW)) THEN RETURN NEW; END IF;
  END IF;
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  SELECT * INTO physical FROM laundry_items WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND id=NEW.item_id FOR UPDATE;
  IF physical.id IS NULL OR physical.cancelled_at IS NOT NULL OR physical.shipped_at IS NOT NULL OR physical.custody_state<>'STORE' THEN
    RAISE EXCEPTION USING ERRCODE='P0251',MESSAGE='process line item ownership or state invalid'; END IF;
  IF parent.intake_state='DRAFT' AND parent.cancelled_at IS NULL AND NEW.source_kind='NATIVE_PROCESS' AND NEW.addition_id IS NULL THEN
    NULL;
  ELSE
    SELECT line.* INTO planned FROM native_intake_process_additions p,
      LATERAL jsonb_populate_recordset(NULL::native_item_process_lines,p.planned_lines) line
      WHERE p.store_id=NEW.store_id AND p.intake_id=NEW.intake_id AND p.item_id=NEW.item_id AND p.id=NEW.addition_id
        AND p.transaction_id=txid_current() AND line.id=NEW.id;
    IF NOT FOUND OR to_jsonb(planned) IS DISTINCT FROM to_jsonb(NEW) THEN
      RAISE EXCEPTION USING ERRCODE='P0251',MESSAGE='confirmed process insert requires exact addition plan'; END IF;
    IF NEW.source_kind='ORIGINAL_ITEM_SNAPSHOT' THEN RETURN NEW; END IF;
  END IF;
  IF NEW.catalog_item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM price_catalog_items c JOIN price_catalog_versions v ON v.id=c.catalog_version_id AND v.store_id=c.store_id
    WHERE c.store_id=NEW.store_id AND c.id=NEW.catalog_item_id AND c.catalog_version_id=NEW.catalog_version_id
      AND c.revision=NEW.catalog_revision AND c.item_name=NEW.catalog_item_name AND c.is_active AND v.is_active) THEN
    RAISE EXCEPTION USING ERRCODE='P0251',MESSAGE='process line catalog snapshot stale'; END IF;
  IF NEW.laundry_method_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM laundry_methods m WHERE m.store_id=NEW.store_id AND m.id=NEW.laundry_method_id
    AND m.revision=NEW.method_revision AND m.name=NEW.laundry_method_name AND m.pricing_mode=NEW.method_pricing_mode AND m.is_active) THEN
    RAISE EXCEPTION USING ERRCODE='P0251',MESSAGE='process line method snapshot stale'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.prepare_native_item_work_checklist_event() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; physical laundry_items%ROWTYPE; revision bigint; tag uuid; tags integer;
BEGIN
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  SELECT * INTO physical FROM laundry_items WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND id=NEW.item_id FOR UPDATE;
  IF physical.id IS NULL OR parent.id IS NULL OR parent.intake_state<>'CONFIRMED' OR parent.cancelled_at IS NOT NULL
    OR parent.hold_state<>'NONE' OR physical.hold_state<>'NONE' OR physical.cancelled_at IS NOT NULL
    OR physical.work_state='COMPLETED' OR physical.completed_at IS NOT NULL OR physical.custody_state<>'STORE'
    OR physical.shipped_at IS NOT NULL OR physical.handed_off_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='P0441',MESSAGE='item work checklist requires an eligible native store-held item';
  END IF;
  PERFORM id FROM tag_assignments WHERE store_id=NEW.store_id AND laundry_item_id=NEW.item_id ORDER BY id FOR UPDATE;
  SELECT count(*)::integer,(array_agg(id ORDER BY id))[1] INTO tags,tag FROM tag_assignments
    WHERE store_id=NEW.store_id AND laundry_item_id=NEW.item_id AND released_at IS NULL;
  PERFORM id FROM native_item_process_lines WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND item_id=NEW.item_id ORDER BY id FOR UPDATE;
  SELECT coalesce(max(checklist_revision),0) INTO revision FROM native_item_work_checklist_events
    WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND item_id=NEW.item_id;
  IF NEW.transaction_id<>txid_current() OR parent.version<>NEW.intake_version OR physical.updated_at<>NEW.before_item_updated_at
    OR tags<>1 OR tag<>NEW.active_tag_id OR revision<>NEW.before_checklist_revision
    OR cardinality(NEW.selected_process_ids)<>(SELECT count(DISTINCT id) FROM unnest(NEW.selected_process_ids) id)
    OR EXISTS(SELECT 1 FROM unnest(NEW.selected_process_ids) AS selected(process_id) WHERE NOT EXISTS(
      SELECT 1 FROM native_item_process_lines p WHERE p.store_id=NEW.store_id AND p.intake_id=NEW.intake_id AND p.item_id=NEW.item_id AND p.id=selected.process_id)) THEN
    RAISE EXCEPTION USING ERRCODE='P0441',MESSAGE='item work checklist snapshot changed';
  END IF;
  -- Shared garment commands already compare this timestamp. No garment state,
  -- intake version, amount, process snapshot, tag, payment or outbox is changed.
  UPDATE laundry_items SET updated_at=NEW.recorded_at WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND id=NEW.item_id;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.prepare_native_item_work_checklist_line() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE event native_item_work_checklist_events%ROWTYPE; previous text;
BEGIN
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO event FROM native_item_work_checklist_events WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id
    AND item_id=NEW.item_id AND id=NEW.event_id AND checklist_revision=NEW.checklist_revision;
  SELECT progress INTO previous FROM native_item_work_checklist_event_lines WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id
    AND item_id=NEW.item_id AND process_id=NEW.process_id AND checklist_revision<NEW.checklist_revision ORDER BY checklist_revision DESC LIMIT 1;
  IF event.id IS NULL OR event.transaction_id<>txid_current() OR NOT NEW.process_id=ANY(event.selected_process_ids)
    OR NEW.before_progress IS DISTINCT FROM previous
    OR ((event.action='ENROLL' AND previous IS NULL AND NEW.progress='PENDING')
      OR (event.action='COMPLETE' AND previous='PENDING' AND NEW.progress='DONE')
      OR (event.action='REOPEN' AND previous='DONE' AND NEW.progress='PENDING')) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='P0441',MESSAGE='illegal item work checklist transition';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.prepare_native_legacy_item_price_correction() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  parent laundry_intakes%ROWTYPE;
  plan jsonb;
  payment_revision text;
BEGIN
  PERFORM id FROM stores WHERE id = NEW.store_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0350', MESSAGE = 'legacy item price store not found';
  END IF;

  SELECT * INTO parent
  FROM laundry_intakes
  WHERE store_id = NEW.store_id AND id = NEW.intake_id
  FOR UPDATE;
  IF NOT FOUND OR parent.customer_id IS DISTINCT FROM NEW.customer_id
    OR parent.version IS DISTINCT FROM NEW.before_version THEN
    RAISE EXCEPTION USING ERRCODE = 'P0351', MESSAGE = 'legacy item intake revision stale';
  END IF;

  PERFORM id FROM laundry_items
  WHERE store_id = NEW.store_id AND intake_id = NEW.intake_id
  ORDER BY id FOR UPDATE;

  SELECT count(*)::text INTO payment_revision
  FROM native_payment_allocations
  WHERE store_id = NEW.store_id AND intake_id = NEW.intake_id;
  IF payment_revision IS DISTINCT FROM NEW.expected_payment_ledger_revision THEN
    RAISE EXCEPTION USING ERRCODE = 'P0351', MESSAGE = 'legacy item payment ledger revision stale';
  END IF;

  plan := native_legacy_item_price_correction_plan(
    NEW.store_id, NEW.intake_id, NEW.item_id, NEW.requested_list_price_won
  );
  IF NEW.change_kind IS DISTINCT FROM plan->>'changeKind'
    OR NEW.previous_correction_id::text IS DISTINCT FROM plan->>'previousCorrectionId'
    OR NEW.expected_item_price_revision IS DISTINCT FROM (plan->>'expectedItemPriceRevision')::bigint
    OR NEW.item_price_revision IS DISTINCT FROM (plan->>'itemPriceRevision')::bigint
    OR NEW.requested_list_price_won IS DISTINCT FROM (plan->>'requestedListPriceWon')::integer
    OR NEW.before_price IS DISTINCT FROM plan->'beforePrice'
    OR NEW.after_price IS DISTINCT FROM plan->'afterPrice'
    OR NEW.before_item IS DISTINCT FROM plan->'beforeItem'
    OR NEW.after_item IS DISTINCT FROM plan->'afterItem' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0352', MESSAGE = 'legacy item price plan differs from current facts';
  END IF;

  IF NEW.recorded_at <= parent.updated_at OR EXISTS (
    SELECT 1 FROM laundry_items item
    WHERE item.store_id = NEW.store_id
      AND item.intake_id = NEW.intake_id
      AND item.updated_at >= NEW.recorded_at
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0351', MESSAGE = 'legacy item price recorded time stale';
  END IF;

  NEW.transaction_id := txid_current();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_native_no_charge_confirmation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE i laundry_intakes%ROWTYPE; revision bigint;
BEGIN
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO i FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  IF NOT native_no_charge_is_eligible(NEW.store_id,NEW.intake_id) THEN
    RAISE EXCEPTION USING ERRCODE='P0310',MESSAGE='no charge review requires fixed zero and no financial history'; END IF;
  SELECT count(*) INTO revision FROM native_no_charge_confirmations WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id;
  IF i.customer_id IS DISTINCT FROM NEW.customer_id OR i.version IS DISTINCT FROM NEW.intake_version_snapshot
    OR i.payment_state::text IS DISTINCT FROM NEW.legacy_payment_state_snapshot
    OR NEW.price_fingerprint IS DISTINCT FROM native_payment_price_fingerprint(NEW.store_id,NEW.intake_id)
    OR revision IS DISTINCT FROM NEW.expected_review_revision THEN
    RAISE EXCEPTION USING ERRCODE='P0311',MESSAGE='no charge review snapshot stale'; END IF;
  IF native_no_charge_current_confirmation(NEW.store_id,NEW.intake_id) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='P0312',MESSAGE='current no charge review already exists'; END IF;
  NEW.recorded_at:=clock_timestamp(); RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.prepare_native_payment_allocation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  header native_payment_headers%ROWTYPE;
  original native_payment_allocations%ROWTYPE;
  intake laundry_intakes%ROWTYPE;
BEGIN
  SELECT * INTO header FROM native_payment_headers
    WHERE store_id = NEW.store_id AND id = NEW.payment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'native allocation payment not found'; END IF;
  IF header.operation_kind = 'PAYMENT' THEN
    IF NEW.original_allocation_id IS NOT NULL THEN
      RAISE EXCEPTION 'original payment allocation cannot reference another allocation';
    END IF;
    SELECT * INTO intake FROM laundry_intakes
      WHERE store_id = NEW.store_id AND id = NEW.intake_id FOR UPDATE;
    IF NOT FOUND OR NEW.intake_version_snapshot <> intake.version
      OR NEW.charge_total_snapshot_won <> intake.total_won THEN
      RAISE EXCEPTION 'native payment allocation charge snapshot is stale';
    END IF;
  ELSE
    SELECT * INTO original FROM native_payment_allocations
      WHERE store_id = NEW.store_id AND id = NEW.original_allocation_id;
    IF NOT FOUND OR original.payment_id <> header.original_payment_id
      OR original.intake_id <> NEW.intake_id
      OR original.intake_version_snapshot <> NEW.intake_version_snapshot
      OR original.charge_total_snapshot_won <> NEW.charge_total_snapshot_won THEN
      RAISE EXCEPTION 'native reversal allocation must preserve the original target and charge snapshot';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_native_payment_header() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  original native_payment_headers%ROWTYPE;
BEGIN
  -- Match the store-first lock ordering used by native Counter services.
  PERFORM id FROM stores WHERE id = NEW.store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'native payment store not found'; END IF;
  INSERT INTO native_payment_write_guards (store_id, revision)
  VALUES (NEW.store_id, 1)
  ON CONFLICT (store_id) DO UPDATE
    SET revision = native_payment_write_guards.revision + 1;
  NEW.recorded_at := clock_timestamp();
  IF NEW.original_payment_id IS NOT NULL THEN
    SELECT * INTO original FROM native_payment_headers
      WHERE store_id = NEW.store_id AND id = NEW.original_payment_id;
    IF NOT FOUND OR original.operation_kind <> 'PAYMENT' THEN
      RAISE EXCEPTION 'native reversal must reference an original PAYMENT';
    END IF;
    IF NEW.occurred_at < original.occurred_at THEN
      RAISE EXCEPTION 'native reversal cannot precede the original payment';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_native_payment_tender() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  header native_payment_headers%ROWTYPE;
  original native_payment_tenders%ROWTYPE;
BEGIN
  SELECT * INTO header FROM native_payment_headers
    WHERE store_id = NEW.store_id AND id = NEW.payment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'native tender payment not found'; END IF;
  IF header.operation_kind = 'PAYMENT' THEN
    IF NEW.original_tender_id IS NOT NULL THEN
      RAISE EXCEPTION 'original payment tender cannot reference another tender';
    END IF;
  ELSE
    SELECT * INTO original FROM native_payment_tenders
      WHERE store_id = NEW.store_id AND id = NEW.original_tender_id;
    IF NOT FOUND OR original.payment_id <> header.original_payment_id
      OR original.method <> NEW.method THEN
      RAISE EXCEPTION 'native reversal tender must preserve its original payment and method';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_native_process_addition() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; physical laundry_items%ROWTYPE; line native_item_process_lines%ROWTYPE;
  plan jsonb; original_count integer; inserted_count integer:=0; base_count integer:=0; ledger text;
BEGIN
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  SELECT * INTO physical FROM laundry_items WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND id=NEW.item_id FOR UPDATE;
  IF parent.id IS NULL OR parent.customer_id IS DISTINCT FROM NEW.customer_id OR parent.intake_state<>'CONFIRMED'
    OR parent.cancelled_at IS NOT NULL OR parent.version IS DISTINCT FROM NEW.before_version OR physical.id IS NULL
    OR physical.cancelled_at IS NOT NULL OR physical.shipped_at IS NOT NULL OR physical.handed_off_at IS NOT NULL OR physical.completed_at IS NOT NULL
    OR physical.custody_state<>'STORE' OR physical.work_state NOT IN ('NOT_INSPECTED','READY','IN_PROCESS') THEN
    RAISE EXCEPTION USING ERRCODE='P0291',MESSAGE='process addition target or revision stale'; END IF;
  -- S5 ⑨c: a share-locked item takes no added process, a 0 won one included (its list price would not change).
  IF native_discount_share_item_locked(physical) THEN
    RAISE EXCEPTION USING ERRCODE='P0541',MESSAGE='discount share item price is locked'; END IF;
  IF EXISTS(SELECT 1 FROM native_intake_item_additions WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current())
    OR EXISTS(SELECT 1 FROM native_intake_process_price_corrections WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current())
    OR EXISTS(SELECT 1 FROM native_intake_process_additions WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND transaction_id=txid_current()) THEN
    RAISE EXCEPTION USING ERRCODE='P0291',MESSAGE='one price operation per intake transaction'; END IF;
  SELECT count(*)::text INTO ledger FROM native_payment_allocations WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id;
  IF ledger IS DISTINCT FROM NEW.expected_payment_ledger_revision THEN RAISE EXCEPTION USING ERRCODE='P0291',MESSAGE='process addition payment revision stale'; END IF;
  SELECT count(*)::integer INTO original_count FROM native_item_process_lines WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND item_id=NEW.item_id;
  FOR line IN SELECT * FROM jsonb_populate_recordset(NULL::native_item_process_lines,NEW.planned_lines) ORDER BY line_seq LOOP
    inserted_count:=inserted_count+1;
    IF ROW(line.store_id,line.intake_id,line.item_id,line.addition_id,line.line_seq) IS DISTINCT FROM ROW(NEW.store_id,NEW.intake_id,NEW.item_id,NEW.id,original_count+inserted_count)
      OR line.created_at IS DISTINCT FROM NEW.recorded_at THEN RAISE EXCEPTION USING ERRCODE='P0292',MESSAGE='process addition line ownership invalid'; END IF;
    IF line.source_kind='ORIGINAL_ITEM_SNAPSHOT' THEN
      base_count:=base_count+1;
      IF original_count<>0 OR line.role<>'BASE' OR (to_jsonb(line)-ARRAY['created_at','addition_id'])
        IS DISTINCT FROM (native_process_addition_base_line(NEW.store_id,NEW.intake_id,NEW.item_id,line.id)-ARRAY['created_at','addition_id']) THEN
        RAISE EXCEPTION USING ERRCODE='P0292',MESSAGE='captured base must equal original item snapshot'; END IF;
    ELSIF line.source_kind<>'NATIVE_PROCESS' OR line.role<>'ADDITIONAL' THEN RAISE EXCEPTION USING ERRCODE='P0292',MESSAGE='only additional native lines may be appended'; END IF;
  END LOOP;
  IF original_count+inserted_count>11 OR inserted_count-base_count<1 OR base_count<>(CASE WHEN original_count=0 THEN 1 ELSE 0 END) THEN
    RAISE EXCEPTION USING ERRCODE='P0292',MESSAGE='process addition count or base invalid'; END IF;
  plan:=native_process_addition_plan(NEW.store_id,NEW.intake_id,NEW.item_id,NEW.planned_lines);
  IF NEW.before_price IS DISTINCT FROM plan->'beforePrice' OR NEW.after_price IS DISTINCT FROM plan->'afterPrice'
    OR NEW.before_item IS DISTINCT FROM plan->'beforeItem' OR NEW.after_item IS DISTINCT FROM plan->'afterItem' THEN
    RAISE EXCEPTION USING ERRCODE='P0292',MESSAGE='process addition plan differs from current projection'; END IF;
  NEW.transaction_id:=txid_current(); RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.prepare_native_process_price_correction() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; physical laundry_items%ROWTYPE; changes jsonb; plan jsonb; ledger text;
BEGIN
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  IF NOT FOUND OR parent.customer_id<>NEW.customer_id OR parent.version<>NEW.before_version THEN
    RAISE EXCEPTION USING ERRCODE='P0261',MESSAGE='process price revision stale';
  END IF;
  SELECT * INTO physical FROM laundry_items WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND id=NEW.item_id FOR UPDATE;
  -- S5 ⑨c: a share-locked item takes no process price correction, one that keeps its list price included.
  IF FOUND AND native_discount_share_item_locked(physical) THEN
    RAISE EXCEPTION USING ERRCODE='P0541',MESSAGE='discount share item price is locked';
  END IF;
  IF EXISTS (SELECT 1 FROM native_intake_process_price_corrections WHERE store_id=NEW.store_id
      AND intake_id=NEW.intake_id AND transaction_id=txid_current())
    OR EXISTS (SELECT 1 FROM native_intake_item_additions WHERE store_id=NEW.store_id
      AND intake_id=NEW.intake_id AND transaction_id=txid_current()) THEN
    RAISE EXCEPTION USING ERRCODE='P0261',MESSAGE='one price operation per intake transaction';
  END IF;
  SELECT count(*)::text INTO ledger FROM native_payment_allocations WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id;
  IF ledger IS DISTINCT FROM NEW.expected_payment_ledger_revision THEN
    RAISE EXCEPTION USING ERRCODE='P0261',MESSAGE='process price payment ledger stale';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('processLineId',value->'processLineId','newListPriceWon',value->'after'->'listPriceWon'))
    INTO changes FROM jsonb_array_elements(NEW.planned_lines);
  plan:=native_process_price_correction_plan(NEW.store_id,NEW.intake_id,NEW.item_id,changes);
  IF ROW(NEW.before_price,NEW.after_price,NEW.before_item,NEW.after_item,NEW.planned_lines)
    IS DISTINCT FROM ROW(plan->'beforePrice',plan->'afterPrice',plan->'beforeItem',plan->'afterItem',plan->'lines') THEN
    RAISE EXCEPTION USING ERRCODE='P0261',MESSAGE='process price plan stale or invalid';
  END IF;
  NEW.transaction_id:=txid_current();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_native_process_price_override() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE plan native_intake_process_price_corrections%ROWTYPE; expected jsonb; current_line native_effective_item_process_lines%ROWTYPE;
BEGIN
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO plan FROM native_intake_process_price_corrections WHERE store_id=NEW.store_id
    AND intake_id=NEW.intake_id AND item_id=NEW.item_id AND id=NEW.correction_id AND transaction_id=txid_current();
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0262',MESSAGE='process override requires current transaction plan'; END IF;
  SELECT value INTO expected FROM jsonb_array_elements(plan.planned_lines) WHERE value->>'processLineId'=NEW.process_line_id::text;
  SELECT * INTO current_line FROM native_effective_item_process_lines WHERE store_id=NEW.store_id
    AND intake_id=NEW.intake_id AND item_id=NEW.item_id AND id=NEW.process_line_id;
  IF NOT FOUND OR expected IS NULL OR NEW.previous_override_id IS DISTINCT FROM current_line.override_id
    OR NEW.previous_override_id::text IS DISTINCT FROM expected->>'previousOverrideId'
    OR NEW.before_terms IS DISTINCT FROM native_process_price_terms(current_line)
    OR NEW.before_terms IS DISTINCT FROM expected->'before' OR NEW.after_terms IS DISTINCT FROM expected->'after' THEN
    RAISE EXCEPTION USING ERRCODE='P0262',MESSAGE='process override differs from immutable plan';
  END IF;
  NEW.line_revision:=current_line.price_revision+1;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_native_product_template_component() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM price_catalog_items item
    WHERE item.store_id = NEW.store_id
      AND item.catalog_version_id = NEW.catalog_version_id
      AND item.id = NEW.catalog_item_id
      AND item.revision = NEW.catalog_item_revision
      AND item.item_name = NEW.item_name
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0372', MESSAGE = 'product component catalog snapshot stale';
  END IF;
  IF NEW.default_laundry_method_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM laundry_methods method
    WHERE method.store_id = NEW.store_id
      AND method.id = NEW.default_laundry_method_id
      AND method.revision = NEW.default_laundry_method_revision
      AND method.name = NEW.default_laundry_method_label
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0372', MESSAGE = 'product component method snapshot stale';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_native_product_template_revision() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE expected_revision bigint;
BEGIN
  PERFORM id FROM native_product_templates
    WHERE store_id = NEW.store_id AND id = NEW.template_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0371', MESSAGE = 'product template identity missing';
  END IF;
  SELECT COALESCE(MAX(revision), 0) + 1 INTO expected_revision
    FROM native_product_template_revisions
    WHERE store_id = NEW.store_id AND template_id = NEW.template_id;
  IF NEW.revision <> expected_revision THEN
    RAISE EXCEPTION USING ERRCODE = 'P0371', MESSAGE = 'product template revision is not next';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_physical_tag_record() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  parent laundry_intakes%ROWTYPE;
  physical laundry_items%ROWTYPE;
  previous physical_tag_records%ROWTYPE;
BEGIN
  -- Match the existing store -> intake -> item lock order (025/030/044).
  -- The UNIQUE sequence is a second boundary if a concurrent snapshot is stale.
  PERFORM id FROM stores WHERE id = NEW.store_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0491', MESSAGE = 'physical tag store not found';
  END IF;
  SELECT * INTO parent FROM laundry_intakes
    WHERE store_id = NEW.store_id AND id = NEW.intake_id FOR UPDATE;
  SELECT * INTO physical FROM laundry_items
    WHERE store_id = NEW.store_id AND intake_id = NEW.intake_id
      AND id = NEW.laundry_item_id FOR UPDATE;
  IF parent.id IS NULL OR physical.id IS NULL
    OR parent.intake_state <> 'CONFIRMED' OR parent.cancelled_at IS NOT NULL
    OR physical.cancelled_at IS NOT NULL OR physical.custody_state <> 'STORE'
    OR physical.handed_off_at IS NOT NULL OR physical.shipped_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0491',
      MESSAGE = 'physical tag requires an active native store-held item';
  END IF;
  SELECT * INTO previous FROM physical_tag_records
    WHERE store_id = NEW.store_id AND laundry_item_id = NEW.laundry_item_id
      AND slot = NEW.slot ORDER BY seq DESC LIMIT 1;
  IF NEW.seq <> coalesce(previous.seq, 0) + 1
    OR NEW.supersedes_record_id IS DISTINCT FROM previous.id THEN
    RAISE EXCEPTION USING ERRCODE = 'P0491',
      MESSAGE = 'physical tag current record changed';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION public.record_native_item_attributes() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE previous jsonb;
BEGIN
  IF TG_OP='UPDATE' THEN previous:=OLD.attribute_snapshot; END IF;
  IF previous IS DISTINCT FROM NEW.attribute_snapshot THEN
    INSERT INTO native_item_attribute_events(store_id,intake_id,item_id,before_attributes,after_attributes)
      VALUES(NEW.store_id,NEW.intake_id,NEW.id,previous,NEW.attribute_snapshot);
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_item_handoff_event_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'item handoff events are append-only';
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_item_storage_event_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'item storage events are append-only';
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_native_item_option_delete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'hide item options instead of deleting them'; END; $$;

CREATE OR REPLACE FUNCTION public.reject_native_legacy_item_price_history_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'P0354', MESSAGE = 'native legacy item price history is append only';
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_native_payment_history_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'native payment financial records are append-only';
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_native_payment_reflection_history_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = 'P0342',
    MESSAGE = 'native payment reflection hold history is append-only';
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_native_payment_reflection_resolution_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'P0362',
    MESSAGE = 'native payment reflection resolution history is append-only';
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_native_process_price_history_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN RAISE EXCEPTION USING ERRCODE='P0264',MESSAGE='native process price history is append only'; END;
$$;

CREATE OR REPLACE FUNCTION public.reject_physical_tag_history_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'P0492',
    MESSAGE = 'physical tag history is append only';
END
$$;

CREATE OR REPLACE FUNCTION public.valid_counter_delivery_weekdays(days smallint[]) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT days IS NULL OR (
    array_ndims(days) = 1 AND array_lower(days, 1) = 1
    AND cardinality(days) BETWEEN 1 AND 7
    AND NOT EXISTS (SELECT 1 FROM unnest(days) AS value WHERE value IS NULL OR value NOT BETWEEN 0 AND 6)
    AND days = ARRAY(SELECT DISTINCT value FROM unnest(days) AS value ORDER BY value)
  );
$$;

CREATE OR REPLACE FUNCTION public.validate_native_confirmed_portion_payment(target_store uuid, target_payment uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
  header native_payment_headers%ROWTYPE;
  allocation native_payment_allocations%ROWTYPE;
  basis record;
  expected_snapshot jsonb;
  allocation_count bigint;
BEGIN
  SELECT * INTO header FROM native_payment_headers
  WHERE store_id = target_store AND id = target_payment;
  IF NOT FOUND OR header.operation_kind <> 'PAYMENT'
    OR header.charge_basis_mode IS DISTINCT FROM 'CONFIRMED_PORTION'
    OR header.source_reflection_hold_id IS NOT NULL
    OR header.original_payment_id IS NOT NULL
    OR header.external_action_confirmed IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion payment identity invalid';
  END IF;

  SELECT COUNT(*) INTO allocation_count FROM native_payment_allocations
  WHERE store_id = header.store_id AND payment_id = header.id;
  IF allocation_count <> 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion requires one intake allocation';
  END IF;
  SELECT * INTO allocation FROM native_payment_allocations
  WHERE store_id = header.store_id AND payment_id = header.id;
  SELECT * INTO basis FROM native_payment_confirmed_charge_state(
    header.store_id, allocation.intake_id, header.id
  );
  IF NOT FOUND OR basis.intake_active IS DISTINCT FROM true
    OR basis.customer_id IS DISTINCT FROM header.customer_id
    OR allocation.customer_id IS DISTINCT FROM header.customer_id THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion intake ownership invalid';
  END IF;

  expected_snapshot := jsonb_build_object(
    'intakeVersion', basis.intake_version::text,
    'chargeBasisFingerprint', basis.charge_basis_fingerprint,
    'fullPriceFingerprint', basis.full_price_fingerprint,
    'confirmedChargeWon', basis.confirmed_charge_won::text,
    'netRecordedWon', basis.net_recorded_won::text,
    'arithmeticRemainingWon', basis.arithmetic_remaining_won::text,
    'referenceCapacityWon', basis.reference_capacity_won::text,
    'historyCoverageConfirmed', basis.history_coverage_confirmed,
    'ledgerRevision', basis.ledger_revision::text,
    'blockedReasons', basis.blocked_reasons
  );
  IF allocation.confirmed_charge_basis_version IS DISTINCT FROM 1
    OR allocation.confirmed_charge_basis_snapshot IS DISTINCT FROM expected_snapshot
    OR allocation.confirmed_charge_snapshot_won IS DISTINCT FROM basis.confirmed_charge_won
    OR allocation.confirmed_charge_fingerprint_snapshot IS DISTINCT FROM basis.charge_basis_fingerprint
    OR allocation.price_fingerprint_snapshot IS DISTINCT FROM basis.full_price_fingerprint
    OR allocation.intake_version_snapshot IS DISTINCT FROM basis.intake_version
    OR allocation.charge_total_snapshot_won IS DISTINCT FROM basis.full_charge_won
    OR allocation.legacy_payment_state_snapshot IS DISTINCT FROM basis.legacy_payment_state
    OR basis.pricing_snapshot_changed IS DISTINCT FROM false
    OR allocation.amount_won <> header.amount_won
    OR basis.net_recorded_won < 0
    OR basis.net_recorded_won > basis.confirmed_charge_won
    OR allocation.amount_won > basis.arithmetic_remaining_won THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion basis stale or amount exceeds capacity';
  END IF;

  -- First-record confirmation is explicit evidence, not a change to the raw
  -- prior-history snapshot. The original false/history blocker remains audited.
  IF basis.payment_count = 0 THEN
    IF allocation.first_record_confirmation->'confirmedNoUnrecordedHistory'
        IS DISTINCT FROM 'true'::jsonb
      OR (basis.legacy_payment_state <> 'UNPAID' AND length(btrim(COALESCE(
        allocation.first_record_confirmation->>'legacyDifferenceReason', ''
      ))) < 4)
      OR basis.blocked_reasons - 'PAYMENT_HISTORY_UNCONFIRMED' <> '[]'::jsonb THEN
      RAISE EXCEPTION USING ERRCODE = 'P0451',
        MESSAGE = 'ordinary confirmed portion first record confirmation required';
    END IF;
  ELSIF basis.history_coverage_confirmed IS DISTINCT FROM true
    OR allocation.first_record_confirmation IS NOT NULL
    OR basis.blocked_reasons <> '[]'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion history or charge review required';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_native_group_price_correction() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; count_lines integer; ledger text; phase text; snapshot jsonb; summary jsonb;
BEGIN
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id;
  SELECT count(*) INTO count_lines FROM native_intake_product_group_price_overrides WHERE store_id=NEW.store_id AND correction_id=NEW.id;
  SELECT count(*)::text INTO ledger FROM native_payment_allocations WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id;
  IF count_lines<>jsonb_array_length(NEW.planned_lines) OR ledger IS DISTINCT FROM NEW.expected_payment_ledger_revision
    OR NOT native_group_price_correction_intake_update_allowed(jsonb_populate_record(NULL::laundry_intakes,NEW.before_intake),parent)
    OR native_intake_price_snapshot(NEW.store_id,NEW.intake_id) IS DISTINCT FROM NEW.after_price THEN
    RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group price correction must commit exact projection and unchanged payments'; END IF;
  IF NEW.result_body->>'scope' IS DISTINCT FROM 'COUNTER_NATIVE'
    OR NEW.result_body->>'correctionId' IS DISTINCT FROM NEW.id::text
    OR NEW.result_body->>'intakeId' IS DISTINCT FROM NEW.intake_id::text
    OR NEW.result_body->>'groupId' IS DISTINCT FROM NEW.group_id::text
    OR NEW.result_body->>'operationKey' IS DISTINCT FROM NEW.operation_key
    OR NEW.result_body->>'intakeVersion' IS DISTINCT FROM NEW.after_version::text
    OR (NEW.result_body->>'recordedAt')::timestamptz IS DISTINCT FROM NEW.recorded_at
    OR NEW.result_body->'replayed' IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group price correction recorded result identity mismatch';
  END IF;
  FOREACH phase IN ARRAY ARRAY['before','after'] LOOP
    snapshot:=CASE phase WHEN 'before' THEN NEW.before_price ELSE NEW.after_price END;
    summary:=NEW.result_body->phase;
    IF ROW(summary->'activeItemCount',summary->'subtotalWon',summary->'discountWon',summary->'serviceFeeWon',
      summary->'totalWon',summary->'pricingComplete',summary->'hasStartingPrice') IS DISTINCT FROM
      ROW(to_jsonb(jsonb_array_length(snapshot->'items')),snapshot->'intake'->2,snapshot->'intake'->4,snapshot->'intake'->5,
      snapshot->'intake'->6,snapshot->'intake'->7,snapshot->'intake'->8) THEN
      RAISE EXCEPTION USING ERRCODE='P0461',MESSAGE='group price correction recorded result amounts mismatch';
    END IF;
  END LOOP;
  PERFORM validate_native_process_intake(NEW.store_id,NEW.intake_id);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.validate_native_handoff_auto_completion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE item laundry_items%ROWTYPE;
BEGIN
  IF NEW.completion_source<>'HANDOFF_AUTO_COMPLETE' THEN RETURN NULL; END IF;
  SELECT * INTO item FROM laundry_items WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND id=NEW.laundry_item_id;
  IF item.id IS NULL OR item.work_state<>'COMPLETED' OR item.completed_at IS DISTINCT FROM NEW.occurred_at
    OR item.custody_state<>'CUSTOMER' OR item.handed_off_at IS DISTINCT FROM NEW.occurred_at
    OR item.shipped_at IS DISTINCT FROM NEW.occurred_at OR item.handoff_revision<>1 OR item.storage_revision<>1
    OR item.storage_location_id IS NOT NULL OR item.stored_at IS NOT NULL
    OR item.updated_at<NEW.item_updated_at_before THEN
    RAISE EXCEPTION USING ERRCODE='P0510',MESSAGE='auto-completion handoff projection was not applied atomically';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.validate_native_intake_cancellation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE plan native_intake_cancellations%ROWTYPE; parent laundry_intakes%ROWTYPE; original jsonb; actual jsonb; expected jsonb;
  ids uuid[]; ledger text; full_cancel boolean; tags jsonb; items jsonb;
BEGIN
  SELECT * INTO plan FROM native_intake_cancellations WHERE id=NEW.id;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=plan.store_id AND id=plan.intake_id;
  SELECT count(*)::text INTO ledger FROM native_payment_allocations WHERE store_id=plan.store_id AND intake_id=plan.intake_id;
  full_cancel:=jsonb_array_length(plan.after_price->'items')=0;
  IF NOT native_intake_cancellation_intake_update_allowed(jsonb_populate_record(NULL::laundry_intakes,plan.before_intake),parent)
    OR native_intake_price_snapshot(plan.store_id,plan.intake_id) IS DISTINCT FROM plan.after_price
    OR ledger IS DISTINCT FROM plan.expected_payment_ledger_revision THEN
    RAISE EXCEPTION USING ERRCODE='P0303',MESSAGE='cancellation final price or payment mismatch'; END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(item) ORDER BY item.id),'[]'::jsonb) INTO items FROM laundry_items item
    WHERE item.store_id=plan.store_id AND item.intake_id=plan.intake_id;
  IF jsonb_array_length(items)<>jsonb_array_length(plan.before_items) THEN
    RAISE EXCEPTION USING ERRCODE='P0303',MESSAGE='cancellation may not insert or remove physical items'; END IF;
  FOR original IN SELECT value FROM jsonb_array_elements(plan.before_items) LOOP
    SELECT value INTO actual FROM jsonb_array_elements(items) WHERE value->>'id'=original->>'id';
    expected:=original;
    IF (original->>'id')::uuid=ANY(plan.selected_item_ids) THEN expected:=original||jsonb_build_object('cancelled_at',plan.recorded_at,'updated_at',plan.recorded_at); END IF;
    IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION USING ERRCODE='P0303',MESSAGE='cancellation altered unrelated physical item facts'; END IF;
  END LOOP;
  SELECT COALESCE(jsonb_agg(to_jsonb(tag) ORDER BY tag.id),'[]'::jsonb) INTO tags FROM tag_assignments tag
    JOIN laundry_items item ON item.store_id=tag.store_id AND item.id=tag.laundry_item_id
    WHERE item.store_id=plan.store_id AND item.intake_id=plan.intake_id;
  IF jsonb_array_length(tags)<>jsonb_array_length(plan.before_tags) THEN
    RAISE EXCEPTION USING ERRCODE='P0303',MESSAGE='cancellation may not insert or remove tag history'; END IF;
  FOR original IN SELECT value FROM jsonb_array_elements(plan.before_tags) LOOP
    SELECT value INTO actual FROM jsonb_array_elements(tags) WHERE value->>'id'=original->>'id';
    expected:=original;
    IF (original->>'laundry_item_id')::uuid=ANY(plan.selected_item_ids) AND original->>'released_at' IS NULL THEN
      expected:=original||jsonb_build_object('released_at',plan.recorded_at,'release_reason','INTAKE_CANCELLATION'); END IF;
    IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION USING ERRCODE='P0303',MESSAGE='cancellation tag release differs from plan'; END IF;
  END LOOP;
  SELECT array_agg((value->>'itemId')::uuid ORDER BY value->>'itemId') INTO ids FROM jsonb_array_elements(plan.result_body->'selectedItems');
  IF ids IS DISTINCT FROM plan.selected_item_ids OR plan.result_body->>'cancellationId' IS DISTINCT FROM plan.id::text
    OR plan.result_body->>'operationKey' IS DISTINCT FROM plan.operation_key OR plan.result_body->>'intakeId' IS DISTINCT FROM plan.intake_id::text
    OR plan.result_body->>'version' IS DISTINCT FROM plan.after_version::text OR plan.result_body->>'scope' IS DISTINCT FROM 'COUNTER_NATIVE'
    OR (plan.result_body->>'recordedAt')::timestamptz IS DISTINCT FROM plan.recorded_at
    OR plan.result_body->'fullIntakeCancelled' IS DISTINCT FROM to_jsonb(full_cancel) OR plan.result_body->'replayed' IS DISTINCT FROM 'false'::jsonb
    OR plan.result_body->'beforePrice'->>'totalWon' IS DISTINCT FROM plan.before_price->'intake'->>6
    OR plan.result_body->'afterPrice'->>'totalWon' IS DISTINCT FROM plan.after_price->'intake'->>6 THEN
    RAISE EXCEPTION USING ERRCODE='P0303',MESSAGE='cancellation result identity or price mismatch'; END IF;
  IF NOT EXISTS(SELECT 1 FROM status_events WHERE store_id=plan.store_id AND intake_id=plan.intake_id
    AND event_type='INTAKE_ITEMS_CANCELLED' AND idempotency_key='intake.cancellation.v1:'||plan.operation_key
    AND reason=plan.reason AND actor_role='LOCAL_API' AND occurred_at=plan.recorded_at
    AND after_state->>'cancellationId'=plan.id::text) THEN
    RAISE EXCEPTION USING ERRCODE='P0303',MESSAGE='cancellation audit missing'; END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.validate_native_intake_item_addition() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE line jsonb; item laundry_items%ROWTYPE; intake laundry_intakes%ROWTYPE;
BEGIN
  SELECT * INTO intake FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id;
  IF intake.customer_id<>NEW.customer_id OR intake.version<>NEW.after_version OR intake.intake_state<>'CONFIRMED'
    OR intake.cancelled_at IS NOT NULL OR NEW.after_price IS DISTINCT FROM native_intake_price_snapshot(NEW.store_id,NEW.intake_id) THEN
    RAISE EXCEPTION USING ERRCODE='P0233', MESSAGE='item addition final price or version mismatch';
  END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(NEW.planned_items) LOOP
    SELECT * INTO item FROM laundry_items WHERE id=(line->'item'->>'id')::uuid
      AND store_id=NEW.store_id AND intake_id=NEW.intake_id;
    IF NOT FOUND OR native_intake_addition_item_snapshot(item) IS DISTINCT FROM line->'item'
      OR item.work_state<>'READY' OR item.hold_state<>'NONE' OR item.cancelled_at IS NOT NULL
      OR item.completed_at IS NOT NULL OR item.shipped_at IS NOT NULL OR item.custody_state<>'STORE'
      OR item.handed_off_at IS NOT NULL OR item.handoff_revision<>0 OR item.storage_location_id IS NOT NULL
      OR item.stored_at IS NOT NULL OR item.storage_revision<>0 OR item.handoff_method_override IS NOT NULL THEN
      RAISE EXCEPTION 'item addition final item mismatch';
    END IF;
    IF (SELECT COUNT(*) FROM tag_assignments tag WHERE tag.store_id=NEW.store_id
      AND tag.laundry_item_id=item.id AND tag.released_at IS NULL)<>1 OR NOT EXISTS(
      SELECT 1 FROM tag_assignments tag WHERE tag.id=(line->>'tagId')::uuid AND tag.store_id=NEW.store_id
        AND tag.laundry_item_id=item.id AND tag.tag_label=line->>'tagLabel' AND tag.released_at IS NULL) THEN
      RAISE EXCEPTION 'item addition final tag mismatch';
    END IF;
  END LOOP;
  IF NEW.result_body->>'additionId' IS DISTINCT FROM NEW.id::text
    OR NEW.result_body->>'operationKey' IS DISTINCT FROM NEW.operation_key
    OR NEW.result_body->>'intakeId' IS DISTINCT FROM NEW.intake_id::text
    OR (NEW.result_body->>'version')::bigint IS DISTINCT FROM NEW.after_version
    OR NEW.result_body->>'beforeTotalWon' IS DISTINCT FROM NEW.before_price->'intake'->>6
    OR NEW.result_body->>'afterTotalWon' IS DISTINCT FROM NEW.after_price->'intake'->>6
    OR (NEW.result_body->>'addedTotalWon')::bigint IS DISTINCT FROM
      (NEW.after_price->'intake'->>6)::bigint-(NEW.before_price->'intake'->>6)::bigint
    OR NEW.result_body->'addedItems' IS DISTINCT FROM (SELECT jsonb_agg(jsonb_build_object(
      'itemId',value->'item'->>'id','itemName',value->'item'->>'item_name','tagLabel',value->>'tagLabel',
      'finalPriceWon',value->'item'->>'final_price_won_snapshot')
      || CASE WHEN value->'item' ? 'attribute_snapshot'
        THEN jsonb_build_object('attributes',value->'item'->'attribute_snapshot') ELSE '{}'::jsonb END
      || CASE WHEN value->'item' ? 'payment_timing_snapshot'
        THEN jsonb_build_object('paymentTiming',value->'item'->'payment_timing_snapshot') ELSE '{}'::jsonb END ORDER BY ordinal)
      FROM jsonb_array_elements(NEW.planned_items) WITH ORDINALITY planned(value,ordinal)) THEN
    RAISE EXCEPTION 'item addition stored result mismatch';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_native_intake_product_group(target_store uuid, target_intake uuid, target_group uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE g native_intake_product_groups%ROWTYPE; t native_product_template_revisions%ROWTYPE;
  c native_intake_product_group_components%ROWTYPE; tc native_product_template_components%ROWTYPE;
  charge native_intake_product_group_charges%ROWTYPE; template_charge native_product_template_group_charges%ROWTYPE;
  base native_item_process_lines%ROWTYPE; snapshot native_intake_product_group_base_snapshots%ROWTYPE;
  actual_count integer; expected_confirmed bigint:=0; expected_undecided integer:=0; group_amount bigint;
  total_weight bigint; allocated_total bigint; allocation_record record; request_bound boolean; central_count bigint:=0;
BEGIN
  SELECT * INTO g FROM native_intake_product_groups WHERE store_id=target_store AND intake_id=target_intake AND id=target_group;
  IF g.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='product group snapshot is missing'; END IF;
  SELECT * INTO t FROM native_product_template_revisions WHERE store_id=target_store AND template_id=g.template_id AND revision=g.template_revision;
  request_bound:=EXISTS (SELECT 1 FROM api_idempotency_keys WHERE store_id=target_store AND scope='intake.create.products.v2'
      AND resource_type='laundry_intake' AND resource_id=target_intake AND request_sha256=g.request_sha256);
  IF NOT request_bound AND to_regclass('public.counter_offline_intake_consumptions') IS NOT NULL THEN
    request_bound:=EXISTS (SELECT 1 FROM public.counter_offline_intake_consumptions central WHERE central.store_id=target_store
        AND central.intake_id=target_intake AND central.original_sha256=g.request_sha256
        AND EXISTS (SELECT 1 FROM jsonb_populate_recordset(NULL::native_intake_product_groups,
          central.plan_json->'rows'->'native_intake_product_groups') planned WHERE planned=g));
  END IF;
  IF to_regclass('public.counter_offline_intake_consumptions') IS NOT NULL THEN
    SELECT count(*) INTO central_count FROM public.counter_offline_intake_consumptions WHERE store_id=target_store AND intake_id=target_intake;
  END IF;
  IF t.revision IS NULL OR ROW(g.catalog_version_id,g.component_count,g.has_group_charge,g.template_fingerprint,g.template_name)
    IS DISTINCT FROM ROW(t.catalog_version_id,t.component_count,t.has_group_charge,t.fingerprint,t.template_name)
    OR NOT EXISTS (SELECT 1 FROM native_product_templates WHERE store_id=target_store AND id=g.template_id AND template_key=g.template_key)
    OR NOT EXISTS (SELECT 1 FROM laundry_intakes WHERE store_id=target_store AND id=target_intake AND customer_id=g.customer_id
      AND price_catalog_version_id=g.catalog_version_id)
    OR NOT request_bound THEN
    RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='product group template and request identity mismatch';
  END IF;
  IF ((SELECT count(*) FROM api_idempotency_keys WHERE store_id=target_store AND scope='intake.create.products.v2'
      AND resource_type='laundry_intake' AND resource_id=target_intake) + central_count)<>1
    OR NOT EXISTS (SELECT 1 FROM native_intake_product_groups WHERE store_id=target_store AND intake_id=target_intake
      HAVING min(group_sequence)=1 AND max(group_sequence)=count(*) AND count(DISTINCT request_sha256)=1) THEN
    RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='product groups require one original request and complete sequence';
  END IF;
  SELECT count(*) INTO actual_count FROM native_intake_product_group_components WHERE store_id=target_store AND intake_id=target_intake AND group_id=target_group;
  IF actual_count<>g.component_count OR actual_count<>(SELECT count(*) FROM native_intake_product_group_base_snapshots
      WHERE store_id=target_store AND intake_id=target_intake AND group_id=target_group)
    OR NOT EXISTS (SELECT 1 FROM native_intake_product_group_components WHERE store_id=target_store AND intake_id=target_intake AND group_id=target_group
      HAVING min(component_sequence)=1 AND max(component_sequence)=count(*)) THEN
    RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='product group requires exact complete component and original BASE coverage';
  END IF;
  SELECT count(*) INTO actual_count FROM native_intake_product_group_charges WHERE store_id=target_store AND intake_id=target_intake AND group_id=target_group;
  IF actual_count<>(CASE WHEN g.has_group_charge THEN 1 ELSE 0 END) THEN
    RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='product group charge coverage mismatch';
  END IF;
  IF g.has_group_charge THEN
    SELECT * INTO charge FROM native_intake_product_group_charges WHERE store_id=target_store AND intake_id=target_intake AND group_id=target_group;
    SELECT * INTO template_charge FROM native_product_template_group_charges WHERE store_id=target_store AND template_id=g.template_id AND template_revision=g.template_revision;
    IF ROW(charge.charge_key,charge.decision_kind,charge.amount_won,charge.zero_reason,charge.starting_reference_amount_won,charge.starting_reference_label,
      charge.price_basis_source,charge.price_revision,charge.price_fingerprint) IS DISTINCT FROM
      ROW(template_charge.charge_key,template_charge.decision_kind,template_charge.amount_won,template_charge.zero_reason,
      template_charge.starting_reference_amount_won,template_charge.starting_reference_label,template_charge.price_basis_source,
      template_charge.price_revision,template_charge.price_fingerprint) THEN
      RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='product group charge must preserve exact template decision';
    END IF;
    PERFORM native_group_price_decision(charge.decision_kind,charge.amount_won,charge.zero_reason,
      charge.starting_reference_amount_won,charge.starting_reference_label,charge.price_revision,charge.price_fingerprint);
    group_amount:=CASE charge.decision_kind WHEN 'CONFIRMED_AMOUNT' THEN charge.amount_won WHEN 'CONFIRMED_ZERO' THEN 0 ELSE NULL END;
    expected_confirmed:=COALESCE(group_amount,0); expected_undecided:=CASE WHEN group_amount IS NULL THEN 1 ELSE 0 END;
  END IF;
  FOR c IN SELECT * FROM native_intake_product_group_components WHERE store_id=target_store AND intake_id=target_intake AND group_id=target_group LOOP
    SELECT * INTO tc FROM native_product_template_components WHERE store_id=target_store AND template_id=g.template_id
      AND template_revision=g.template_revision AND component_key=c.component_key;
    IF tc.component_key IS NULL OR ROW(c.component_sequence,c.component_revision,c.catalog_version_id,c.catalog_item_id,c.catalog_item_revision,c.item_name,
      c.default_laundry_method_id,c.default_laundry_method_revision,c.default_laundry_method_label,c.price_decision_kind,c.amount_won,c.zero_reason,
      c.starting_reference_amount_won,c.starting_reference_label,c.price_basis_source,c.price_revision,c.price_fingerprint,c.group_charge_key,c.allocation_weight)
      IS DISTINCT FROM ROW(tc.component_sequence,tc.component_revision,tc.catalog_version_id,tc.catalog_item_id,tc.catalog_item_revision,tc.item_name,
      tc.default_laundry_method_id,tc.default_laundry_method_revision,tc.default_laundry_method_label,tc.price_decision_kind,tc.amount_won,tc.zero_reason,
      tc.starting_reference_amount_won,tc.starting_reference_label,tc.price_basis_source,tc.price_revision,tc.price_fingerprint,tc.group_charge_key,tc.allocation_weight) THEN
      RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='product group component must preserve exact template identity and decision';
    END IF;
    SELECT * INTO snapshot FROM native_intake_product_group_base_snapshots WHERE store_id=target_store AND intake_id=target_intake
      AND group_id=target_group AND component_key=c.component_key;
    SELECT * INTO base FROM native_item_process_lines WHERE store_id=target_store AND intake_id=target_intake AND item_id=c.item_id AND id=snapshot.base_process_line_id;
    IF snapshot.item_id IS DISTINCT FROM c.item_id OR snapshot.label IS DISTINCT FROM c.item_name OR snapshot.price_revision<>1
      OR base.id IS NULL OR base.role<>'BASE' OR base.line_seq<>1 OR base.is_starting_price
      OR ROW(base.catalog_item_id,base.catalog_version_id,base.catalog_revision,base.laundry_method_id,base.method_revision)
        IS DISTINCT FROM ROW(c.catalog_item_id,c.catalog_version_id,c.catalog_item_revision,c.default_laundry_method_id,c.default_laundry_method_revision)
      OR base.list_price_won IS DISTINCT FROM (CASE snapshot.decision_kind WHEN 'CONFIRMED_AMOUNT' THEN snapshot.amount_won WHEN 'CONFIRMED_ZERO' THEN 0 ELSE NULL END)
      OR NOT EXISTS (SELECT 1 FROM laundry_items WHERE store_id=target_store AND intake_id=target_intake AND id=c.item_id)
      OR NOT EXISTS (SELECT 1 FROM tag_assignments tag WHERE tag.store_id=target_store AND tag.laundry_item_id=c.item_id AND tag.id=c.initial_tag_assignment_id
        AND tag.tag_label=c.initial_tag_label AND NOT EXISTS (SELECT 1 FROM tag_assignments earlier
          WHERE earlier.store_id=target_store AND earlier.laundry_item_id=c.item_id AND (earlier.assigned_at,earlier.id)<(tag.assigned_at,tag.id))) THEN
      RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='product group standalone snapshot must bind exact original item BASE and initial tag';
    END IF;
    PERFORM native_group_price_decision(snapshot.decision_kind,snapshot.amount_won,snapshot.zero_reason,
      snapshot.starting_reference_amount_won,snapshot.starting_reference_label,snapshot.price_revision,snapshot.price_fingerprint);
    IF c.price_decision_kind<>'INCLUDED_IN_GROUP' THEN
      IF ROW(snapshot.decision_kind,snapshot.amount_won,snapshot.starting_reference_amount_won,snapshot.starting_reference_label)
        IS DISTINCT FROM ROW(c.price_decision_kind,c.amount_won,c.starting_reference_amount_won,c.starting_reference_label)
        OR (c.price_decision_kind='CONFIRMED_ZERO' AND snapshot.zero_reason IS DISTINCT FROM c.zero_reason) THEN
        RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='independent component standalone decision must preserve template price';
      END IF;
      PERFORM native_group_price_decision(c.price_decision_kind,c.amount_won,c.zero_reason,
        c.starting_reference_amount_won,c.starting_reference_label,c.price_revision,c.price_fingerprint);
      expected_confirmed:=expected_confirmed+COALESCE(c.amount_won,0);
      expected_undecided:=expected_undecided+CASE WHEN c.price_decision_kind='UNDECIDED' THEN 1 ELSE 0 END;
    ELSIF c.hidden_allocation_algorithm IS DISTINCT FROM 'WEIGHT_LARGEST_REMAINDER_V1' OR c.allocation_customer_visible THEN
      RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='included component allocation contract mismatch';
    END IF;
    PERFORM validate_native_process_item(target_store,target_intake,c.item_id);
  END LOOP;
  IF ROW(g.confirmed_charge_won,g.undecided_charge_count,g.pricing_complete)
    IS DISTINCT FROM ROW(expected_confirmed,expected_undecided,expected_undecided=0) THEN
    RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='product group confirmed and undecided header totals mismatch';
  END IF;
  IF g.has_group_charge THEN
    SELECT sum(allocation_weight),sum(hidden_allocated_won) INTO total_weight,allocated_total
      FROM native_intake_product_group_components WHERE store_id=target_store AND intake_id=target_intake AND group_id=target_group AND price_decision_kind='INCLUDED_IN_GROUP';
    IF total_weight IS NULL OR (group_amount IS NULL AND EXISTS (SELECT 1 FROM native_intake_product_group_components WHERE store_id=target_store
      AND intake_id=target_intake AND group_id=target_group AND price_decision_kind='INCLUDED_IN_GROUP' AND hidden_allocated_won IS NOT NULL))
      OR (group_amount IS NOT NULL AND (allocated_total IS DISTINCT FROM group_amount OR EXISTS (SELECT 1 FROM native_intake_product_group_components
        WHERE store_id=target_store AND intake_id=target_intake AND group_id=target_group AND price_decision_kind='INCLUDED_IN_GROUP' AND hidden_allocated_won IS NULL))) THEN
      RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='hidden allocation must preserve whole group amount or undecided NULL';
    END IF;
    IF group_amount IS NOT NULL THEN
      FOR allocation_record IN
        WITH allocations AS (SELECT component_key,component_sequence,hidden_allocated_won,
          group_amount*allocation_weight/total_weight AS floor_amount,mod(group_amount*allocation_weight,total_weight) AS remainder
          FROM native_intake_product_group_components WHERE store_id=target_store AND intake_id=target_intake AND group_id=target_group AND price_decision_kind='INCLUDED_IN_GROUP'),
        ranked AS (SELECT *,row_number() OVER (ORDER BY remainder DESC,component_sequence,component_key) AS rank,
          group_amount-sum(floor_amount) OVER () AS extra FROM allocations)
        SELECT * FROM ranked WHERE hidden_allocated_won<>floor_amount+CASE WHEN rank<=extra THEN 1 ELSE 0 END
      LOOP
        RAISE EXCEPTION USING ERRCODE='P0472',MESSAGE='hidden allocation must match exact largest remainder algorithm';
      END LOOP;
    END IF;
  END IF;
  PERFORM validate_native_process_intake(target_store,target_intake);
END $$;

CREATE OR REPLACE FUNCTION public.validate_native_item_work_checklist_event() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE selected uuid[]; body jsonb; context jsonb; physical laundry_items%ROWTYPE; processes jsonb; item_display jsonb;
BEGIN
  SELECT array_agg(process_id ORDER BY process_id) INTO selected FROM native_item_work_checklist_event_lines
    WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND item_id=NEW.item_id AND event_id=NEW.id;
  body:=NEW.result_body; context:=body->'context';
  SELECT * INTO physical FROM laundry_items WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND id=NEW.item_id;
  SELECT jsonb_build_object('itemId',physical.id,'intakeId',i.id,'intakeNo',i.intake_no,
    'customerName',i.customer_name_snapshot,'customerPhone',i.customer_phone_snapshot,
    'itemName',physical.item_name,'tagLabel',t.tag_label) INTO item_display
    FROM laundry_intakes i JOIN tag_assignments t ON t.store_id=i.store_id AND t.laundry_item_id=NEW.item_id AND t.id=NEW.active_tag_id
    WHERE i.store_id=NEW.store_id AND i.id=NEW.intake_id;
  SELECT jsonb_agg(jsonb_build_object('processId',p.id,'label',p.label,'role',p.role,'lineSeq',p.line_seq,'progress',(
    SELECT l.progress FROM native_item_work_checklist_event_lines l WHERE l.store_id=p.store_id AND l.intake_id=p.intake_id
      AND l.item_id=p.item_id AND l.process_id=p.id AND l.checklist_revision<=NEW.checklist_revision ORDER BY l.checklist_revision DESC LIMIT 1
  )) ORDER BY p.line_seq,p.id) INTO processes FROM native_item_process_lines p
    WHERE p.store_id=NEW.store_id AND p.intake_id=NEW.intake_id AND p.item_id=NEW.item_id;
  IF selected IS DISTINCT FROM ARRAY(SELECT id FROM unnest(NEW.selected_process_ids) id ORDER BY id)
    OR body->>'action' IS DISTINCT FROM NEW.action OR body->>'itemId' IS DISTINCT FROM NEW.item_id::text
    OR body->>'intakeId' IS DISTINCT FROM NEW.intake_id::text OR body->'changedProcessIds' IS DISTINCT FROM to_jsonb(selected)
    OR body->>'checklistRevision' IS DISTINCT FROM NEW.checklist_revision::text
    OR (body->>'occurredAt')::timestamptz IS DISTINCT FROM NEW.recorded_at
    OR context->'expected'->>'itemId' IS DISTINCT FROM NEW.item_id::text
    OR context->'expected'->>'intakeId' IS DISTINCT FROM NEW.intake_id::text
    OR context->'expected'->>'expectedChecklistRevision' IS DISTINCT FROM NEW.checklist_revision::text
    OR context->'expected'->>'expectedIntakeVersion' IS DISTINCT FROM NEW.intake_version::text
    OR (context->'expected'->>'expectedItemUpdatedAt')::timestamptz IS DISTINCT FROM NEW.recorded_at
    OR context->'expected'->>'expectedActiveTagId' IS DISTINCT FROM NEW.active_tag_id::text
    OR context->'expected'->>'expectedProcessSetFingerprint' IS DISTINCT FROM NEW.process_set_fingerprint
    OR context->>'scope' IS DISTINCT FROM 'COUNTER_NATIVE' OR context->'readOnly' IS DISTINCT FROM 'true'::jsonb
    OR context->'item' IS DISTINCT FROM item_display
    OR context->'canUpdate' IS DISTINCT FROM to_jsonb(NEW.checklist_revision<9007199254740991)
    OR context->'blockedReason' IS DISTINCT FROM (CASE WHEN NEW.checklist_revision<9007199254740991 THEN 'null'::jsonb
      ELSE to_jsonb('작업 확인 버전 범위를 초과했습니다.'::text) END)
    OR context->'processes' IS DISTINCT FROM processes OR physical.updated_at<NEW.recorded_at THEN
    RAISE EXCEPTION USING ERRCODE='P0443',MESSAGE='incomplete item work checklist event or result';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.validate_native_legacy_item_price_correction() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  correction native_legacy_item_price_corrections%ROWTYPE;
  previous native_legacy_item_price_corrections%ROWTYPE;
  parent laundry_intakes%ROWTYPE;
  physical laundry_items%ROWTYPE;
  payment_revision text;
  expected_before_state jsonb;
  expected_after_state jsonb;
BEGIN
  SELECT * INTO correction
  FROM native_legacy_item_price_corrections
  WHERE store_id = NEW.store_id AND id = NEW.id;
  SELECT * INTO parent
  FROM laundry_intakes
  WHERE store_id = correction.store_id AND id = correction.intake_id;
  SELECT * INTO physical
  FROM laundry_items
  WHERE store_id = correction.store_id
    AND intake_id = correction.intake_id
    AND id = correction.item_id;
  SELECT count(*)::text INTO payment_revision
  FROM native_payment_allocations
  WHERE store_id = correction.store_id AND intake_id = correction.intake_id;

  IF parent.customer_id IS DISTINCT FROM correction.customer_id
    OR parent.version IS DISTINCT FROM correction.after_version
    OR parent.intake_state IS DISTINCT FROM 'CONFIRMED'
    OR parent.cancelled_at IS NOT NULL
    OR physical.cancelled_at IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM native_item_process_lines process
      WHERE process.store_id = correction.store_id
        AND process.intake_id = correction.intake_id
        AND process.item_id = correction.item_id
    )
    OR payment_revision IS DISTINCT FROM correction.expected_payment_ledger_revision
    OR native_intake_addition_item_snapshot(physical) IS DISTINCT FROM correction.after_item
    OR native_intake_price_snapshot(correction.store_id, correction.intake_id)
      IS DISTINCT FROM correction.after_price THEN
    RAISE EXCEPTION USING ERRCODE = 'P0353', MESSAGE = 'legacy item price final state mismatch';
  END IF;

  IF correction.change_kind = 'INITIAL_CONFIRMATION' THEN
    IF correction.previous_correction_id IS NOT NULL
      OR correction.expected_item_price_revision <> 0
      OR correction.item_price_revision <> 1
      OR EXISTS (
        SELECT 1 FROM native_legacy_item_price_corrections other
        WHERE other.store_id = correction.store_id
          AND other.item_id = correction.item_id
          AND other.id <> correction.id
          AND other.item_price_revision < correction.item_price_revision
      ) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0353', MESSAGE = 'legacy item initial price chain mismatch';
    END IF;
  ELSE
    SELECT * INTO previous
    FROM native_legacy_item_price_corrections
    WHERE store_id = correction.store_id
      AND intake_id = correction.intake_id
      AND item_id = correction.item_id
      AND id = correction.previous_correction_id;
    IF NOT FOUND
      OR previous.item_price_revision IS DISTINCT FROM correction.expected_item_price_revision
      OR correction.item_price_revision IS DISTINCT FROM previous.item_price_revision + 1
      OR previous.after_item IS DISTINCT FROM correction.before_item THEN
      RAISE EXCEPTION USING ERRCODE = 'P0353', MESSAGE = 'legacy item correction chain mismatch';
    END IF;
  END IF;

  IF correction.result_body->>'confirmationId' IS DISTINCT FROM correction.id::text
    OR correction.result_body->>'operationKey' IS DISTINCT FROM correction.operation_key
    OR correction.result_body->>'intakeId' IS DISTINCT FROM correction.intake_id::text
    OR correction.result_body->>'itemId' IS DISTINCT FROM correction.item_id::text
    OR correction.result_body->>'actionKind' IS DISTINCT FROM
      (CASE correction.change_kind WHEN 'INITIAL_CONFIRMATION' THEN 'CONFIRM' ELSE 'CORRECT' END)
    OR correction.result_body->>'intakeVersion' IS DISTINCT FROM correction.after_version::text
    OR correction.result_body->>'itemPriceRevision' IS DISTINCT FROM correction.item_price_revision::text
    OR correction.result_body->>'beforeIntakeTotalWon' IS DISTINCT FROM correction.before_price->'intake'->>6
    OR correction.result_body->>'afterIntakeTotalWon' IS DISTINCT FROM correction.after_price->'intake'->>6
    OR correction.result_body->'beforeListPriceWon' IS DISTINCT FROM correction.before_item->'list_price_won_snapshot'
    OR correction.result_body->'afterListPriceWon' IS DISTINCT FROM correction.after_item->'list_price_won_snapshot'
    OR correction.result_body->>'scope' IS DISTINCT FROM 'COUNTER_NATIVE'
    OR correction.result_body->'replayed' IS DISTINCT FROM 'false'::jsonb
    OR (correction.result_body->>'recordedAt')::timestamptz IS DISTINCT FROM correction.recorded_at THEN
    RAISE EXCEPTION USING ERRCODE = 'P0353', MESSAGE = 'legacy item price result mismatch';
  END IF;

  expected_before_state := jsonb_build_object(
    'listPriceWon', correction.before_item->'list_price_won_snapshot',
    'finalPriceWon', correction.before_item->'final_price_won_snapshot',
    'intakeTotalWon', correction.before_price->'intake'->6
  );
  expected_after_state := jsonb_build_object(
    'confirmationId', correction.id,
    'actionKind', (CASE correction.change_kind
      WHEN 'INITIAL_CONFIRMATION' THEN 'CONFIRM' ELSE 'CORRECT' END),
    'itemPriceRevision', correction.item_price_revision,
    'listPriceWon', correction.after_item->'list_price_won_snapshot',
    'finalPriceWon', correction.after_item->'final_price_won_snapshot',
    'intakeTotalWon', correction.after_price->'intake'->6
  );
  IF NOT EXISTS (
    SELECT 1 FROM status_events event
    WHERE event.store_id = correction.store_id
      AND event.intake_id = correction.intake_id
      AND event.laundry_item_id = correction.item_id
      AND event.event_type = 'LEGACY_ITEM_PRICE_CORRECTED'
      AND event.idempotency_key = 'item.legacy-price-correction.v1:' || correction.operation_key
      AND event.before_state = expected_before_state
      AND event.after_state = expected_after_state
      AND event.reason = correction.reason
      AND event.actor_role = correction.actor_role
      AND event.occurred_at = correction.recorded_at
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0353', MESSAGE = 'legacy item price audit missing or invalid';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_native_payment_operation(target_id uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
  header native_payment_headers%ROWTYPE;
  tender_total numeric;
  allocation_total numeric;
  original_total bigint;
  reversed_total numeric;
BEGIN
  SELECT * INTO header FROM native_payment_headers WHERE id = target_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'native payment header missing'; END IF;
  SELECT COALESCE(SUM(amount_won), 0) INTO tender_total
    FROM native_payment_tenders WHERE store_id = header.store_id AND payment_id = header.id;
  SELECT COALESCE(SUM(amount_won), 0) INTO allocation_total
    FROM native_payment_allocations WHERE store_id = header.store_id AND payment_id = header.id;
  IF tender_total <> header.amount_won OR allocation_total <> header.amount_won THEN
    RAISE EXCEPTION 'native payment header, tender, and allocation sums must match exactly';
  END IF;
  IF header.operation_kind <> 'PAYMENT' THEN
    SELECT amount_won INTO original_total FROM native_payment_headers
      WHERE store_id = header.store_id AND id = header.original_payment_id;
    SELECT COALESCE(SUM(amount_won), 0) INTO reversed_total FROM native_payment_headers
      WHERE store_id = header.store_id AND original_payment_id = header.original_payment_id;
    IF reversed_total > original_total THEN
      RAISE EXCEPTION 'native payment cumulative reversal exceeds original payment';
    END IF;
    IF EXISTS (
      SELECT 1 FROM native_payment_tenders original
      JOIN native_payment_tenders reversal
        ON reversal.store_id = original.store_id AND reversal.original_tender_id = original.id
      WHERE original.store_id = header.store_id AND original.payment_id = header.original_payment_id
      GROUP BY original.id, original.amount_won
      HAVING SUM(reversal.amount_won) > original.amount_won
    ) THEN
      RAISE EXCEPTION 'native payment cumulative reversal exceeds original tender';
    END IF;
    IF EXISTS (
      SELECT 1 FROM native_payment_allocations original
      JOIN native_payment_allocations reversal
        ON reversal.store_id = original.store_id AND reversal.original_allocation_id = original.id
      WHERE original.store_id = header.store_id AND original.payment_id = header.original_payment_id
      GROUP BY original.id, original.amount_won
      HAVING SUM(reversal.amount_won) > original.amount_won
    ) THEN
      RAISE EXCEPTION 'native payment cumulative reversal exceeds original allocation';
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_native_payment_posting() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  header native_payment_headers%ROWTYPE;
  allocation native_payment_allocations%ROWTYPE;
  original native_payment_allocations%ROWTYPE;
  original_header native_payment_headers%ROWTYPE;
  net numeric;
  legacy text;
BEGIN
  IF TG_TABLE_NAME = 'native_payment_headers' THEN
    SELECT * INTO header FROM native_payment_headers WHERE id = NEW.id;
  ELSE
    SELECT * INTO header FROM native_payment_headers WHERE id = NEW.payment_id;
  END IF;

  -- Check mode before the legacy unconfirmed-action return. A new-mode refund
  -- cannot discard its original mode by pretending to be a historical write.
  IF header.operation_kind <> 'PAYMENT' THEN
    SELECT * INTO original_header FROM native_payment_headers
    WHERE store_id = header.store_id AND id = header.original_payment_id;
    IF NOT FOUND OR header.charge_basis_mode IS DISTINCT FROM original_header.charge_basis_mode THEN
      RAISE EXCEPTION USING ERRCODE = 'P0451',
        MESSAGE = 'native reversal must preserve original charge mode';
    END IF;
  END IF;

  IF header.external_action_confirmed IS DISTINCT FROM true THEN
    IF header.source_reflection_hold_id IS NOT NULL
      OR header.charge_basis_mode IS NOT NULL OR EXISTS (
      SELECT 1 FROM native_payment_allocations candidate
      WHERE candidate.store_id = header.store_id
        AND candidate.payment_id = header.id
        AND (candidate.confirmed_charge_snapshot_won IS NOT NULL
          OR candidate.confirmed_charge_basis_version IS NOT NULL
          OR candidate.confirmed_charge_basis_snapshot IS NOT NULL)
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0361',
        MESSAGE = 'confirmed charge payment requires confirmed action';
    END IF;
    RETURN NULL;
  END IF;

  IF header.operation_kind = 'PAYMENT'
    AND header.charge_basis_mode = 'CONFIRMED_PORTION' THEN
    PERFORM validate_native_confirmed_portion_payment(header.store_id, header.id);
    RETURN NULL;
  END IF;

  IF header.operation_kind = 'PAYMENT'
    AND header.source_reflection_hold_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM native_payment_allocations candidate
      WHERE candidate.store_id = header.store_id AND candidate.payment_id = header.id
        AND (candidate.confirmed_charge_basis_version IS NOT NULL
          OR candidate.confirmed_charge_basis_snapshot IS NOT NULL)) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0451',
        MESSAGE = 'hold resolution must preserve its original snapshot contract';
    END IF;
    PERFORM validate_native_payment_reflection_resolution_by_payment(
      header.store_id,
      header.id
    );
    RETURN NULL;
  END IF;

  FOR allocation IN SELECT * FROM native_payment_allocations candidate
    WHERE candidate.store_id = header.store_id
      AND candidate.payment_id = header.id LOOP
    IF header.operation_kind = 'PAYMENT' THEN
      IF allocation.confirmed_charge_snapshot_won IS NOT NULL
        OR allocation.confirmed_charge_basis_version IS NOT NULL
        OR allocation.confirmed_charge_basis_snapshot IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'P0361',
          MESSAGE = 'confirmed charge snapshot requires linked hold';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM laundry_intakes intake
        WHERE intake.store_id = header.store_id
          AND intake.id = allocation.intake_id
          AND intake.intake_state = 'CONFIRMED'
          AND intake.pricing_complete
          AND NOT intake.pricing_has_starting_price
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0224',
          MESSAGE = 'native payment intake price not confirmed';
      END IF;
      IF allocation.price_fingerprint_snapshot IS NULL
        OR allocation.price_fingerprint_snapshot IS DISTINCT FROM
          native_payment_price_fingerprint(
            header.store_id,
            allocation.intake_id
          ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0222',
          MESSAGE = 'native payment price snapshot stale';
      END IF;
      SELECT intake.payment_state INTO legacy
      FROM laundry_intakes intake
      WHERE intake.store_id = header.store_id
        AND intake.id = allocation.intake_id;
      IF allocation.legacy_payment_state_snapshot IS DISTINCT FROM legacy THEN
        RAISE EXCEPTION 'native payment legacy observation missing';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM native_payment_allocations previous
        JOIN native_payment_headers previous_header
          ON previous_header.store_id = previous.store_id
         AND previous_header.id = previous.payment_id
        WHERE previous.store_id = header.store_id
          AND previous.intake_id = allocation.intake_id
          AND previous_header.operation_kind = 'PAYMENT'
          AND previous_header.id <> header.id
      ) THEN
        IF allocation.first_record_confirmation IS NULL
          OR allocation.first_record_confirmation
            ->'confirmedNoUnrecordedHistory' IS DISTINCT FROM 'true'::jsonb
          OR (legacy <> 'UNPAID'
            AND length(btrim(COALESCE(
              allocation.first_record_confirmation
                ->>'legacyDifferenceReason',
              ''
            ))) < 4) THEN
          RAISE EXCEPTION 'native payment first record confirmation required';
        END IF;
      ELSIF NOT EXISTS (
        SELECT 1 FROM native_payment_allocations previous
        WHERE previous.store_id = header.store_id
          AND previous.intake_id = allocation.intake_id
          AND previous.payment_id <> header.id
          AND previous.first_record_confirmation
            ->'confirmedNoUnrecordedHistory' = 'true'::jsonb
      ) THEN
        RAISE EXCEPTION 'native payment history reconciliation required';
      END IF;
      SELECT COALESCE(SUM(CASE
          WHEN payment.operation_kind = 'PAYMENT'
            THEN candidate.amount_won
          ELSE -candidate.amount_won END
        ), 0)
      INTO net
      FROM native_payment_allocations candidate
      JOIN native_payment_headers payment
        ON payment.id = candidate.payment_id
       AND payment.store_id = candidate.store_id
       AND payment.customer_id = candidate.customer_id
      WHERE candidate.store_id = header.store_id
        AND candidate.intake_id = allocation.intake_id;
      IF net < 0 OR net > allocation.charge_total_snapshot_won THEN
        RAISE EXCEPTION USING ERRCODE = 'P0223',
          MESSAGE = 'native payment exceeds current charge';
      END IF;
    ELSE
      SELECT * INTO original
      FROM native_payment_allocations candidate
      WHERE candidate.store_id = header.store_id
        AND candidate.id = allocation.original_allocation_id;
      IF allocation.price_fingerprint_snapshot
          IS DISTINCT FROM original.price_fingerprint_snapshot
        OR allocation.first_record_confirmation IS NOT NULL
        OR allocation.confirmed_charge_snapshot_won
          IS DISTINCT FROM original.confirmed_charge_snapshot_won
        OR allocation.confirmed_charge_fingerprint_snapshot
          IS DISTINCT FROM original.confirmed_charge_fingerprint_snapshot
        OR allocation.confirmed_charge_basis_version
          IS DISTINCT FROM original.confirmed_charge_basis_version
        OR allocation.confirmed_charge_basis_snapshot
          IS DISTINCT FROM original.confirmed_charge_basis_snapshot THEN
        RAISE EXCEPTION
          'native reversal must preserve original price identity';
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_native_payment_reflection_hold_resolution(target_store uuid, target_hold uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
  resolution native_payment_reflection_hold_resolutions%ROWTYPE;
  held native_payment_reflection_holds%ROWTYPE;
  payment native_payment_headers%ROWTYPE;
  allocation native_payment_allocations%ROWTYPE;
  intake laundry_intakes%ROWTYPE;
  basis record;
  request_basis jsonb;
  requested_first_confirmation jsonb;
  held_first_confirmation jsonb;
  effective_first_confirmation jsonb;
  allocation_count bigint;
  legacy_reason text;
BEGIN
  SELECT * INTO resolution
  FROM native_payment_reflection_hold_resolutions
  WHERE store_id = target_store AND hold_id = target_hold;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0360',
      MESSAGE = 'payment reflection resolution missing';
  END IF;

  SELECT * INTO held
  FROM native_payment_reflection_holds
  WHERE store_id = resolution.store_id AND id = resolution.hold_id;
  IF NOT FOUND
    OR held.customer_id <> resolution.customer_id
    OR held.intake_id <> resolution.intake_id THEN
    RAISE EXCEPTION USING ERRCODE = 'P0360',
      MESSAGE = 'payment reflection resolution hold ownership invalid';
  END IF;

  SELECT * INTO payment
  FROM native_payment_headers
  WHERE store_id = resolution.store_id AND id = resolution.payment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0360',
      MESSAGE = 'payment reflection resolution payment missing';
  END IF;

  SELECT COUNT(*) INTO allocation_count
  FROM native_payment_allocations candidate
  WHERE candidate.store_id = payment.store_id
    AND candidate.payment_id = payment.id;
  IF allocation_count <> 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0360',
      MESSAGE = 'payment reflection resolution requires one allocation';
  END IF;
  SELECT * INTO allocation
  FROM native_payment_allocations candidate
  WHERE candidate.store_id = payment.store_id
    AND candidate.payment_id = payment.id;

  SELECT * INTO intake
  FROM laundry_intakes candidate
  WHERE candidate.store_id = resolution.store_id
    AND candidate.customer_id = resolution.customer_id
    AND candidate.id = resolution.intake_id;
  IF NOT FOUND OR intake.intake_state <> 'CONFIRMED'
    OR intake.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0361',
      MESSAGE = 'payment reflection resolution intake not active';
  END IF;

  SELECT * INTO basis
  FROM native_payment_confirmed_charge_state(
    resolution.store_id,
    resolution.intake_id,
    payment.id
  );
  IF NOT FOUND OR basis.intake_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = 'P0361',
      MESSAGE = 'payment reflection confirmed charge basis unavailable';
  END IF;

  request_basis := resolution.request_body->'expectedChargeBasis';
  requested_first_confirmation := resolution.request_body
    ->'firstRecordConfirmation';
  held_first_confirmation := held.request_body
    #>'{paymentRequest,allocations,0,firstRecordConfirmation}';
  effective_first_confirmation := COALESCE(
    requested_first_confirmation,
    held_first_confirmation
  );

  IF jsonb_typeof(request_basis) IS DISTINCT FROM 'object'
    OR resolution.request_body->>'operationKey'
      IS DISTINCT FROM resolution.operation_key
    OR resolution.request_body->>'quoteHash'
      IS DISTINCT FROM resolution.quote_sha256
    OR resolution.request_body->'confirmedHoldReviewed'
      IS DISTINCT FROM 'true'::jsonb
    OR resolution.request_body #>> '{expectedHold,holdRequestSha256}'
      IS DISTINCT FROM held.request_sha256
    OR resolution.request_body #>> '{expectedHold,paymentRequestSha256}'
      IS DISTINCT FROM held.payment_request_sha256
    OR resolution.request_body->>'expectedCustomerFingerprint'
      IS DISTINCT FROM
        held.request_body #>> '{paymentRequest,expectedCustomerFingerprint}'
    OR request_basis->>'intakeVersion'
      IS DISTINCT FROM basis.intake_version::text
    OR request_basis->>'chargeBasisFingerprint'
      IS DISTINCT FROM basis.charge_basis_fingerprint
    OR request_basis->>'fullPriceFingerprint'
      IS DISTINCT FROM basis.full_price_fingerprint
    OR request_basis->>'confirmedChargeWon'
      IS DISTINCT FROM basis.confirmed_charge_won::text
    OR request_basis->>'netRecordedWon'
      IS DISTINCT FROM basis.net_recorded_won::text
    OR request_basis->>'arithmeticRemainingWon'
      IS DISTINCT FROM basis.arithmetic_remaining_won::text
    OR request_basis->>'referenceCapacityWon'
      IS DISTINCT FROM basis.reference_capacity_won::text
    OR request_basis->'historyCoverageConfirmed'
      IS DISTINCT FROM to_jsonb(basis.history_coverage_confirmed)
    OR request_basis->>'ledgerRevision'
      IS DISTINCT FROM basis.ledger_revision::text
    OR request_basis->'blockedReasons'
      IS DISTINCT FROM basis.blocked_reasons THEN
    RAISE EXCEPTION USING ERRCODE = 'P0361',
      MESSAGE = 'payment reflection resolution request basis stale';
  END IF;

  IF resolution.operation_key IN (
      held.operation_key,
      held.payment_operation_key
    )
    OR resolution.payment_operation_key <> resolution.operation_key
    OR resolution.amount_won <> held.amount_won
    OR resolution.occurred_at <> held.occurred_at
    OR resolution.charge_basis_fingerprint
      IS DISTINCT FROM basis.charge_basis_fingerprint
    OR resolution.full_price_fingerprint
      IS DISTINCT FROM basis.full_price_fingerprint
    OR resolution.intake_version_snapshot <> basis.intake_version
    OR resolution.confirmed_charge_won <> basis.confirmed_charge_won
    OR resolution.net_recorded_won_before <> basis.net_recorded_won
    OR resolution.arithmetic_remaining_won_before
      <> basis.arithmetic_remaining_won
    OR resolution.reference_capacity_won
      <> basis.arithmetic_remaining_won
    OR resolution.history_coverage_confirmed IS DISTINCT FROM true
    OR resolution.ledger_revision_before <> basis.ledger_revision
    OR resolution.blocked_reasons <> '[]'::jsonb
    OR basis.pricing_snapshot_changed IS DISTINCT FROM false
    OR resolution.result_body->>'scope' IS DISTINCT FROM 'COUNTER_NATIVE'
    OR resolution.result_body->>'disposition' IS DISTINCT FROM 'APPLIED'
    OR resolution.result_body->>'resolutionId'
      IS DISTINCT FROM resolution.id::text
    OR resolution.result_body->>'operationKey'
      IS DISTINCT FROM resolution.operation_key
    OR resolution.result_body->>'paymentId'
      IS DISTINCT FROM resolution.payment_id::text
    OR resolution.result_body->>'paymentAllocationId'
      IS DISTINCT FROM resolution.payment_allocation_id::text
    OR resolution.result_body->>'amountWon'
      IS DISTINCT FROM resolution.amount_won::text
    OR held.amount_won > basis.arithmetic_remaining_won
    OR payment.customer_id <> held.customer_id
    OR payment.operation_kind <> 'PAYMENT'
    OR payment.original_payment_id IS NOT NULL
    OR payment.source_reflection_hold_id <> held.id
    OR payment.operation_key <> resolution.payment_operation_key
    OR payment.request_sha256 <> resolution.payment_request_sha256
    OR payment.amount_won <> held.amount_won
    OR payment.occurred_at <> held.occurred_at
    OR payment.reason IS DISTINCT FROM resolution.request_body->>'reason'
    OR payment.external_action_confirmed IS DISTINCT FROM true
    OR payment.currency <> 'KRW'
    OR payment.provenance <> 'COUNTER_NATIVE'
    OR allocation.id <> resolution.payment_allocation_id
    OR allocation.store_id <> held.store_id
    OR allocation.customer_id <> held.customer_id
    OR allocation.intake_id <> held.intake_id
    OR allocation.amount_won <> held.amount_won
    OR allocation.intake_version_snapshot <> basis.intake_version
    OR allocation.charge_total_snapshot_won <> intake.total_won
    OR allocation.price_fingerprint_snapshot
      IS DISTINCT FROM basis.full_price_fingerprint
    OR allocation.legacy_payment_state_snapshot
      IS DISTINCT FROM intake.payment_state::text
    OR allocation.confirmed_charge_snapshot_won
      <> basis.confirmed_charge_won
    OR allocation.confirmed_charge_fingerprint_snapshot
      IS DISTINCT FROM basis.charge_basis_fingerprint THEN
    RAISE EXCEPTION USING ERRCODE = 'P0361',
      MESSAGE = 'payment reflection resolution facts stale or invalid';
  END IF;

  -- Exact method/amount/count multiset, independent of insertion order.
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT tender.method, tender.amount_won, COUNT(*)::bigint AS line_count
      FROM native_payment_reflection_hold_tenders tender
      WHERE tender.store_id = held.store_id AND tender.hold_id = held.id
      GROUP BY tender.method, tender.amount_won
    ) held_tender
    FULL JOIN (
      SELECT tender.method, tender.amount_won, COUNT(*)::bigint AS line_count
      FROM native_payment_tenders tender
      WHERE tender.store_id = payment.store_id
        AND tender.payment_id = payment.id
      GROUP BY tender.method, tender.amount_won
    ) payment_tender
      ON payment_tender.method = held_tender.method
     AND payment_tender.amount_won = held_tender.amount_won
    WHERE held_tender.line_count IS DISTINCT FROM payment_tender.line_count
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0361',
      MESSAGE = 'payment reflection resolution tenders must match hold';
  END IF;

  IF basis.payment_count = 0 THEN
    legacy_reason := effective_first_confirmation->>'legacyDifferenceReason';
    IF effective_first_confirmation
        ->'confirmedNoUnrecordedHistory' IS DISTINCT FROM 'true'::jsonb
      OR allocation.first_record_confirmation
        IS DISTINCT FROM effective_first_confirmation
      OR (intake.payment_state <> 'UNPAID'
        AND length(btrim(COALESCE(legacy_reason, ''))) < 4)
      OR basis.blocked_reasons
        - 'PAYMENT_HISTORY_UNCONFIRMED' <> '[]'::jsonb THEN
      RAISE EXCEPTION USING ERRCODE = 'P0361',
        MESSAGE = 'payment reflection first record confirmation required';
    END IF;
  ELSIF NOT basis.history_coverage_confirmed
    OR requested_first_confirmation IS NOT NULL
    OR allocation.first_record_confirmation IS NOT NULL
    OR basis.blocked_reasons <> '[]'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE = 'P0361',
      MESSAGE = 'payment reflection history reconciliation required';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_native_payment_reflection_resolution_by_payment(target_store uuid, target_payment uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
  resolution native_payment_reflection_hold_resolutions%ROWTYPE;
BEGIN
  SELECT * INTO resolution
  FROM native_payment_reflection_hold_resolutions
  WHERE store_id = target_store AND payment_id = target_payment;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0360',
      MESSAGE = 'confirmed charge payment resolution missing';
  END IF;
  PERFORM validate_native_payment_reflection_hold_resolution(
    resolution.store_id,
    resolution.hold_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_native_process_addition() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE plan native_intake_process_additions%ROWTYPE; parent laundry_intakes%ROWTYPE; physical laundry_items%ROWTYPE;
  expected native_item_process_lines%ROWTYPE; actual native_item_process_lines%ROWTYPE; ledger text; expected_result jsonb; base_count integer;
BEGIN
  IF TG_TABLE_NAME='native_intake_process_additions' THEN SELECT * INTO plan FROM native_intake_process_additions WHERE id=NEW.id;
  ELSE
    IF NEW.addition_id IS NULL THEN RETURN NULL; END IF;
    SELECT * INTO plan FROM native_intake_process_additions WHERE id=NEW.addition_id;
  END IF;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=plan.store_id AND id=plan.intake_id;
  SELECT * INTO physical FROM laundry_items WHERE store_id=plan.store_id AND intake_id=plan.intake_id AND id=plan.item_id;
  SELECT count(*)::text INTO ledger FROM native_payment_allocations WHERE store_id=plan.store_id AND intake_id=plan.intake_id;
  IF parent.customer_id IS DISTINCT FROM plan.customer_id OR parent.version IS DISTINCT FROM plan.after_version
    OR parent.intake_state<>'CONFIRMED' OR parent.cancelled_at IS NOT NULL OR physical.cancelled_at IS NOT NULL
    OR physical.work_state NOT IN ('NOT_INSPECTED','READY','IN_PROCESS') OR physical.custody_state<>'STORE'
    OR physical.shipped_at IS NOT NULL OR physical.handed_off_at IS NOT NULL OR physical.completed_at IS NOT NULL OR ledger IS DISTINCT FROM plan.expected_payment_ledger_revision
    OR (to_jsonb(physical)-'updated_at') IS DISTINCT FROM (plan.after_item-'updated_at') OR physical.updated_at IS DISTINCT FROM plan.recorded_at
    OR native_intake_price_snapshot(plan.store_id,plan.intake_id) IS DISTINCT FROM plan.after_price
    OR (SELECT count(*) FROM native_item_process_lines WHERE store_id=plan.store_id AND addition_id=plan.id)<>jsonb_array_length(plan.planned_lines) THEN
    RAISE EXCEPTION USING ERRCODE='P0293',MESSAGE='process addition final projection mismatch'; END IF;
  FOR expected IN SELECT * FROM jsonb_populate_recordset(NULL::native_item_process_lines,plan.planned_lines) LOOP
    SELECT * INTO actual FROM native_item_process_lines WHERE id=expected.id AND store_id=plan.store_id AND addition_id=plan.id;
    IF NOT FOUND OR to_jsonb(actual) IS DISTINCT FROM to_jsonb(expected) THEN
      RAISE EXCEPTION USING ERRCODE='P0293',MESSAGE='process addition persisted line mismatch'; END IF;
  END LOOP;
  SELECT count(*)::integer INTO base_count FROM native_item_process_lines WHERE store_id=plan.store_id AND addition_id=plan.id AND source_kind='ORIGINAL_ITEM_SNAPSHOT';
  IF plan.result_body->>'additionId' IS DISTINCT FROM plan.id::text OR plan.result_body->>'operationKey' IS DISTINCT FROM plan.operation_key
    OR plan.result_body->>'intakeId' IS DISTINCT FROM plan.intake_id::text OR plan.result_body->>'itemId' IS DISTINCT FROM plan.item_id::text
    OR plan.result_body->>'version' IS DISTINCT FROM plan.after_version::text
    OR plan.result_body->>'beforeTotalWon' IS DISTINCT FROM plan.before_price->'intake'->>6
    OR plan.result_body->>'afterTotalWon' IS DISTINCT FROM plan.after_price->'intake'->>6
    OR plan.result_body->'beforePricingComplete' IS DISTINCT FROM plan.before_price->'intake'->7
    OR plan.result_body->'afterPricingComplete' IS DISTINCT FROM plan.after_price->'intake'->7
    OR plan.result_body->'beforePricingHasStartingPrice' IS DISTINCT FROM plan.before_price->'intake'->8
    OR plan.result_body->'afterPricingHasStartingPrice' IS DISTINCT FROM plan.after_price->'intake'->8
    OR plan.result_body->'createdBase' IS DISTINCT FROM to_jsonb(base_count=1)
    OR jsonb_array_length(plan.result_body->'addedLines')<>jsonb_array_length(plan.planned_lines)-base_count THEN
    RAISE EXCEPTION USING ERRCODE='P0293',MESSAGE='process addition result identity mismatch'; END IF;
  FOR expected_result IN SELECT value FROM jsonb_array_elements(plan.result_body->'addedLines') LOOP
    SELECT * INTO actual FROM native_item_process_lines WHERE store_id=plan.store_id AND addition_id=plan.id AND role='ADDITIONAL'
      AND id::text=expected_result->>'processLineId' AND client_line_id::text=expected_result->>'clientLineId';
    IF NOT FOUND OR actual.line_seq::text IS DISTINCT FROM expected_result->>'lineSeq' OR actual.label IS DISTINCT FROM expected_result->>'label'
      OR expected_result->'terms' IS DISTINCT FROM (SELECT native_process_price_terms(p) FROM native_effective_item_process_lines p WHERE p.id=actual.id) THEN
      RAISE EXCEPTION USING ERRCODE='P0293',MESSAGE='process addition result line mismatch'; END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM status_events WHERE store_id=plan.store_id AND intake_id=plan.intake_id AND laundry_item_id=plan.item_id
    AND event_type='PROCESS_ADDED' AND idempotency_key='item.process-addition.v1:'||plan.operation_key) THEN
    RAISE EXCEPTION USING ERRCODE='P0293',MESSAGE='process addition event missing'; END IF;
  PERFORM validate_native_process_item(plan.store_id,plan.intake_id,plan.item_id);
  PERFORM validate_native_process_intake(plan.store_id,plan.intake_id);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.validate_native_process_intake(target_store uuid, target_intake uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; effective jsonb;
BEGIN
  IF NOT native_intake_has_effective_product_groups(target_store,target_intake) THEN
    PERFORM validate_native_process_intake_before_046(target_store,target_intake); RETURN; END IF;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=target_store AND id=target_intake;
  effective:=native_intake_effective_price(target_store,target_intake);
  IF ROW(parent.subtotal_won,parent.discount_won,parent.service_fee_won,parent.total_won,parent.pricing_complete,parent.pricing_has_starting_price)
    IS DISTINCT FROM ROW((effective->>'subtotalWon')::integer,(effective->>'discountWon')::integer,
      (effective->>'serviceFeeWon')::integer,(effective->>'totalWon')::integer,(effective->>'pricingComplete')::boolean,
      (effective->>'hasStartingPrice')::boolean) THEN
    RAISE EXCEPTION USING ERRCODE='P0460',MESSAGE='group intake projection differs from effective price'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.validate_native_process_intake_before_046(target_store uuid, target_intake uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; subtotal bigint; discount bigint; known boolean; starting boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM native_item_process_lines WHERE store_id=target_store AND intake_id=target_intake) THEN RETURN; END IF;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=target_store AND id=target_intake;
  IF NOT FOUND THEN RAISE EXCEPTION 'native process intake missing'; END IF;
  -- Whole cancellation deliberately retains the original header amounts;
  -- partial cancellation recalculates the still-active items as before.
  IF parent.intake_state='CANCELLED' THEN RETURN; END IF;
  SELECT COALESCE(sum(list_price_won_snapshot),0),COALESCE(sum(discount_won_snapshot),0),
    COALESCE(bool_and(list_price_won_snapshot IS NOT NULL),true),COALESCE(bool_or(price_is_starting_snapshot),false)
    INTO subtotal,discount,known,starting FROM laundry_items
    WHERE store_id=target_store AND intake_id=target_intake AND cancelled_at IS NULL;
  IF parent.subtotal_won IS DISTINCT FROM subtotal OR parent.discount_won IS DISTINCT FROM discount
    OR parent.total_won IS DISTINCT FROM subtotal-discount+parent.service_fee_won
    OR parent.pricing_complete IS DISTINCT FROM known OR parent.pricing_has_starting_price IS DISTINCT FROM starting THEN
    RAISE EXCEPTION USING ERRCODE='P0254', MESSAGE='native process intake aggregate mismatch';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_native_process_item(target_store uuid, target_intake uuid, target_item uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE physical laundry_items%ROWTYPE; base native_effective_item_process_lines%ROWTYPE;
  n integer; highest integer; known boolean; subtotal bigint; discount bigint; total bigint; starting boolean;
BEGIN
  SELECT count(*)::integer,max(line_seq),bool_and(list_price_won IS NOT NULL),sum(list_price_won),sum(discount_won),sum(final_price_won),bool_or(is_starting_price)
    INTO n,highest,known,subtotal,discount,total,starting FROM native_effective_item_process_lines
    WHERE store_id=target_store AND intake_id=target_intake AND item_id=target_item;
  IF n=0 THEN
    IF EXISTS (SELECT 1 FROM laundry_items WHERE store_id=target_store AND intake_id=target_intake
      AND id=target_item AND price_status_snapshot='MULTI_PROCESS') THEN
      RAISE EXCEPTION USING ERRCODE='P0254',MESSAGE='native process marked item has no process rows';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO physical FROM laundry_items WHERE store_id=target_store AND intake_id=target_intake AND id=target_item;
  IF NOT FOUND THEN RAISE EXCEPTION 'native process item missing'; END IF;
  SELECT * INTO base FROM native_effective_item_process_lines
    WHERE store_id=target_store AND intake_id=target_intake AND item_id=target_item AND role='BASE';
  IF NOT FOUND OR n<1 OR n>11 OR highest<>n THEN
    RAISE EXCEPTION USING ERRCODE='P0254',MESSAGE='native process lines require contiguous base and additional rows';
  END IF;
  IF n=1 AND NOT EXISTS (
    SELECT 1 FROM native_intake_product_group_base_snapshots binding
    JOIN native_intake_product_group_components component
      ON component.store_id=binding.store_id AND component.intake_id=binding.intake_id
        AND component.group_id=binding.group_id AND component.component_key=binding.component_key
        AND component.item_id=binding.item_id
    WHERE binding.store_id=target_store AND binding.intake_id=target_intake AND binding.item_id=target_item
      AND binding.base_process_line_id=base.id AND base.role='BASE' AND base.line_seq=1
  ) AND NOT EXISTS (
    SELECT 1 FROM native_item_process_lines original
    WHERE original.store_id=target_store AND original.intake_id=target_intake AND original.item_id=target_item
      AND original.id=base.id AND original.role='BASE' AND original.line_seq=1
      AND original.source_kind='NATIVE_PROCESS' AND original.addition_id IS NULL
      AND original.price_status='UNDECIDED' AND original.manual_price_won IS NULL
      AND original.list_price_won IS NULL AND original.discount_won IS NULL AND original.final_price_won IS NULL
      AND NOT original.is_starting_price
  ) THEN
    RAISE EXCEPTION USING ERRCODE='P0254',MESSAGE='single native base requires original explicitly undecided price';
  END IF;
  IF ROW(physical.catalog_item_id,physical.catalog_item_name_snapshot,physical.laundry_method_id)
    IS DISTINCT FROM ROW(base.catalog_item_id,base.catalog_item_name,base.laundry_method_id)
    OR physical.pricing_override_source IS DISTINCT FROM (CASE WHEN base.manual_price_won IS NOT NULL THEN 'MANUAL' WHEN base.method_pricing_mode='REPLACE' THEN 'METHOD' ELSE NULL END)
    OR physical.pricing_override_won_snapshot IS DISTINCT FROM (CASE WHEN base.manual_price_won IS NOT NULL OR base.method_pricing_mode='REPLACE' THEN base.list_price_won ELSE NULL END)
    OR physical.list_price_won_snapshot IS DISTINCT FROM (CASE WHEN known THEN subtotal ELSE NULL END)
    OR physical.discount_won_snapshot IS DISTINCT FROM (CASE WHEN known THEN discount ELSE NULL END)
    OR physical.final_price_won_snapshot IS DISTINCT FROM (CASE WHEN known THEN total ELSE NULL END)
    OR physical.price_is_starting_snapshot IS DISTINCT FROM starting OR physical.price_status_snapshot IS DISTINCT FROM 'MULTI_PROCESS' THEN
    RAISE EXCEPTION USING ERRCODE='P0254',MESSAGE='native process item aggregate or base snapshot mismatch';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM status_events e WHERE e.store_id=target_store AND e.intake_id=target_intake AND e.event_type='INTAKE_CREATED') THEN
    RAISE EXCEPTION USING ERRCODE='P0254',MESSAGE='native process creation audit missing';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_native_process_price_correction() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE plan native_intake_process_price_corrections%ROWTYPE; parent laundry_intakes%ROWTYPE; physical laundry_items%ROWTYPE;
  expected jsonb; actual native_item_process_price_overrides%ROWTYPE; ledger text;
BEGIN
  IF TG_TABLE_NAME='native_intake_process_price_corrections' THEN
    SELECT * INTO plan FROM native_intake_process_price_corrections WHERE id=NEW.id;
  ELSE SELECT * INTO plan FROM native_intake_process_price_corrections WHERE id=NEW.correction_id; END IF;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=plan.store_id AND id=plan.intake_id;
  SELECT * INTO physical FROM laundry_items WHERE store_id=plan.store_id AND intake_id=plan.intake_id AND id=plan.item_id;
  SELECT count(*)::text INTO ledger FROM native_payment_allocations WHERE store_id=plan.store_id AND intake_id=plan.intake_id;
  IF parent.customer_id IS DISTINCT FROM plan.customer_id OR parent.version IS DISTINCT FROM plan.after_version
    OR parent.intake_state IS DISTINCT FROM 'CONFIRMED' OR parent.cancelled_at IS NOT NULL OR physical.cancelled_at IS NOT NULL
    OR ledger IS DISTINCT FROM plan.expected_payment_ledger_revision
    OR native_intake_addition_item_snapshot(physical) IS DISTINCT FROM plan.after_item
    OR native_intake_price_snapshot(plan.store_id,plan.intake_id) IS DISTINCT FROM plan.after_price
    OR (SELECT count(*) FROM native_item_process_price_overrides WHERE store_id=plan.store_id AND correction_id=plan.id)<>jsonb_array_length(plan.planned_lines) THEN
    RAISE EXCEPTION USING ERRCODE='P0263',MESSAGE='process price correction final state mismatch';
  END IF;
  FOR expected IN SELECT value FROM jsonb_array_elements(plan.planned_lines) LOOP
    SELECT * INTO actual FROM native_item_process_price_overrides WHERE store_id=plan.store_id AND correction_id=plan.id
      AND process_line_id=(expected->>'processLineId')::uuid;
    IF NOT FOUND OR actual.before_terms IS DISTINCT FROM expected->'before' OR actual.after_terms IS DISTINCT FROM expected->'after'
      OR actual.previous_override_id::text IS DISTINCT FROM expected->>'previousOverrideId' THEN
      RAISE EXCEPTION USING ERRCODE='P0263',MESSAGE='process price correction line mismatch';
    END IF;
  END LOOP;
  IF plan.result_body->>'correctionId' IS DISTINCT FROM plan.id::text OR plan.result_body->>'operationKey' IS DISTINCT FROM plan.operation_key
    OR plan.result_body->>'intakeId' IS DISTINCT FROM plan.intake_id::text OR plan.result_body->>'itemId' IS DISTINCT FROM plan.item_id::text
    OR plan.result_body->>'version' IS DISTINCT FROM plan.after_version::text
    OR plan.result_body->>'beforeTotalWon' IS DISTINCT FROM plan.before_price->'intake'->>6
    OR plan.result_body->>'afterTotalWon' IS DISTINCT FROM plan.after_price->'intake'->>6 THEN
    RAISE EXCEPTION USING ERRCODE='P0263',MESSAGE='process price correction stored result mismatch';
  END IF;
  PERFORM validate_native_process_item(plan.store_id,plan.intake_id,plan.item_id);
  PERFORM validate_native_process_intake(plan.store_id,plan.intake_id);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_native_product_template_revision() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  target_revision bigint;
  expected_component_count integer;
  expected_has_group_charge boolean;
  actual_component_count integer;
  group_charge_count integer;
  included_count integer;
BEGIN
  target_revision := COALESCE(
    (to_jsonb(NEW) ->> 'revision')::bigint,
    (to_jsonb(NEW) ->> 'template_revision')::bigint
  );
  SELECT revision.component_count, revision.has_group_charge
    INTO expected_component_count, expected_has_group_charge
    FROM native_product_template_revisions revision
    WHERE revision.store_id = NEW.store_id
      AND revision.template_id = NEW.template_id
      AND revision.revision = target_revision;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0373', MESSAGE = 'product template revision missing';
  END IF;
  SELECT COUNT(*)::integer,
         COUNT(*) FILTER (WHERE price_decision_kind = 'INCLUDED_IN_GROUP')::integer
    INTO actual_component_count, included_count
    FROM native_product_template_components
    WHERE store_id = NEW.store_id
      AND template_id = NEW.template_id
      AND template_revision = target_revision;
  SELECT COUNT(*)::integer INTO group_charge_count
    FROM native_product_template_group_charges
    WHERE store_id = NEW.store_id
      AND template_id = NEW.template_id
      AND template_revision = target_revision;
  IF actual_component_count <> expected_component_count OR NOT EXISTS (
    SELECT 1
    FROM native_product_template_components component
    WHERE component.store_id = NEW.store_id
      AND component.template_id = NEW.template_id
      AND component.template_revision = target_revision
    HAVING MIN(component.component_sequence) = 1
      AND MAX(component.component_sequence) = COUNT(*)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0373', MESSAGE = 'product template components are incomplete';
  END IF;
  IF group_charge_count <> (CASE WHEN expected_has_group_charge THEN 1 ELSE 0 END)
    OR expected_has_group_charge <> (included_count > 0) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0373', MESSAGE = 'product template group charge is orphaned';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_price_operation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- S5 price ledger head (S5 plan D5): the transaction stamp is the server's own; a value the caller
  -- sent is overwritten. A replica copy skips this trigger and keeps whatever it writes, so a copy tool must write
  -- NULL (S5 plan D5, U8): another cluster's stamp could equal a transaction of this one, and NULL matches no guard.
  NEW.xact_id := pg_current_xact_id();
  IF EXISTS (
      SELECT 1 FROM price_operations operation
      WHERE operation.store_id = NEW.store_id
        AND operation.intake_id = NEW.intake_id
        AND operation.xact_id = NEW.xact_id
    ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P7101', MESSAGE = 'one price operation per intake transaction';
  END IF;
  -- The creation head is the intake's first price operation, once, written in the intake's own creation transaction
  -- before its items (S5 U5): note_intake_created marked the intake as inserted by this transaction (savepoints
  -- included), and it has no item yet. The writers insert it right after the intake row (the head's key to the intake
  -- is not deferrable).
  IF NEW.kind = 'INTAKE_CREATE' AND EXISTS (
      SELECT 1 FROM price_operations operation WHERE operation.store_id = NEW.store_id AND operation.intake_id = NEW.intake_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'intake creation must be the intake''s first price operation';
  END IF;
  IF NEW.kind = 'INTAKE_CREATE' AND (
      position(NEW.store_id::text || ':' || NEW.intake_id::text || ';' IN COALESCE(current_setting('counter.created_intakes', true), '')) = 0
      OR EXISTS (SELECT 1 FROM laundry_items item WHERE item.store_id = NEW.store_id AND item.intake_id = NEW.intake_id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'intake creation must be written in the intake''s creation transaction, before its items';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_price_operation_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'P7103', MESSAGE = 'price operation history is append-only';
END;
$$;

CREATE OR REPLACE FUNCTION public.check_price_operation_commit() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; target record;
BEGIN
  -- S5 plan D8, run at commit. INTAKE_CREATE learns its final version and total only after confirm, so it is checked
  -- by the intake's own price validators (those verify_intake_price_consistency reports); every other kind names the
  -- version and total it leaves behind.
  SELECT * INTO parent FROM laundry_intakes WHERE store_id = NEW.store_id AND id = NEW.intake_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'price operation intake missing at commit';
  END IF;
  -- A kind that has an operation table commits only with its row (the row's binder made or checked this head).
  IF NEW.kind NOT IN ('INTAKE_CREATE', 'UNPOSTED_EDIT') AND NOT EXISTS (
      SELECT 1 FROM native_intake_cancellations c WHERE NEW.kind = 'CANCELLATION' AND c.store_id = NEW.store_id AND c.id = NEW.operation_id
      UNION ALL SELECT 1 FROM native_intake_item_additions c WHERE NEW.kind = 'ITEM_ADDITION' AND c.store_id = NEW.store_id AND c.id = NEW.operation_id
      UNION ALL SELECT 1 FROM native_intake_process_additions c WHERE NEW.kind = 'PROCESS_ADDITION' AND c.store_id = NEW.store_id AND c.id = NEW.operation_id
      UNION ALL SELECT 1 FROM native_intake_process_price_corrections c WHERE NEW.kind = 'PROCESS_PRICE_CORRECTION' AND c.store_id = NEW.store_id AND c.id = NEW.operation_id
      UNION ALL SELECT 1 FROM native_legacy_item_price_corrections c WHERE NEW.kind = 'LEGACY_PRICE_CORRECTION' AND c.store_id = NEW.store_id AND c.id = NEW.operation_id
      UNION ALL SELECT 1 FROM native_intake_product_group_price_corrections c WHERE NEW.kind = 'GROUP_PRICE_CORRECTION' AND c.store_id = NEW.store_id AND c.id = NEW.operation_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'price operation row missing at commit';
  END IF;
  IF NEW.kind = 'INTAKE_CREATE' THEN
    IF NEW.after_version IS NOT NULL AND parent.version IS DISTINCT FROM NEW.after_version THEN
      RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'price operation version differs at commit';
    END IF;
    -- The same validators as verify_intake_price_consistency, run here so a refusal keeps the validator's own code
    -- (S5 U5): the creation head's check fires before the other deferred checks of the creation, which raise these.
    FOR target IN SELECT li.id FROM laundry_items li WHERE li.store_id = NEW.store_id AND li.intake_id = NEW.intake_id ORDER BY li.id LOOP
      PERFORM validate_native_process_item(NEW.store_id, NEW.intake_id, target.id);
    END LOOP;
    FOR target IN SELECT g.id FROM native_intake_product_groups g WHERE g.store_id = NEW.store_id AND g.intake_id = NEW.intake_id ORDER BY g.id LOOP
      PERFORM validate_native_intake_product_group(NEW.store_id, NEW.intake_id, target.id);
    END LOOP;
    PERFORM validate_native_process_intake(NEW.store_id, NEW.intake_id);
  ELSIF parent.version IS DISTINCT FROM NEW.after_version
    OR (NEW.after_total_won IS NOT NULL AND parent.total_won IS DISTINCT FROM NEW.after_total_won) THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'price operation result differs at commit';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.bind_price_operation_child() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE expected_kind text := TG_ARGV[0]; bound price_operations%ROWTYPE;
BEGIN
  -- S5 plan D3 (U4b): every operation row hangs under one price ledger head with the same id. A writer may insert the
  -- head first; otherwise the operation row creates it here, from its own fields, at the moment the existing guards
  -- already require it. Either way head and row must agree, in this very transaction.
  SELECT * INTO bound FROM price_operations WHERE store_id = NEW.store_id AND operation_id = NEW.id;
  IF NOT FOUND THEN
    INSERT INTO price_operations(store_id, operation_id, intake_id, customer_id, kind, operation_key, before_version, after_version)
    VALUES (NEW.store_id, NEW.id, NEW.intake_id, NEW.customer_id, expected_kind, NEW.operation_key, NEW.before_version, NEW.after_version)
    RETURNING * INTO bound;
  END IF;
  IF (bound.kind, bound.intake_id, bound.customer_id, bound.operation_key, bound.before_version, bound.after_version)
      IS DISTINCT FROM (expected_kind, NEW.intake_id, NEW.customer_id, NEW.operation_key, NEW.before_version, NEW.after_version)
    OR bound.xact_id IS DISTINCT FROM pg_current_xact_id()
    OR NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text::bigint THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'price operation row does not match its head';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.discount_rule_line_eligible(rule jsonb, line_kind text, catalog_item_id text, category text, list_won bigint, item_starting_price boolean, item_fully_priced boolean) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
  -- S5 plan 1.2 (P2-3): which lines a rule may discount, as calculator counter-discount-rules-v1 decides it
  -- (src/device-core/pricing/kernel.ts computeRuleIntakePricing). No amount is computed here.
  SELECT CASE
    WHEN line_kind = 'REPAIR' THEN false
    WHEN rule->>'method' = 'PERCENT' AND line_kind = 'GROUP_COMPONENT' THEN true
    WHEN rule->>'method' = 'PERCENT' AND line_kind = 'PROCESS' THEN true
    WHEN rule->>'method' = 'FIXED' AND line_kind = 'PROCESS' THEN item_fully_priced AND NOT item_starting_price AND COALESCE(list_won > 0, false)
    ELSE false END
    AND (line_kind = 'GROUP_COMPONENT' OR (
      NOT COALESCE(catalog_item_id = ANY (ARRAY(SELECT jsonb_array_elements_text(rule->'excludedCatalogItemIds'))), false)
      AND (COALESCE(jsonb_typeof(rule->'targetCategoryIds'), 'null') = 'null'
        OR COALESCE(category = ANY (ARRAY(SELECT jsonb_array_elements_text(rule->'targetCategoryIds'))), false))));
$$;

CREATE OR REPLACE FUNCTION public.discount_rule_revision_json(target_store uuid, target_rule uuid, target_revision integer) RETURNS jsonb
    LANGUAGE sql STABLE
    AS $$
  -- The calculator's DiscountRuleV1 for one stored revision (kernel.ts storage mapping comment), key for key.
  SELECT jsonb_build_object('schemaVersion', 1, 'kind', 'RULE', 'ruleId', r.rule_id::text, 'revision', r.revision,
      'contentSha256', r.content_sha256, 'method', r.method, 'minSubtotalWon', r.min_subtotal_won,
      'targetCategoryIds', to_jsonb(r.target_category_ids), 'excludedCatalogItemIds', to_jsonb(r.excluded_catalog_item_ids),
      'capWon', r.cap_won, 'combinable', r.combinable)
    || CASE r.method WHEN 'PERCENT' THEN jsonb_build_object('valueBps', r.value_bps) ELSE jsonb_build_object('valueWon', r.value_won) END
  FROM discount_rule_revisions r
  WHERE r.store_id = target_store AND r.rule_id = target_rule AND r.revision = target_revision;
$$;

CREATE OR REPLACE FUNCTION public.prepare_discount_rule_revision() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE missing text;
BEGIN
  -- S5 plan 1.1/1.2: revisions of one rule are 1, 2, 3 ... in order, and every excluded item key is a catalog item of
  -- the same store (an array element cannot carry a foreign key, so it is checked here).
  PERFORM 1 FROM discount_rules WHERE store_id = NEW.store_id AND rule_id = NEW.rule_id FOR UPDATE;
  IF NEW.revision IS DISTINCT FROM COALESCE((SELECT max(r.revision) FROM discount_rule_revisions r
      WHERE r.store_id = NEW.store_id AND r.rule_id = NEW.rule_id), 0) + 1 THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'discount rule revisions are consecutive';
  END IF;
  SELECT key INTO missing FROM unnest(NEW.excluded_catalog_item_ids) key
  WHERE NOT EXISTS (SELECT 1 FROM price_catalog_items item WHERE item.store_id = NEW.store_id AND item.id = key) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'discount rule excludes an item that is not this store''s catalog item', DETAIL = missing;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_discount_history_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'P7103', MESSAGE = 'discount history is append-only';
END;
$$;

CREATE OR REPLACE FUNCTION public.bind_price_operation_discount_row() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- Discount evidence is written with an intake's creation (S5 plan 1.1 3'-2: later operations add no rule discount),
  -- in that head's own transaction, never added to it later.
  IF NOT EXISTS (SELECT 1 FROM price_operations head WHERE head.store_id = NEW.store_id AND head.operation_id = NEW.operation_id
      AND head.kind = 'INTAKE_CREATE' AND head.xact_id = pg_current_xact_id()) THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'discount evidence must be written with its price operation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_price_operation_discounts() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE head price_operations%ROWTYPE; parent laundry_intakes%ROWTYPE; app record; problem text; applications integer; shares_mode boolean;
  checked text; setting text;
BEGIN
  -- S5 plan 1.1 3'-3 and 1.2 P2-3, at commit: the stored discounts agree with the evidence the calculator saw, and the
  -- evidence agrees with the intake as stored. No amount is computed again; only sums, the eligible set, the minimum,
  -- the cap, exclusivity, the revision and its own status (a RETIRED revision row is never applied, S6 Q26), coverage
  -- and the stored line prices and flags are compared.
  -- Every evidence row queues this check, but one pass covers the whole operation. The evidence
  -- tables are append-only and written only in the head's own transaction, so the same operation with the same row
  -- counts has already passed in this transaction; any later row changes the counts and the next queued row checks again.
  -- The pass is kept per evidence table, that is per constraint trigger: a trigger made IMMEDIATE
  -- alone does not stand for the other two, whose events still check the intake and catalog as they are when they fire.
  -- Supported scope: a statement-level SET CONSTRAINTS (ALL or one of these triggers)
  -- and the check deferred to commit. Not supported: SET CONSTRAINTS called inside a statement that inserts evidence
  -- (from a function or RETURNING) and then, in the same transaction, a change to a checked input (catalog, intake, item,
  -- process line): that statement's own events fire at its end, after the change, and can be skipped on the same key.
  setting := 'counter.price_discounts_checked_' || replace(TG_TABLE_NAME, 'price_operation_discount_', '');
  checked := NEW.store_id::text || '/' || NEW.operation_id::text
    || '/' || (SELECT count(*) FROM price_operation_discount_applications a WHERE a.store_id = NEW.store_id AND a.operation_id = NEW.operation_id)
    || '/' || (SELECT count(*) FROM price_operation_discount_lines l WHERE l.store_id = NEW.store_id AND l.operation_id = NEW.operation_id)
    || '/' || (SELECT count(*) FROM price_operation_discount_shares s WHERE s.store_id = NEW.store_id AND s.operation_id = NEW.operation_id);
  IF current_setting(setting, true) IS NOT DISTINCT FROM checked THEN
    RETURN NULL;
  END IF;
  SELECT * INTO head FROM price_operations WHERE store_id = NEW.store_id AND operation_id = NEW.operation_id;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id = head.store_id AND id = head.intake_id;
  SELECT count(*) INTO applications FROM price_operation_discount_applications a
  WHERE a.store_id = NEW.store_id AND a.operation_id = NEW.operation_id;
  FOR app IN SELECT * FROM price_operation_discount_applications a
    WHERE a.store_id = NEW.store_id AND a.operation_id = NEW.operation_id ORDER BY a.app_seq
  LOOP
    IF app.discount_won IS DISTINCT FROM (SELECT COALESCE(sum(s.share_won), 0) FROM price_operation_discount_shares s
        WHERE s.store_id = app.store_id AND s.operation_id = app.operation_id AND s.app_seq = app.app_seq) THEN
      problem := 'SHARE_SUM';
    ELSIF EXISTS (
        (SELECT l.item_seq, l.line_seq FROM price_operation_discount_lines l
          WHERE l.store_id = app.store_id AND l.operation_id = app.operation_id
            AND discount_rule_line_eligible(app.rule_json, l.line_kind, l.catalog_item_id, l.category, l.list_won, l.item_starting_price, l.item_fully_priced)
         EXCEPT SELECT s.item_seq, s.line_seq FROM price_operation_discount_shares s
          WHERE s.store_id = app.store_id AND s.operation_id = app.operation_id AND s.app_seq = app.app_seq)
        UNION ALL
        (SELECT s.item_seq, s.line_seq FROM price_operation_discount_shares s
          WHERE s.store_id = app.store_id AND s.operation_id = app.operation_id AND s.app_seq = app.app_seq
         EXCEPT SELECT l.item_seq, l.line_seq FROM price_operation_discount_lines l
          WHERE l.store_id = app.store_id AND l.operation_id = app.operation_id
            AND discount_rule_line_eligible(app.rule_json, l.line_kind, l.catalog_item_id, l.category, l.list_won, l.item_starting_price, l.item_fully_priced))) THEN
      problem := 'ELIGIBLE_SET';
    ELSIF COALESCE((SELECT sum(l.list_won) FROM price_operation_discount_lines l
        WHERE l.store_id = app.store_id AND l.operation_id = app.operation_id
          AND discount_rule_line_eligible(app.rule_json, l.line_kind, l.catalog_item_id, l.category, l.list_won, l.item_starting_price, l.item_fully_priced)), 0)
        < COALESCE((app.rule_json->>'minSubtotalWon')::bigint, 0) THEN
      problem := 'MIN_SUBTOTAL';
    ELSIF jsonb_typeof(app.rule_json->'capWon') = 'number' AND app.discount_won > (app.rule_json->>'capWon')::bigint THEN
      problem := 'CAP';
    ELSIF (app.rule_json->>'combinable')::boolean IS NOT TRUE AND applications > 1 THEN
      problem := 'NOT_COMBINABLE';
    ELSIF (SELECT count(*) FROM price_operation_discount_applications other WHERE other.store_id = app.store_id
        AND other.operation_id = app.operation_id AND other.rule_json->>'ruleId' = app.rule_json->>'ruleId') > 1 THEN
      problem := 'DUPLICATE_RULE';
    ELSIF app.kind = 'RULE' AND app.rule_json IS DISTINCT FROM discount_rule_revision_json(app.store_id, app.rule_id, app.rule_revision) THEN
      problem := 'RULE_REVISION';
    ELSIF app.kind = 'RULE' AND (SELECT r.status FROM discount_rule_revisions r WHERE r.store_id = app.store_id
        AND r.rule_id = app.rule_id AND r.revision = app.rule_revision) IS DISTINCT FROM 'ACTIVE' THEN
      problem := 'RULE_RETIRED';
    ELSIF (app.rule_json->>'kind') IS DISTINCT FROM app.kind
      OR (app.kind = 'BUILTIN' AND (app.builtin_rule_id IS NULL OR (app.rule_json->>'ruleId') IS DISTINCT FROM app.builtin_rule_id)) THEN
      problem := 'APPLICATION_KIND';
    END IF;
    IF problem IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'price operation discount differs from its evidence', DETAIL = problem;
    END IF;
  END LOOP;
  IF applications = 0 THEN
    RETURN NULL;
  END IF;
  -- The evidence keys are exactly the lines the intake stores: one row per process line, or line 0 for an item without
  -- process lines. This check finds a stored line without evidence; LINE_MISSING below finds evidence that is no stored
  -- line, including a line 0 row for an item that has process lines, so no line is counted twice.
  IF EXISTS (
      SELECT item.item_seq, COALESCE(line.line_seq, 0) FROM laundry_items item
      LEFT JOIN native_item_process_lines line ON line.store_id = item.store_id AND line.intake_id = item.intake_id AND line.item_id = item.id
      WHERE item.store_id = head.store_id AND item.intake_id = head.intake_id
      EXCEPT SELECT l.item_seq, l.line_seq FROM price_operation_discount_lines l
      WHERE l.store_id = NEW.store_id AND l.operation_id = NEW.operation_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'price operation discount differs from its evidence', DETAIL = 'EVIDENCE_COVERAGE';
  END IF;
  -- Shares mode (a stored rule or a fixed amount took part): the rate is 0 on the intake and its lines (S5 plan 1.1
  -- 3'-2, 9b), and each stored line discount is exactly its shares.
  shares_mode := EXISTS (SELECT 1 FROM price_operation_discount_applications a WHERE a.store_id = NEW.store_id
    AND a.operation_id = NEW.operation_id AND (a.kind = 'RULE' OR a.rule_json->>'method' = 'FIXED'));
  IF shares_mode AND (parent.discount_basis_points <> 0 OR EXISTS (SELECT 1 FROM native_item_process_lines line
      WHERE line.store_id = head.store_id AND line.intake_id = head.intake_id AND line.discount_basis_points <> 0)) THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'price operation discount differs from its evidence', DETAIL = 'SHARES_MODE_RATE';
  END IF;
  -- Each evidence row is the line the intake stores: price, catalog item and revision, category, kind (repair before
  -- group component, as the calculator never discounts a repair line), starting price and fully priced item.
  SELECT checked.problem INTO problem FROM (SELECT l.item_seq, l.line_seq, CASE
      WHEN item.id IS NULL OR (l.line_seq > 0 AND line.id IS NULL) OR (l.line_seq = 0 AND processed.item_id IS NOT NULL) THEN 'LINE_MISSING'
      WHEN (CASE WHEN l.line_seq = 0 THEN item.list_price_won_snapshot::bigint ELSE line.list_price_won::bigint END) IS DISTINCT FROM l.list_won
        OR item.catalog_item_id IS DISTINCT FROM l.catalog_item_id
        OR (catalog.revision, catalog.category) IS DISTINCT FROM (l.catalog_revision, l.category)
        OR l.line_kind IS DISTINCT FROM (CASE
          WHEN (CASE WHEN l.line_seq = 0 THEN item.pricing_override_source = 'METHOD' ELSE line.method_pricing_mode = 'REPLACE' END) THEN 'REPAIR'
          WHEN component.item_id IS NOT NULL THEN 'GROUP_COMPONENT' ELSE 'PROCESS' END)
        OR l.item_starting_price IS DISTINCT FROM COALESCE(item.price_is_starting_snapshot, false)
        OR l.item_fully_priced IS DISTINCT FROM (item.list_price_won_snapshot IS NOT NULL) THEN 'LINE_EVIDENCE'
      WHEN COALESCE(shares.total, 0) > COALESCE(l.list_won, 0) THEN 'LINE_OVER_PRICE'
      WHEN shares_mode AND COALESCE(shares.total, 0) IS DISTINCT FROM
        COALESCE(CASE WHEN l.line_seq = 0 THEN item.discount_won_snapshot::bigint ELSE line.discount_won::bigint END, 0) THEN 'LINE_DISCOUNT'
    END AS problem
  FROM price_operation_discount_lines l
  LEFT JOIN laundry_items item ON item.store_id = l.store_id AND item.intake_id = head.intake_id AND item.item_seq = l.item_seq
  LEFT JOIN native_item_process_lines line ON l.line_seq > 0 AND line.store_id = l.store_id AND line.intake_id = head.intake_id
    AND line.item_id = item.id AND line.line_seq = l.line_seq
  LEFT JOIN price_catalog_items catalog ON catalog.store_id = l.store_id AND catalog.id = item.catalog_item_id
  LEFT JOIN LATERAL (SELECT p.item_id FROM native_item_process_lines p WHERE p.store_id = l.store_id
    AND p.intake_id = head.intake_id AND p.item_id = item.id LIMIT 1) processed ON true
  LEFT JOIN LATERAL (SELECT c.item_id FROM native_intake_product_group_components c WHERE c.store_id = l.store_id
    AND c.intake_id = head.intake_id AND c.item_id = item.id LIMIT 1) component ON true
  LEFT JOIN LATERAL (SELECT sum(s.share_won) AS total FROM price_operation_discount_shares s WHERE s.store_id = l.store_id
    AND s.operation_id = l.operation_id AND s.item_seq = l.item_seq AND s.line_seq = l.line_seq) shares ON true
  WHERE l.store_id = NEW.store_id AND l.operation_id = NEW.operation_id) checked
  WHERE checked.problem IS NOT NULL
  ORDER BY checked.item_seq, checked.line_seq LIMIT 1;
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P7102', MESSAGE = 'price operation discount differs from its evidence', DETAIL = problem;
  END IF;
  PERFORM set_config(setting, checked, true);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.native_discount_share_item_locked(item public.laundry_items) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  -- S5 ⑨c: a discounted item of a shares-mode intake (rate 0) whose stored
  -- discount came from a percent application or from several applications. Its shares cannot be computed again, so
  -- its list price and its processes are locked (P0541): the price guard refuses a changed list price, and process
  -- additions and process price corrections refuse the item whatever their amounts. A single fixed amount (today's
  -- fixed coupon) is not locked here.
  SELECT COALESCE(item.discount_won_snapshot, 0) > 0
    AND item.price_status_snapshot IS DISTINCT FROM 'EZHARA_IMPORTED'
    AND COALESCE((SELECT intake.discount_basis_points = 0 FROM public.laundry_intakes intake
      WHERE intake.store_id = item.store_id AND intake.id = item.intake_id), false)
    AND (SELECT count(*) FILTER (WHERE application.discount_won > 0) >= 2
        OR COALESCE(bool_or(application.discount_won > 0 AND application.rule_json->>'method' = 'PERCENT'), false)
      FROM public.price_operations operation JOIN public.price_operation_discount_applications application
        ON application.store_id = operation.store_id AND application.operation_id = operation.operation_id
      WHERE operation.store_id = item.store_id AND operation.intake_id = item.intake_id)
$$;

CREATE OR REPLACE FUNCTION public.reject_price_catalog_item_event_rewrite() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- S5 plan D15: a catalog price event is history, written once and never changed.
  RAISE EXCEPTION USING ERRCODE = 'P7103', MESSAGE = 'catalog price history is append-only';
END;
$$;

CREATE OR REPLACE FUNCTION public.record_laundry_method_price_event() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- S5 plan D15: every change of a laundry method's default price is kept, whoever
  -- writes it (settings, sync or raw SQL), because the trigger records it. The trigger fires only when the price changed.
  INSERT INTO laundry_method_price_events(store_id, laundry_method_id, method_revision, before_default_price_won, after_default_price_won)
  VALUES (NEW.store_id, NEW.id, NEW.revision, OLD.default_price_won, NEW.default_price_won);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_laundry_method_price_event_rewrite() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- S5 plan D15: a laundry method price event is history, written once and never changed.
  RAISE EXCEPTION USING ERRCODE = 'P7103', MESSAGE = 'laundry method price history is append-only';
END;
$$;

ALTER TABLE ONLY public.api_idempotency_keys
    ADD CONSTRAINT api_idempotency_keys_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.api_idempotency_keys
    ADD CONSTRAINT api_idempotency_keys_store_id_scope_idempotency_key_key UNIQUE (store_id, scope, idempotency_key);

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.item_handoff_events
    ADD CONSTRAINT item_handoff_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.item_handoff_events
    ADD CONSTRAINT item_handoff_events_store_id_idempotency_key_key UNIQUE (store_id, idempotency_key);

ALTER TABLE ONLY public.item_handoff_events
    ADD CONSTRAINT item_handoff_events_store_id_laundry_item_id_handoff_revisi_key UNIQUE (store_id, laundry_item_id, handoff_revision);

ALTER TABLE ONLY public.item_storage_events
    ADD CONSTRAINT item_storage_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.item_storage_events
    ADD CONSTRAINT item_storage_events_store_id_idempotency_key_key UNIQUE (store_id, idempotency_key);

ALTER TABLE ONLY public.item_storage_events
    ADD CONSTRAINT item_storage_events_store_id_laundry_item_id_storage_revisi_key UNIQUE (store_id, laundry_item_id, storage_revision);

ALTER TABLE ONLY public.laundry_intakes
    ADD CONSTRAINT laundry_intakes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.laundry_intakes
    ADD CONSTRAINT laundry_intakes_store_id_intake_no_key UNIQUE (store_id, intake_no);

ALTER TABLE ONLY public.laundry_items
    ADD CONSTRAINT laundry_items_intake_id_item_seq_key UNIQUE (store_id, intake_id, item_seq);

ALTER TABLE ONLY public.laundry_items
    ADD CONSTRAINT laundry_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.laundry_methods
    ADD CONSTRAINT laundry_methods_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.laundry_methods
    ADD CONSTRAINT laundry_methods_store_id_code_key UNIQUE (store_id, code);

ALTER TABLE ONLY public.laundry_methods
    ADD CONSTRAINT laundry_methods_store_id_name_key UNIQUE (store_id, name);

ALTER TABLE ONLY public.native_completion_corrections
    ADD CONSTRAINT native_completion_corrections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_completion_corrections
    ADD CONSTRAINT native_completion_corrections_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_completion_corrections
    ADD CONSTRAINT native_completion_corrections_store_id_intake_id_after_vers_key UNIQUE (store_id, intake_id, after_version);

ALTER TABLE ONLY public.native_completion_corrections
    ADD CONSTRAINT native_completion_corrections_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_intake_cancellations
    ADD CONSTRAINT native_intake_cancellations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_intake_cancellations
    ADD CONSTRAINT native_intake_cancellations_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_intake_cancellations
    ADD CONSTRAINT native_intake_cancellations_store_id_intake_id_after_versio_key UNIQUE (store_id, intake_id, after_version);

ALTER TABLE ONLY public.native_intake_cancellations
    ADD CONSTRAINT native_intake_cancellations_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_intake_discount_facts
    ADD CONSTRAINT native_intake_discount_facts_pkey PRIMARY KEY (store_id, intake_id);

ALTER TABLE ONLY public.native_intake_item_additions
    ADD CONSTRAINT native_intake_item_additions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_intake_item_additions
    ADD CONSTRAINT native_intake_item_additions_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_intake_item_additions
    ADD CONSTRAINT native_intake_item_additions_store_id_intake_id_after_versi_key UNIQUE (store_id, intake_id, after_version);

ALTER TABLE ONLY public.native_intake_item_additions
    ADD CONSTRAINT native_intake_item_additions_store_id_intake_id_id_key UNIQUE (store_id, intake_id, id);

ALTER TABLE ONLY public.native_intake_item_additions
    ADD CONSTRAINT native_intake_item_additions_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_intake_item_discount_facts
    ADD CONSTRAINT native_intake_item_discount_facts_pkey PRIMARY KEY (store_id, item_id, fact_seq);

ALTER TABLE ONLY public.native_intake_process_additions
    ADD CONSTRAINT native_intake_process_additio_store_id_intake_id_after_vers_key UNIQUE (store_id, intake_id, after_version);

ALTER TABLE ONLY public.native_intake_process_additions
    ADD CONSTRAINT native_intake_process_additio_store_id_intake_id_item_id_id_key UNIQUE (store_id, intake_id, item_id, id);

ALTER TABLE ONLY public.native_intake_process_additions
    ADD CONSTRAINT native_intake_process_additions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_intake_process_additions
    ADD CONSTRAINT native_intake_process_additions_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_intake_process_additions
    ADD CONSTRAINT native_intake_process_additions_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_intake_process_price_corrections
    ADD CONSTRAINT native_intake_process_price_c_store_id_intake_id_after_vers_key UNIQUE (store_id, intake_id, after_version);

ALTER TABLE ONLY public.native_intake_process_price_corrections
    ADD CONSTRAINT native_intake_process_price_c_store_id_intake_id_item_id_id_key UNIQUE (store_id, intake_id, item_id, id);

ALTER TABLE ONLY public.native_intake_process_price_corrections
    ADD CONSTRAINT native_intake_process_price_correcti_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_intake_process_price_corrections
    ADD CONSTRAINT native_intake_process_price_corrections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_intake_process_price_corrections
    ADD CONSTRAINT native_intake_process_price_corrections_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_intake_product_group_base_snapshots
    ADD CONSTRAINT native_intake_product_group_b_store_id_base_process_line_id_key UNIQUE (store_id, base_process_line_id);

ALTER TABLE ONLY public.native_intake_product_group_base_snapshots
    ADD CONSTRAINT native_intake_product_group_base_snapshots_pkey PRIMARY KEY (store_id, intake_id, group_id, component_key);

ALTER TABLE ONLY public.native_intake_product_group_base_snapshots
    ADD CONSTRAINT native_intake_product_group_base_store_id_intake_id_item_id_key UNIQUE (store_id, intake_id, item_id);

ALTER TABLE ONLY public.native_intake_product_group_components
    ADD CONSTRAINT native_intake_product_group_c_store_id_initial_tag_assignme_key UNIQUE (store_id, initial_tag_assignment_id);

ALTER TABLE ONLY public.native_intake_product_group_components
    ADD CONSTRAINT native_intake_product_group_c_store_id_intake_id_client_ite_key UNIQUE (store_id, intake_id, client_item_key);

ALTER TABLE ONLY public.native_intake_product_group_components
    ADD CONSTRAINT native_intake_product_group_c_store_id_intake_id_group_id_c_key UNIQUE (store_id, intake_id, group_id, component_sequence);

ALTER TABLE ONLY public.native_intake_product_group_charges
    ADD CONSTRAINT native_intake_product_group_cha_store_id_intake_id_group_id_key UNIQUE (store_id, intake_id, group_id);

ALTER TABLE ONLY public.native_intake_product_group_charges
    ADD CONSTRAINT native_intake_product_group_charges_pkey PRIMARY KEY (store_id, intake_id, group_id, charge_key);

ALTER TABLE ONLY public.native_intake_product_group_components
    ADD CONSTRAINT native_intake_product_group_components_pkey PRIMARY KEY (store_id, intake_id, group_id, component_key);

ALTER TABLE ONLY public.native_intake_product_group_components
    ADD CONSTRAINT native_intake_product_group_components_store_id_item_id_key UNIQUE (store_id, item_id);

ALTER TABLE ONLY public.native_intake_product_group_price_overrides
    ADD CONSTRAINT native_intake_product_group_p_store_id_correction_id_target_key UNIQUE (store_id, correction_id, target_kind, target_key);

ALTER TABLE ONLY public.native_intake_product_group_price_corrections
    ADD CONSTRAINT native_intake_product_group_p_store_id_intake_id_after_vers_key UNIQUE (store_id, intake_id, after_version);

ALTER TABLE ONLY public.native_intake_product_group_price_corrections
    ADD CONSTRAINT native_intake_product_group_p_store_id_intake_id_group_id_i_key UNIQUE (store_id, intake_id, group_id, id);

ALTER TABLE ONLY public.native_intake_product_group_price_overrides
    ADD CONSTRAINT native_intake_product_group_p_store_id_intake_id_group_id_t_key UNIQUE (store_id, intake_id, group_id, target_kind, target_key, price_revision);

ALTER TABLE ONLY public.native_intake_product_group_price_corrections
    ADD CONSTRAINT native_intake_product_group_price_co_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_intake_product_group_price_corrections
    ADD CONSTRAINT native_intake_product_group_price_corrections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_intake_product_group_price_corrections
    ADD CONSTRAINT native_intake_product_group_price_corrections_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_intake_product_group_price_overrides
    ADD CONSTRAINT native_intake_product_group_price_overrides_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_intake_product_groups
    ADD CONSTRAINT native_intake_product_groups_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_intake_product_groups
    ADD CONSTRAINT native_intake_product_groups_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_intake_product_groups
    ADD CONSTRAINT native_intake_product_groups_store_id_intake_id_client_grou_key UNIQUE (store_id, intake_id, client_group_key);

ALTER TABLE ONLY public.native_intake_product_groups
    ADD CONSTRAINT native_intake_product_groups_store_id_intake_id_group_seque_key UNIQUE (store_id, intake_id, group_sequence);

ALTER TABLE ONLY public.native_intake_product_groups
    ADD CONSTRAINT native_intake_product_groups_store_id_intake_id_id_key UNIQUE (store_id, intake_id, id);

ALTER TABLE ONLY public.native_intake_product_groups
    ADD CONSTRAINT native_intake_product_groups_store_id_intake_id_id_templat_key1 UNIQUE (store_id, intake_id, id, template_id, template_revision, catalog_version_id);

ALTER TABLE ONLY public.native_intake_product_groups
    ADD CONSTRAINT native_intake_product_groups_store_id_intake_id_id_template_key UNIQUE (store_id, intake_id, id, template_id, template_revision);

ALTER TABLE ONLY public.native_item_attribute_events
    ADD CONSTRAINT native_item_attribute_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_item_options
    ADD CONSTRAINT native_item_options_name_unique UNIQUE (store_id, kind, normalized_name);

ALTER TABLE ONLY public.native_item_options
    ADD CONSTRAINT native_item_options_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_item_options
    ADD CONSTRAINT native_item_options_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_item_process_lines
    ADD CONSTRAINT native_item_process_lines_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_item_process_lines
    ADD CONSTRAINT native_item_process_lines_store_id_item_id_client_line_id_key UNIQUE (store_id, item_id, client_line_id);

ALTER TABLE ONLY public.native_item_process_lines
    ADD CONSTRAINT native_item_process_lines_store_id_item_id_line_seq_key UNIQUE (store_id, item_id, line_seq);

ALTER TABLE ONLY public.native_item_process_price_overrides
    ADD CONSTRAINT native_item_process_price_ove_store_id_correction_id_proces_key UNIQUE (store_id, correction_id, process_line_id);

ALTER TABLE ONLY public.native_item_process_price_overrides
    ADD CONSTRAINT native_item_process_price_ove_store_id_intake_id_item_id_pr_key UNIQUE (store_id, intake_id, item_id, process_line_id, id);

ALTER TABLE ONLY public.native_item_process_price_overrides
    ADD CONSTRAINT native_item_process_price_ove_store_id_process_line_id_line_key UNIQUE (store_id, process_line_id, line_revision);

ALTER TABLE ONLY public.native_item_process_price_overrides
    ADD CONSTRAINT native_item_process_price_overrides_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_item_work_checklist_events
    ADD CONSTRAINT native_item_work_checklist_ev_store_id_intake_id_item_id_id_key UNIQUE (store_id, intake_id, item_id, id, checklist_revision);

ALTER TABLE ONLY public.native_item_work_checklist_events
    ADD CONSTRAINT native_item_work_checklist_ev_store_id_item_id_checklist_re_key UNIQUE (store_id, item_id, checklist_revision);

ALTER TABLE ONLY public.native_item_work_checklist_event_lines
    ADD CONSTRAINT native_item_work_checklist_event_lines_pkey PRIMARY KEY (store_id, event_id, process_id);

ALTER TABLE ONLY public.native_item_work_checklist_events
    ADD CONSTRAINT native_item_work_checklist_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_item_work_checklist_events
    ADD CONSTRAINT native_item_work_checklist_events_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_legacy_item_price_corrections
    ADD CONSTRAINT native_legacy_item_price_corr_store_id_intake_id_after_vers_key UNIQUE (store_id, intake_id, after_version);

ALTER TABLE ONLY public.native_legacy_item_price_corrections
    ADD CONSTRAINT native_legacy_item_price_corr_store_id_intake_id_item_id_id_key UNIQUE (store_id, intake_id, item_id, id);

ALTER TABLE ONLY public.native_legacy_item_price_corrections
    ADD CONSTRAINT native_legacy_item_price_corr_store_id_item_id_item_price_r_key UNIQUE (store_id, item_id, item_price_revision);

ALTER TABLE ONLY public.native_legacy_item_price_corrections
    ADD CONSTRAINT native_legacy_item_price_corrections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_legacy_item_price_corrections
    ADD CONSTRAINT native_legacy_item_price_corrections_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_legacy_item_price_corrections
    ADD CONSTRAINT native_legacy_item_price_corrections_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_no_charge_confirmations
    ADD CONSTRAINT native_no_charge_confirmation_store_id_intake_id_expected_r_key UNIQUE (store_id, intake_id, expected_review_revision);

ALTER TABLE ONLY public.native_no_charge_confirmations
    ADD CONSTRAINT native_no_charge_confirmations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_no_charge_confirmations
    ADD CONSTRAINT native_no_charge_confirmations_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_no_charge_confirmations
    ADD CONSTRAINT native_no_charge_confirmations_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_no_charge_invalidations
    ADD CONSTRAINT native_no_charge_invalidations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_payment_allocations
    ADD CONSTRAINT native_payment_allocations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_payment_allocations
    ADD CONSTRAINT native_payment_allocations_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_payment_headers
    ADD CONSTRAINT native_payment_headers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_payment_headers
    ADD CONSTRAINT native_payment_headers_store_id_customer_id_id_key UNIQUE (store_id, customer_id, id);

ALTER TABLE ONLY public.native_payment_headers
    ADD CONSTRAINT native_payment_headers_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_payment_headers
    ADD CONSTRAINT native_payment_headers_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_hol_store_id_payment_allocation_i_key UNIQUE (store_id, payment_allocation_id);

ALTER TABLE ONLY public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_hol_store_id_payment_operation_k_key1 UNIQUE (store_id, payment_operation_key);

ALTER TABLE ONLY public.native_payment_reflection_holds
    ADD CONSTRAINT native_payment_reflection_hol_store_id_payment_operation_ke_key UNIQUE (store_id, payment_operation_key);

ALTER TABLE ONLY public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_hold_resol_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_hold_resoluti_store_id_payment_id_key UNIQUE (store_id, payment_id);

ALTER TABLE ONLY public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_hold_resolutions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_hold_resolutions_store_id_hold_id_key UNIQUE (store_id, hold_id);

ALTER TABLE ONLY public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_hold_resolutions_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_payment_reflection_hold_tenders
    ADD CONSTRAINT native_payment_reflection_hold_te_store_id_hold_id_line_seq_key UNIQUE (store_id, hold_id, line_seq);

ALTER TABLE ONLY public.native_payment_reflection_hold_tenders
    ADD CONSTRAINT native_payment_reflection_hold_tenders_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_payment_reflection_hold_tenders
    ADD CONSTRAINT native_payment_reflection_hold_tenders_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_payment_reflection_holds
    ADD CONSTRAINT native_payment_reflection_holds_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_payment_reflection_holds
    ADD CONSTRAINT native_payment_reflection_holds_store_id_customer_id_id_key UNIQUE (store_id, customer_id, id);

ALTER TABLE ONLY public.native_payment_reflection_holds
    ADD CONSTRAINT native_payment_reflection_holds_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_payment_reflection_holds
    ADD CONSTRAINT native_payment_reflection_holds_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_payment_tenders
    ADD CONSTRAINT native_payment_tenders_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_payment_tenders
    ADD CONSTRAINT native_payment_tenders_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_payment_write_guards
    ADD CONSTRAINT native_payment_write_guards_pkey PRIMARY KEY (store_id);

ALTER TABLE ONLY public.native_product_template_components
    ADD CONSTRAINT native_product_template_compo_store_id_template_id_templat_key1 UNIQUE (store_id, template_id, template_revision, component_key, component_revision);

ALTER TABLE ONLY public.native_product_template_components
    ADD CONSTRAINT native_product_template_compo_store_id_template_id_template_key UNIQUE (store_id, template_id, template_revision, component_sequence);

ALTER TABLE ONLY public.native_product_template_components
    ADD CONSTRAINT native_product_template_components_pkey PRIMARY KEY (store_id, template_id, template_revision, component_key);

ALTER TABLE ONLY public.native_product_template_group_charges
    ADD CONSTRAINT native_product_template_group_charges_pkey PRIMARY KEY (store_id, template_id, template_revision, charge_key);

ALTER TABLE ONLY public.native_product_template_group_charges
    ADD CONSTRAINT native_product_template_group_store_id_template_id_template_key UNIQUE (store_id, template_id, template_revision);

ALTER TABLE ONLY public.native_product_template_revisions
    ADD CONSTRAINT native_product_template_revis_store_id_template_id_fingerpr_key UNIQUE (store_id, template_id, fingerprint);

ALTER TABLE ONLY public.native_product_template_revisions
    ADD CONSTRAINT native_product_template_revis_store_id_template_id_revision_key UNIQUE (store_id, template_id, revision, catalog_version_id);

ALTER TABLE ONLY public.native_product_template_revisions
    ADD CONSTRAINT native_product_template_revisions_pkey PRIMARY KEY (store_id, template_id, revision);

ALTER TABLE ONLY public.native_product_template_revisions
    ADD CONSTRAINT native_product_template_revisions_store_id_operation_key_key UNIQUE (store_id, operation_key);

ALTER TABLE ONLY public.native_product_templates
    ADD CONSTRAINT native_product_templates_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.native_product_templates
    ADD CONSTRAINT native_product_templates_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.native_product_templates
    ADD CONSTRAINT native_product_templates_store_id_template_key_key UNIQUE (store_id, template_key);

ALTER TABLE ONLY public.physical_tag_records
    ADD CONSTRAINT physical_tag_records_pkey PRIMARY KEY (store_id, id);

ALTER TABLE ONLY public.physical_tag_records
    ADD CONSTRAINT physical_tag_records_store_id_laundry_item_id_slot_id_key UNIQUE (store_id, laundry_item_id, slot, id);

ALTER TABLE ONLY public.physical_tag_records
    ADD CONSTRAINT physical_tag_records_store_id_laundry_item_id_slot_seq_key UNIQUE (store_id, laundry_item_id, slot, seq);

ALTER TABLE ONLY public.price_adjustment_rules
    ADD CONSTRAINT price_adjustment_rules_catalog_version_id_source_key_key UNIQUE (catalog_version_id, source_key);

ALTER TABLE ONLY public.price_adjustment_rules
    ADD CONSTRAINT price_adjustment_rules_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.price_catalog_categories
    ADD CONSTRAINT price_catalog_categories_catalog_version_id_name_key UNIQUE (catalog_version_id, name);

ALTER TABLE ONLY public.price_catalog_categories
    ADD CONSTRAINT price_catalog_categories_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.price_catalog_items
    ADD CONSTRAINT price_catalog_items_catalog_version_id_source_key_key UNIQUE (catalog_version_id, source_key);

ALTER TABLE ONLY public.price_catalog_items
    ADD CONSTRAINT price_catalog_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.price_catalog_items
    ADD CONSTRAINT price_catalog_items_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.price_catalog_versions
    ADD CONSTRAINT price_catalog_versions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.price_catalog_versions
    ADD CONSTRAINT price_catalog_versions_store_id_version_key_key UNIQUE (store_id, version_key);

ALTER TABLE ONLY public.price_option_mappings
    ADD CONSTRAINT price_option_mappings_catalog_version_id_source_key_key UNIQUE (catalog_version_id, source_key);

ALTER TABLE ONLY public.discount_rule_revisions
    ADD CONSTRAINT discount_rule_revisions_pkey PRIMARY KEY (store_id, rule_id, revision);

ALTER TABLE ONLY public.discount_rules
    ADD CONSTRAINT discount_rules_pkey PRIMARY KEY (store_id, rule_id);

ALTER TABLE ONLY public.discount_rules
    ADD CONSTRAINT discount_rules_store_id_rule_key_key UNIQUE (store_id, rule_key);

ALTER TABLE ONLY public.price_operation_discount_applications
    ADD CONSTRAINT price_operation_discount_applications_pkey PRIMARY KEY (store_id, operation_id, app_seq);

ALTER TABLE ONLY public.price_operation_discount_lines
    ADD CONSTRAINT price_operation_discount_lines_pkey PRIMARY KEY (store_id, operation_id, item_seq, line_seq);

ALTER TABLE ONLY public.price_operation_discount_shares
    ADD CONSTRAINT price_operation_discount_shares_pkey PRIMARY KEY (store_id, operation_id, app_seq, item_seq, line_seq);

ALTER TABLE ONLY public.price_operations
    ADD CONSTRAINT price_operations_pkey PRIMARY KEY (store_id, operation_id);

ALTER TABLE ONLY public.price_operations
    ADD CONSTRAINT price_operations_store_id_intake_id_xact_id_key UNIQUE (store_id, intake_id, xact_id);

ALTER TABLE ONLY public.price_operations
    ADD CONSTRAINT price_operations_store_id_kind_operation_key_key UNIQUE (store_id, kind, operation_key);

ALTER TABLE ONLY public.laundry_method_price_events
    ADD CONSTRAINT laundry_method_price_events_pkey PRIMARY KEY (store_id, event_id);

ALTER TABLE ONLY public.price_option_mappings
    ADD CONSTRAINT price_option_mappings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.status_events
    ADD CONSTRAINT status_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.status_events
    ADD CONSTRAINT status_events_store_id_idempotency_key_key UNIQUE (store_id, idempotency_key);

ALTER TABLE ONLY public.storage_locations
    ADD CONSTRAINT storage_locations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.storage_locations
    ADD CONSTRAINT storage_locations_store_id_id_key UNIQUE (store_id, id);

ALTER TABLE ONLY public.stores
    ADD CONSTRAINT stores_code_key UNIQUE (code);

ALTER TABLE ONLY public.stores
    ADD CONSTRAINT stores_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.tag_assignments
    ADD CONSTRAINT tag_assignments_pkey PRIMARY KEY (id);

CREATE UNIQUE INDEX idx_catalog_categories_store_version_identity ON public.price_catalog_categories USING btree (store_id, catalog_version_id, id);

CREATE UNIQUE INDEX idx_catalog_items_process_identity ON public.price_catalog_items USING btree (store_id, catalog_version_id, id);

CREATE UNIQUE INDEX idx_catalog_versions_process_identity ON public.price_catalog_versions USING btree (store_id, id);

CREATE UNIQUE INDEX idx_customers_native_payment_identity ON public.customers USING btree (store_id, id);

CREATE UNIQUE INDEX idx_intakes_native_payment_identity ON public.laundry_intakes USING btree (store_id, customer_id, id);

CREATE UNIQUE INDEX idx_intakes_process_identity ON public.laundry_intakes USING btree (store_id, id);

CREATE UNIQUE INDEX idx_items_process_identity ON public.laundry_items USING btree (store_id, intake_id, id);

CREATE UNIQUE INDEX idx_laundry_items_store_identity ON public.laundry_items USING btree (store_id, id);

CREATE UNIQUE INDEX idx_methods_process_identity ON public.laundry_methods USING btree (store_id, id);

CREATE UNIQUE INDEX idx_native_payment_resolution_allocation_owner ON public.native_payment_allocations USING btree (store_id, customer_id, intake_id, payment_id, id);

CREATE UNIQUE INDEX idx_native_process_checklist_identity ON public.native_item_process_lines USING btree (store_id, intake_id, item_id, id);

CREATE UNIQUE INDEX idx_payment_reflection_hold_resolution_owner ON public.native_payment_reflection_holds USING btree (store_id, customer_id, intake_id, id);

CREATE UNIQUE INDEX idx_price_catalog_items_store_version_identity ON public.price_catalog_items USING btree (store_id, catalog_version_id, id);

CREATE UNIQUE INDEX idx_price_catalog_versions_store_identity ON public.price_catalog_versions USING btree (store_id, id);

CREATE UNIQUE INDEX idx_process_lines_correction_identity ON public.native_item_process_lines USING btree (store_id, intake_id, item_id, id);

CREATE UNIQUE INDEX idx_status_events_handoff_auto_complete_owner ON public.status_events USING btree (store_id, intake_id, laundry_item_id, id);

CREATE UNIQUE INDEX idx_tag_assignments_product_group_identity ON public.tag_assignments USING btree (store_id, laundry_item_id, id, tag_label);

ALTER TABLE ONLY public.api_idempotency_keys
    ADD CONSTRAINT api_idempotency_keys_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE ONLY public.item_handoff_events
    ADD CONSTRAINT item_handoff_auto_complete_owner_fk FOREIGN KEY (store_id, intake_id, laundry_item_id, completion_status_event_id) REFERENCES public.status_events(store_id, intake_id, laundry_item_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.item_handoff_events
    ADD CONSTRAINT item_handoff_events_intake_id_fkey FOREIGN KEY (intake_id) REFERENCES public.laundry_intakes(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.item_handoff_events
    ADD CONSTRAINT item_handoff_events_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.item_handoff_events
    ADD CONSTRAINT item_handoff_events_store_id_laundry_item_id_fkey FOREIGN KEY (store_id, laundry_item_id) REFERENCES public.laundry_items(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.item_handoff_events
    ADD CONSTRAINT item_handoff_events_store_id_storage_location_id_fkey FOREIGN KEY (store_id, storage_location_id) REFERENCES public.storage_locations(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.item_handoff_events
    ADD CONSTRAINT item_handoff_events_tag_assignment_id_fkey FOREIGN KEY (tag_assignment_id) REFERENCES public.tag_assignments(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.item_storage_events
    ADD CONSTRAINT item_storage_events_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.item_storage_events
    ADD CONSTRAINT item_storage_events_store_id_from_location_id_fkey FOREIGN KEY (store_id, from_location_id) REFERENCES public.storage_locations(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.item_storage_events
    ADD CONSTRAINT item_storage_events_store_id_laundry_item_id_fkey FOREIGN KEY (store_id, laundry_item_id) REFERENCES public.laundry_items(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.item_storage_events
    ADD CONSTRAINT item_storage_events_store_id_to_location_id_fkey FOREIGN KEY (store_id, to_location_id) REFERENCES public.storage_locations(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.laundry_intakes
    ADD CONSTRAINT laundry_intakes_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id);

ALTER TABLE ONLY public.laundry_intakes
    ADD CONSTRAINT laundry_intakes_price_catalog_version_id_fkey FOREIGN KEY (store_id, price_catalog_version_id) REFERENCES public.price_catalog_versions(store_id, id);

ALTER TABLE ONLY public.laundry_intakes
    ADD CONSTRAINT laundry_intakes_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE ONLY public.laundry_items
    ADD CONSTRAINT laundry_items_catalog_item_id_fkey FOREIGN KEY (store_id, catalog_item_id) REFERENCES public.price_catalog_items(store_id, id);

ALTER TABLE ONLY public.laundry_items
    ADD CONSTRAINT laundry_items_intake_id_fkey FOREIGN KEY (store_id, intake_id) REFERENCES public.laundry_intakes(store_id, id);

ALTER TABLE ONLY public.laundry_items
    ADD CONSTRAINT laundry_items_laundry_method_id_fkey FOREIGN KEY (store_id, laundry_method_id) REFERENCES public.laundry_methods(store_id, id);

ALTER TABLE ONLY public.laundry_items
    ADD CONSTRAINT laundry_items_storage_location_store_fkey FOREIGN KEY (store_id, storage_location_id) REFERENCES public.storage_locations(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.laundry_items
    ADD CONSTRAINT laundry_items_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE ONLY public.laundry_methods
    ADD CONSTRAINT laundry_methods_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE ONLY public.native_completion_corrections
    ADD CONSTRAINT native_completion_corrections_store_id_customer_id_intake__fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_completion_corrections
    ADD CONSTRAINT native_completion_corrections_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_cancellations
    ADD CONSTRAINT native_intake_cancellations_store_id_customer_id_intake_id_fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_cancellations
    ADD CONSTRAINT native_intake_cancellations_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_discount_facts
    ADD CONSTRAINT native_intake_discount_facts_store_id_intake_id_fkey FOREIGN KEY (store_id, intake_id) REFERENCES public.laundry_intakes(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_item_additions
    ADD CONSTRAINT native_intake_item_additions_added_catalog_version_id_fkey FOREIGN KEY (added_catalog_version_id) REFERENCES public.price_catalog_versions(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_item_additions
    ADD CONSTRAINT native_intake_item_additions_store_id_customer_id_intake_i_fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_item_additions
    ADD CONSTRAINT native_intake_item_additions_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_item_additions
    ADD CONSTRAINT native_intake_item_additions_store_id_intake_id_previous_a_fkey FOREIGN KEY (store_id, intake_id, previous_addition_id) REFERENCES public.native_intake_item_additions(store_id, intake_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_item_discount_facts
    ADD CONSTRAINT native_intake_item_discount_fac_store_id_intake_id_item_id_fkey FOREIGN KEY (store_id, intake_id, item_id) REFERENCES public.laundry_items(store_id, intake_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_item_discount_facts
    ADD CONSTRAINT native_intake_item_discount_facts_store_id_intake_id_fkey FOREIGN KEY (store_id, intake_id) REFERENCES public.native_intake_discount_facts(store_id, intake_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_process_additions
    ADD CONSTRAINT native_intake_process_additio_store_id_customer_id_intake__fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_process_additions
    ADD CONSTRAINT native_intake_process_additions_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_process_additions
    ADD CONSTRAINT native_intake_process_additions_store_id_intake_id_item_id_fkey FOREIGN KEY (store_id, intake_id, item_id) REFERENCES public.laundry_items(store_id, intake_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_process_price_corrections
    ADD CONSTRAINT native_intake_process_price_c_store_id_customer_id_intake__fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_process_price_corrections
    ADD CONSTRAINT native_intake_process_price_cor_store_id_intake_id_item_id_fkey FOREIGN KEY (store_id, intake_id, item_id) REFERENCES public.laundry_items(store_id, intake_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_process_price_corrections
    ADD CONSTRAINT native_intake_process_price_corrections_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_components
    ADD CONSTRAINT native_intake_product_group__store_id_intake_id_group_id__fkey1 FOREIGN KEY (store_id, intake_id, group_id, template_id, template_revision) REFERENCES public.native_intake_product_groups(store_id, intake_id, id, template_id, template_revision) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_components
    ADD CONSTRAINT native_intake_product_group__store_id_intake_id_group_id__fkey2 FOREIGN KEY (store_id, intake_id, group_id, group_charge_key) REFERENCES public.native_intake_product_group_charges(store_id, intake_id, group_id, charge_key) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.native_intake_product_group_components
    ADD CONSTRAINT native_intake_product_group__store_id_template_id_templat_fkey1 FOREIGN KEY (store_id, template_id, template_revision, component_key, component_revision) REFERENCES public.native_product_template_components(store_id, template_id, template_revision, component_key, component_revision) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_base_snapshots
    ADD CONSTRAINT native_intake_product_group_b_store_id_intake_id_group_id__fkey FOREIGN KEY (store_id, intake_id, group_id, component_key) REFERENCES public.native_intake_product_group_components(store_id, intake_id, group_id, component_key) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_base_snapshots
    ADD CONSTRAINT native_intake_product_group_b_store_id_intake_id_item_id_b_fkey FOREIGN KEY (store_id, intake_id, item_id, base_process_line_id) REFERENCES public.native_item_process_lines(store_id, intake_id, item_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_charges
    ADD CONSTRAINT native_intake_product_group_c_store_id_intake_id_group_id__fkey FOREIGN KEY (store_id, intake_id, group_id, template_id, template_revision) REFERENCES public.native_intake_product_groups(store_id, intake_id, id, template_id, template_revision) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_components
    ADD CONSTRAINT native_intake_product_group_c_store_id_item_id_initial_tag_fkey FOREIGN KEY (store_id, item_id, initial_tag_assignment_id, initial_tag_label) REFERENCES public.tag_assignments(store_id, laundry_item_id, id, tag_label) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_charges
    ADD CONSTRAINT native_intake_product_group_c_store_id_template_id_templat_fkey FOREIGN KEY (store_id, template_id, template_revision, charge_key) REFERENCES public.native_product_template_group_charges(store_id, template_id, template_revision, charge_key) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_components
    ADD CONSTRAINT native_intake_product_group_com_store_id_intake_id_item_id_fkey FOREIGN KEY (store_id, intake_id, item_id) REFERENCES public.laundry_items(store_id, intake_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_price_corrections
    ADD CONSTRAINT native_intake_product_group_p_store_id_customer_id_intake__fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_price_overrides
    ADD CONSTRAINT native_intake_product_group_p_store_id_intake_id_group_id__fkey FOREIGN KEY (store_id, intake_id, group_id, correction_id) REFERENCES public.native_intake_product_group_price_corrections(store_id, intake_id, group_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_price_overrides
    ADD CONSTRAINT native_intake_product_group_price_overrides_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_price_corrections
    ADD CONSTRAINT native_intake_product_group_pr_store_id_intake_id_group_id_fkey FOREIGN KEY (store_id, intake_id, group_id) REFERENCES public.native_intake_product_groups(store_id, intake_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_groups
    ADD CONSTRAINT native_intake_product_groups_store_id_customer_id_intake_i_fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_groups
    ADD CONSTRAINT native_intake_product_groups_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_groups
    ADD CONSTRAINT native_intake_product_groups_store_id_template_id_template_fkey FOREIGN KEY (store_id, template_id, template_revision, catalog_version_id) REFERENCES public.native_product_template_revisions(store_id, template_id, revision, catalog_version_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_attribute_events
    ADD CONSTRAINT native_item_attribute_events_intake_id_fkey FOREIGN KEY (intake_id) REFERENCES public.laundry_intakes(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_attribute_events
    ADD CONSTRAINT native_item_attribute_events_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_attribute_events
    ADD CONSTRAINT native_item_attribute_events_store_id_item_id_fkey FOREIGN KEY (store_id, item_id) REFERENCES public.laundry_items(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_options
    ADD CONSTRAINT native_item_options_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_process_lines
    ADD CONSTRAINT native_item_process_lines_store_id_catalog_version_id_cata_fkey FOREIGN KEY (store_id, catalog_version_id, catalog_item_id) REFERENCES public.price_catalog_items(store_id, catalog_version_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_process_lines
    ADD CONSTRAINT native_item_process_lines_store_id_catalog_version_id_fkey FOREIGN KEY (store_id, catalog_version_id) REFERENCES public.price_catalog_versions(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_process_lines
    ADD CONSTRAINT native_item_process_lines_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_process_lines
    ADD CONSTRAINT native_item_process_lines_store_id_intake_id_fkey FOREIGN KEY (store_id, intake_id) REFERENCES public.laundry_intakes(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_process_lines
    ADD CONSTRAINT native_item_process_lines_store_id_intake_id_item_id_fkey FOREIGN KEY (store_id, intake_id, item_id) REFERENCES public.laundry_items(store_id, intake_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_process_lines
    ADD CONSTRAINT native_item_process_lines_store_id_laundry_method_id_fkey FOREIGN KEY (store_id, laundry_method_id) REFERENCES public.laundry_methods(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_process_price_overrides
    ADD CONSTRAINT native_item_process_price_ov_store_id_intake_id_item_id_p_fkey1 FOREIGN KEY (store_id, intake_id, item_id, process_line_id, previous_override_id) REFERENCES public.native_item_process_price_overrides(store_id, intake_id, item_id, process_line_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_process_price_overrides
    ADD CONSTRAINT native_item_process_price_ove_store_id_intake_id_item_id_c_fkey FOREIGN KEY (store_id, intake_id, item_id, correction_id) REFERENCES public.native_intake_process_price_corrections(store_id, intake_id, item_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_process_price_overrides
    ADD CONSTRAINT native_item_process_price_ove_store_id_intake_id_item_id_p_fkey FOREIGN KEY (store_id, intake_id, item_id, process_line_id) REFERENCES public.native_item_process_lines(store_id, intake_id, item_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_process_price_overrides
    ADD CONSTRAINT native_item_process_price_overrides_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_work_checklist_event_lines
    ADD CONSTRAINT native_item_work_checklist_ev_store_id_intake_id_item_id_e_fkey FOREIGN KEY (store_id, intake_id, item_id, event_id, checklist_revision) REFERENCES public.native_item_work_checklist_events(store_id, intake_id, item_id, id, checklist_revision) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_work_checklist_event_lines
    ADD CONSTRAINT native_item_work_checklist_ev_store_id_intake_id_item_id_p_fkey FOREIGN KEY (store_id, intake_id, item_id, process_id) REFERENCES public.native_item_process_lines(store_id, intake_id, item_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_work_checklist_events
    ADD CONSTRAINT native_item_work_checklist_even_store_id_intake_id_item_id_fkey FOREIGN KEY (store_id, intake_id, item_id) REFERENCES public.laundry_items(store_id, intake_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_work_checklist_events
    ADD CONSTRAINT native_item_work_checklist_events_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_legacy_item_price_corrections
    ADD CONSTRAINT native_legacy_item_price_corr_store_id_customer_id_intake__fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_legacy_item_price_corrections
    ADD CONSTRAINT native_legacy_item_price_corr_store_id_intake_id_item_id_p_fkey FOREIGN KEY (store_id, intake_id, item_id, previous_correction_id) REFERENCES public.native_legacy_item_price_corrections(store_id, intake_id, item_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_legacy_item_price_corrections
    ADD CONSTRAINT native_legacy_item_price_correc_store_id_intake_id_item_id_fkey FOREIGN KEY (store_id, intake_id, item_id) REFERENCES public.laundry_items(store_id, intake_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_legacy_item_price_corrections
    ADD CONSTRAINT native_legacy_item_price_corrections_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_no_charge_confirmations
    ADD CONSTRAINT native_no_charge_confirmation_store_id_customer_id_intake__fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_no_charge_confirmations
    ADD CONSTRAINT native_no_charge_confirmations_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_no_charge_invalidations
    ADD CONSTRAINT native_no_charge_invalidations_store_id_id_fkey FOREIGN KEY (store_id, id) REFERENCES public.native_no_charge_confirmations(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_allocations
    ADD CONSTRAINT native_payment_allocations_store_id_customer_id_intake_id_fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_allocations
    ADD CONSTRAINT native_payment_allocations_store_id_customer_id_payment_id_fkey FOREIGN KEY (store_id, customer_id, payment_id) REFERENCES public.native_payment_headers(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_allocations
    ADD CONSTRAINT native_payment_allocations_store_id_original_allocation_id_fkey FOREIGN KEY (store_id, original_allocation_id) REFERENCES public.native_payment_allocations(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_headers
    ADD CONSTRAINT native_payment_headers_store_id_customer_id_fkey FOREIGN KEY (store_id, customer_id) REFERENCES public.customers(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_headers
    ADD CONSTRAINT native_payment_headers_store_id_customer_id_original_payme_fkey FOREIGN KEY (store_id, customer_id, original_payment_id) REFERENCES public.native_payment_headers(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_headers
    ADD CONSTRAINT native_payment_headers_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_ho_store_id_customer_id_intake__fkey1 FOREIGN KEY (store_id, customer_id, intake_id, hold_id) REFERENCES public.native_payment_reflection_holds(store_id, customer_id, intake_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_ho_store_id_customer_id_intake__fkey2 FOREIGN KEY (store_id, customer_id, intake_id, payment_id, payment_allocation_id) REFERENCES public.native_payment_allocations(store_id, customer_id, intake_id, payment_id, id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.native_payment_reflection_holds
    ADD CONSTRAINT native_payment_reflection_hol_store_id_customer_id_intake__fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_hol_store_id_customer_id_payment_fkey FOREIGN KEY (store_id, customer_id, payment_id) REFERENCES public.native_payment_headers(store_id, customer_id, id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_hold_resolutions_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_reflection_hold_tenders
    ADD CONSTRAINT native_payment_reflection_hold_tenders_store_id_hold_id_fkey FOREIGN KEY (store_id, hold_id) REFERENCES public.native_payment_reflection_holds(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_reflection_holds
    ADD CONSTRAINT native_payment_reflection_holds_store_id_customer_id_fkey FOREIGN KEY (store_id, customer_id) REFERENCES public.customers(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_reflection_holds
    ADD CONSTRAINT native_payment_reflection_holds_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_headers
    ADD CONSTRAINT native_payment_resolution_source_owner FOREIGN KEY (store_id, source_reflection_hold_id) REFERENCES public.native_payment_reflection_holds(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_tenders
    ADD CONSTRAINT native_payment_tenders_store_id_original_tender_id_fkey FOREIGN KEY (store_id, original_tender_id) REFERENCES public.native_payment_tenders(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_tenders
    ADD CONSTRAINT native_payment_tenders_store_id_payment_id_fkey FOREIGN KEY (store_id, payment_id) REFERENCES public.native_payment_headers(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_payment_write_guards
    ADD CONSTRAINT native_payment_write_guards_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_item_process_lines
    ADD CONSTRAINT native_process_addition_owner FOREIGN KEY (store_id, intake_id, item_id, addition_id) REFERENCES public.native_intake_process_additions(store_id, intake_id, item_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_product_template_components
    ADD CONSTRAINT native_product_template_comp_store_id_template_id_templat_fkey1 FOREIGN KEY (store_id, template_id, template_revision, catalog_version_id) REFERENCES public.native_product_template_revisions(store_id, template_id, revision, catalog_version_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_product_template_components
    ADD CONSTRAINT native_product_template_comp_store_id_template_id_templat_fkey2 FOREIGN KEY (store_id, template_id, template_revision, group_charge_key) REFERENCES public.native_product_template_group_charges(store_id, template_id, template_revision, charge_key) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.native_product_template_components
    ADD CONSTRAINT native_product_template_compo_store_id_catalog_version_id__fkey FOREIGN KEY (store_id, catalog_version_id, catalog_item_id) REFERENCES public.price_catalog_items(store_id, catalog_version_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_product_template_components
    ADD CONSTRAINT native_product_template_compo_store_id_default_laundry_met_fkey FOREIGN KEY (store_id, default_laundry_method_id) REFERENCES public.laundry_methods(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_product_template_components
    ADD CONSTRAINT native_product_template_compo_store_id_template_id_templat_fkey FOREIGN KEY (store_id, template_id, template_revision) REFERENCES public.native_product_template_revisions(store_id, template_id, revision) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_product_template_group_charges
    ADD CONSTRAINT native_product_template_group_store_id_template_id_templat_fkey FOREIGN KEY (store_id, template_id, template_revision) REFERENCES public.native_product_template_revisions(store_id, template_id, revision) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_product_template_revisions
    ADD CONSTRAINT native_product_template_revisi_store_id_catalog_version_id_fkey FOREIGN KEY (store_id, catalog_version_id) REFERENCES public.price_catalog_versions(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_product_template_revisions
    ADD CONSTRAINT native_product_template_revisions_store_id_template_id_fkey FOREIGN KEY (store_id, template_id) REFERENCES public.native_product_templates(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_product_templates
    ADD CONSTRAINT native_product_templates_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.physical_tag_records
    ADD CONSTRAINT physical_tag_records_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.physical_tag_records
    ADD CONSTRAINT physical_tag_records_store_id_intake_id_laundry_item_id_fkey FOREIGN KEY (store_id, intake_id, laundry_item_id) REFERENCES public.laundry_items(store_id, intake_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.physical_tag_records
    ADD CONSTRAINT physical_tag_records_store_id_laundry_item_id_slot_superse_fkey FOREIGN KEY (store_id, laundry_item_id, slot, supersedes_record_id) REFERENCES public.physical_tag_records(store_id, laundry_item_id, slot, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.price_adjustment_rules
    ADD CONSTRAINT price_adjustment_rules_catalog_version_id_fkey FOREIGN KEY (catalog_version_id) REFERENCES public.price_catalog_versions(id);

ALTER TABLE ONLY public.price_adjustment_rules
    ADD CONSTRAINT price_adjustment_rules_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE ONLY public.price_catalog_categories
    ADD CONSTRAINT price_catalog_categories_catalog_version_id_fkey FOREIGN KEY (catalog_version_id) REFERENCES public.price_catalog_versions(id);

ALTER TABLE ONLY public.price_catalog_categories
    ADD CONSTRAINT price_catalog_categories_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE ONLY public.price_catalog_items
    ADD CONSTRAINT price_catalog_items_catalog_version_id_fkey FOREIGN KEY (store_id, catalog_version_id) REFERENCES public.price_catalog_versions(store_id, id);

ALTER TABLE ONLY public.price_catalog_items
    ADD CONSTRAINT price_catalog_items_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE ONLY public.price_catalog_versions
    ADD CONSTRAINT price_catalog_versions_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE ONLY public.native_intake_cancellations
    ADD CONSTRAINT native_intake_cancellations_price_operation_fkey FOREIGN KEY (store_id, id) REFERENCES public.price_operations(store_id, operation_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_item_additions
    ADD CONSTRAINT native_intake_item_additions_price_operation_fkey FOREIGN KEY (store_id, id) REFERENCES public.price_operations(store_id, operation_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_process_additions
    ADD CONSTRAINT native_intake_process_additions_price_operation_fkey FOREIGN KEY (store_id, id) REFERENCES public.price_operations(store_id, operation_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_process_price_corrections
    ADD CONSTRAINT native_intake_process_price_corrections_price_operation_fkey FOREIGN KEY (store_id, id) REFERENCES public.price_operations(store_id, operation_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_legacy_item_price_corrections
    ADD CONSTRAINT native_legacy_item_price_corrections_price_operation_fkey FOREIGN KEY (store_id, id) REFERENCES public.price_operations(store_id, operation_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.native_intake_product_group_price_corrections
    ADD CONSTRAINT native_intake_product_group_price_correc_price_operation_fkey FOREIGN KEY (store_id, id) REFERENCES public.price_operations(store_id, operation_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.discount_rule_revisions
    ADD CONSTRAINT discount_rule_revisions_store_id_rule_id_fkey FOREIGN KEY (store_id, rule_id) REFERENCES public.discount_rules(store_id, rule_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.discount_rules
    ADD CONSTRAINT discount_rules_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.price_operation_discount_applications
    ADD CONSTRAINT price_operation_discount_applications_operation_fkey FOREIGN KEY (store_id, operation_id) REFERENCES public.price_operations(store_id, operation_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.price_operation_discount_applications
    ADD CONSTRAINT price_operation_discount_applications_revision_fkey FOREIGN KEY (store_id, rule_id, rule_revision) REFERENCES public.discount_rule_revisions(store_id, rule_id, revision) ON DELETE RESTRICT;

ALTER TABLE ONLY public.price_operation_discount_lines
    ADD CONSTRAINT price_operation_discount_lines_operation_fkey FOREIGN KEY (store_id, operation_id) REFERENCES public.price_operations(store_id, operation_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.price_operation_discount_shares
    ADD CONSTRAINT price_operation_discount_shares_application_fkey FOREIGN KEY (store_id, operation_id, app_seq) REFERENCES public.price_operation_discount_applications(store_id, operation_id, app_seq) ON DELETE RESTRICT;

ALTER TABLE ONLY public.price_operation_discount_shares
    ADD CONSTRAINT price_operation_discount_shares_line_fkey FOREIGN KEY (store_id, operation_id, item_seq, line_seq) REFERENCES public.price_operation_discount_lines(store_id, operation_id, item_seq, line_seq) ON DELETE RESTRICT;

ALTER TABLE ONLY public.price_operations
    ADD CONSTRAINT price_operations_store_id_customer_id_intake_id_fkey FOREIGN KEY (store_id, customer_id, intake_id) REFERENCES public.laundry_intakes(store_id, customer_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.price_operations
    ADD CONSTRAINT price_operations_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.laundry_method_price_events
    ADD CONSTRAINT laundry_method_price_events_method_fkey FOREIGN KEY (store_id, laundry_method_id) REFERENCES public.laundry_methods(store_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.laundry_method_price_events
    ADD CONSTRAINT laundry_method_price_events_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.price_option_mappings
    ADD CONSTRAINT price_option_mappings_catalog_item_id_fkey FOREIGN KEY (catalog_item_id) REFERENCES public.price_catalog_items(id);

ALTER TABLE ONLY public.price_option_mappings
    ADD CONSTRAINT price_option_mappings_catalog_version_id_fkey FOREIGN KEY (catalog_version_id) REFERENCES public.price_catalog_versions(id);

ALTER TABLE ONLY public.price_option_mappings
    ADD CONSTRAINT price_option_mappings_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE ONLY public.status_events
    ADD CONSTRAINT status_events_intake_id_fkey FOREIGN KEY (intake_id) REFERENCES public.laundry_intakes(id);

ALTER TABLE ONLY public.status_events
    ADD CONSTRAINT status_events_laundry_item_id_fkey FOREIGN KEY (laundry_item_id) REFERENCES public.laundry_items(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.status_events
    ADD CONSTRAINT status_events_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE ONLY public.storage_locations
    ADD CONSTRAINT storage_locations_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.tag_assignments
    ADD CONSTRAINT tag_assignments_laundry_item_id_fkey FOREIGN KEY (laundry_item_id) REFERENCES public.laundry_items(id);

ALTER TABLE ONLY public.tag_assignments
    ADD CONSTRAINT tag_assignments_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.stores(id);

ALTER TABLE public.laundry_intakes
    ADD CONSTRAINT laundry_intakes_delivery_plan_check CHECK ((public.valid_counter_intake_delivery_plan(delivery_plan_snapshot, expected_delivery_date) IS TRUE));

ALTER TABLE public.native_intake_product_group_base_snapshots
    ADD CONSTRAINT native_group_standalone_decision_valid CHECK ((public.native_group_price_decision(decision_kind, amount_won, zero_reason, starting_reference_amount_won, starting_reference_label, price_revision, price_fingerprint) IS NOT NULL));

ALTER TABLE public.native_payment_reflection_hold_resolutions
    ADD CONSTRAINT native_payment_reflection_hold_resolutions_check2 CHECK ((public.native_payment_reflection_blocked_reasons_valid(blocked_reasons, history_coverage_confirmed) AND (jsonb_array_length(blocked_reasons) = 0)));

ALTER TABLE public.native_payment_reflection_holds
    ADD CONSTRAINT native_payment_reflection_holds_check2 CHECK (public.native_payment_reflection_blocked_reasons_valid(blocked_reasons, history_coverage_confirmed));

ALTER TABLE public.physical_tag_records
    ADD CONSTRAINT physical_tag_records_check CHECK (public.physical_tag_source_ref_valid(source, source_ref));

CREATE TRIGGER trg_00_native_payment_resolution_authorize BEFORE INSERT ON public.native_payment_headers FOR EACH ROW EXECUTE FUNCTION public.authorize_native_payment_reflection_resolution();

CREATE TRIGGER trg_price_operation_prepare BEFORE INSERT ON public.price_operations FOR EACH ROW EXECUTE FUNCTION public.prepare_price_operation();

CREATE TRIGGER trg_price_operation_immutable BEFORE DELETE OR UPDATE ON public.price_operations FOR EACH ROW EXECUTE FUNCTION public.reject_price_operation_mutation();

CREATE TRIGGER trg_price_operation_no_truncate BEFORE TRUNCATE ON public.price_operations FOR EACH STATEMENT EXECUTE FUNCTION public.reject_price_operation_mutation();

CREATE CONSTRAINT TRIGGER trg_price_operation_commit AFTER INSERT ON public.price_operations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_price_operation_commit();

CREATE TRIGGER trg_00_price_operation_child BEFORE INSERT ON public.native_intake_cancellations FOR EACH ROW EXECUTE FUNCTION public.bind_price_operation_child('CANCELLATION');

CREATE TRIGGER trg_00_price_operation_child BEFORE INSERT ON public.native_intake_item_additions FOR EACH ROW EXECUTE FUNCTION public.bind_price_operation_child('ITEM_ADDITION');

CREATE TRIGGER trg_00_price_operation_child BEFORE INSERT ON public.native_intake_process_additions FOR EACH ROW EXECUTE FUNCTION public.bind_price_operation_child('PROCESS_ADDITION');

CREATE TRIGGER trg_00_price_operation_child BEFORE INSERT ON public.native_intake_process_price_corrections FOR EACH ROW EXECUTE FUNCTION public.bind_price_operation_child('PROCESS_PRICE_CORRECTION');

CREATE TRIGGER trg_00_price_operation_child BEFORE INSERT ON public.native_legacy_item_price_corrections FOR EACH ROW EXECUTE FUNCTION public.bind_price_operation_child('LEGACY_PRICE_CORRECTION');

CREATE TRIGGER trg_00_price_operation_child BEFORE INSERT ON public.native_intake_product_group_price_corrections FOR EACH ROW EXECUTE FUNCTION public.bind_price_operation_child('GROUP_PRICE_CORRECTION');

CREATE TRIGGER trg_discount_rule_revision_prepare BEFORE INSERT ON public.discount_rule_revisions FOR EACH ROW EXECUTE FUNCTION public.prepare_discount_rule_revision();

CREATE TRIGGER trg_discount_rules_immutable BEFORE DELETE OR UPDATE ON public.discount_rules FOR EACH ROW EXECUTE FUNCTION public.reject_discount_history_mutation();

CREATE TRIGGER trg_discount_rules_no_truncate BEFORE TRUNCATE ON public.discount_rules FOR EACH STATEMENT EXECUTE FUNCTION public.reject_discount_history_mutation();

CREATE TRIGGER trg_discount_rule_revisions_immutable BEFORE DELETE OR UPDATE ON public.discount_rule_revisions FOR EACH ROW EXECUTE FUNCTION public.reject_discount_history_mutation();

CREATE TRIGGER trg_discount_rule_revisions_no_truncate BEFORE TRUNCATE ON public.discount_rule_revisions FOR EACH STATEMENT EXECUTE FUNCTION public.reject_discount_history_mutation();

CREATE TRIGGER trg_price_operation_discount_applications_immutable BEFORE DELETE OR UPDATE ON public.price_operation_discount_applications FOR EACH ROW EXECUTE FUNCTION public.reject_discount_history_mutation();

CREATE TRIGGER trg_price_operation_discount_applications_no_truncate BEFORE TRUNCATE ON public.price_operation_discount_applications FOR EACH STATEMENT EXECUTE FUNCTION public.reject_discount_history_mutation();

CREATE TRIGGER trg_price_operation_discount_lines_immutable BEFORE DELETE OR UPDATE ON public.price_operation_discount_lines FOR EACH ROW EXECUTE FUNCTION public.reject_discount_history_mutation();

CREATE TRIGGER trg_price_operation_discount_lines_no_truncate BEFORE TRUNCATE ON public.price_operation_discount_lines FOR EACH STATEMENT EXECUTE FUNCTION public.reject_discount_history_mutation();

CREATE TRIGGER trg_price_operation_discount_shares_immutable BEFORE DELETE OR UPDATE ON public.price_operation_discount_shares FOR EACH ROW EXECUTE FUNCTION public.reject_discount_history_mutation();

CREATE TRIGGER trg_price_operation_discount_shares_no_truncate BEFORE TRUNCATE ON public.price_operation_discount_shares FOR EACH STATEMENT EXECUTE FUNCTION public.reject_discount_history_mutation();

CREATE TRIGGER trg_laundry_method_price_event AFTER UPDATE OF default_price_won ON public.laundry_methods FOR EACH ROW WHEN ((old.default_price_won IS DISTINCT FROM new.default_price_won)) EXECUTE FUNCTION public.record_laundry_method_price_event();

CREATE TRIGGER trg_laundry_method_price_events_immutable BEFORE DELETE OR UPDATE ON public.laundry_method_price_events FOR EACH ROW EXECUTE FUNCTION public.reject_laundry_method_price_event_rewrite();

CREATE TRIGGER trg_laundry_method_price_events_no_truncate BEFORE TRUNCATE ON public.laundry_method_price_events FOR EACH STATEMENT EXECUTE FUNCTION public.reject_laundry_method_price_event_rewrite();

CREATE TRIGGER trg_00_price_operation_discount_applications_bind BEFORE INSERT ON public.price_operation_discount_applications FOR EACH ROW EXECUTE FUNCTION public.bind_price_operation_discount_row();

CREATE CONSTRAINT TRIGGER trg_price_operation_discount_applications_commit AFTER INSERT ON public.price_operation_discount_applications DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_price_operation_discounts();

CREATE TRIGGER trg_00_price_operation_discount_lines_bind BEFORE INSERT ON public.price_operation_discount_lines FOR EACH ROW EXECUTE FUNCTION public.bind_price_operation_discount_row();

CREATE CONSTRAINT TRIGGER trg_price_operation_discount_lines_commit AFTER INSERT ON public.price_operation_discount_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_price_operation_discounts();

CREATE TRIGGER trg_00_price_operation_discount_shares_bind BEFORE INSERT ON public.price_operation_discount_shares FOR EACH ROW EXECUTE FUNCTION public.bind_price_operation_discount_row();

CREATE CONSTRAINT TRIGGER trg_price_operation_discount_shares_commit AFTER INSERT ON public.price_operation_discount_shares DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_price_operation_discounts();

CREATE TRIGGER trg_completion_correction_source_history BEFORE DELETE OR UPDATE ON public.status_events FOR EACH ROW EXECUTE FUNCTION public.guard_completion_correction_source_history();

CREATE TRIGGER trg_completion_correction_source_no_truncate BEFORE TRUNCATE ON public.status_events FOR EACH STATEMENT EXECUTE FUNCTION public.guard_completion_correction_source_history();

CREATE TRIGGER trg_customer_master_revision BEFORE UPDATE ON public.customers FOR EACH ROW EXECUTE FUNCTION public.advance_customer_master_revision();

CREATE TRIGGER trg_intake_created_note AFTER INSERT ON public.laundry_intakes FOR EACH ROW EXECUTE FUNCTION public.note_intake_created();

CREATE TRIGGER trg_item_handoff_events_append_only BEFORE DELETE OR UPDATE ON public.item_handoff_events FOR EACH ROW EXECUTE FUNCTION public.reject_item_handoff_event_mutation();

CREATE TRIGGER trg_item_storage_events_append_only BEFORE DELETE OR UPDATE ON public.item_storage_events FOR EACH ROW EXECUTE FUNCTION public.reject_item_storage_event_mutation();

CREATE CONSTRAINT TRIGGER trg_native_checklist_complete AFTER INSERT ON public.native_item_work_checklist_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_item_work_checklist_event();

CREATE TRIGGER trg_native_checklist_completion_guard BEFORE UPDATE OF work_state ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.guard_native_item_work_checklist_completion();

CREATE TRIGGER trg_native_checklist_immutable BEFORE DELETE OR UPDATE ON public.native_item_work_checklist_events FOR EACH ROW EXECUTE FUNCTION public.native_item_work_checklist_immutable();

CREATE TRIGGER trg_native_checklist_line_immutable BEFORE DELETE OR UPDATE ON public.native_item_work_checklist_event_lines FOR EACH ROW EXECUTE FUNCTION public.native_item_work_checklist_immutable();

CREATE TRIGGER trg_native_checklist_line_no_truncate BEFORE TRUNCATE ON public.native_item_work_checklist_event_lines FOR EACH STATEMENT EXECUTE FUNCTION public.native_item_work_checklist_immutable();

CREATE TRIGGER trg_native_checklist_line_prepare BEFORE INSERT ON public.native_item_work_checklist_event_lines FOR EACH ROW EXECUTE FUNCTION public.prepare_native_item_work_checklist_line();

CREATE TRIGGER trg_native_checklist_no_truncate BEFORE TRUNCATE ON public.native_item_work_checklist_events FOR EACH STATEMENT EXECUTE FUNCTION public.native_item_work_checklist_immutable();

CREATE TRIGGER trg_native_checklist_prepare BEFORE INSERT ON public.native_item_work_checklist_events FOR EACH ROW EXECUTE FUNCTION public.prepare_native_item_work_checklist_event();

CREATE TRIGGER trg_native_completion_correction_immutable BEFORE DELETE OR UPDATE ON public.native_completion_corrections FOR EACH ROW EXECUTE FUNCTION public.reject_native_process_price_history_mutation();

CREATE TRIGGER trg_native_completion_correction_no_truncate BEFORE TRUNCATE ON public.native_completion_corrections FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_process_price_history_mutation();

CREATE TRIGGER trg_native_completion_regression BEFORE UPDATE ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.guard_native_completion_regression();

CREATE TRIGGER trg_native_group_base_snapshot_prepare BEFORE INSERT ON public.native_intake_product_group_base_snapshots FOR EACH ROW EXECUTE FUNCTION public.native_group_base_snapshot_prepare();

CREATE CONSTRAINT TRIGGER trg_native_group_price_correction_commit AFTER INSERT ON public.native_intake_product_group_price_corrections DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_group_price_correction();

CREATE TRIGGER trg_native_group_price_correction_prepare BEFORE INSERT ON public.native_intake_product_group_price_corrections FOR EACH ROW EXECUTE FUNCTION public.prepare_native_group_price_correction();

CREATE TRIGGER trg_native_group_price_override_prepare BEFORE INSERT ON public.native_intake_product_group_price_overrides FOR EACH ROW EXECUTE FUNCTION public.prepare_native_group_price_override();

CREATE CONSTRAINT TRIGGER trg_native_handoff_auto_complete_commit AFTER INSERT ON public.item_handoff_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_handoff_auto_completion();

CREATE TRIGGER trg_native_handoff_auto_complete_no_truncate BEFORE TRUNCATE ON public.item_handoff_events FOR EACH STATEMENT EXECUTE FUNCTION public.guard_native_handoff_auto_completion_history();

CREATE TRIGGER trg_native_handoff_auto_complete_prepare BEFORE INSERT ON public.item_handoff_events FOR EACH ROW EXECUTE FUNCTION public.prepare_native_handoff_auto_completion();

CREATE TRIGGER trg_native_handoff_auto_complete_projection BEFORE UPDATE ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.guard_native_handoff_auto_complete_projection();

CREATE TRIGGER trg_native_handoff_auto_complete_source_history BEFORE DELETE OR UPDATE ON public.status_events FOR EACH ROW EXECUTE FUNCTION public.guard_native_handoff_auto_completion_history();

CREATE TRIGGER trg_native_handoff_auto_complete_source_no_truncate BEFORE TRUNCATE ON public.status_events FOR EACH STATEMENT EXECUTE FUNCTION public.guard_native_handoff_auto_completion_history();

CREATE CONSTRAINT TRIGGER trg_native_intake_addition_commit AFTER INSERT ON public.native_intake_item_additions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_intake_item_addition();

CREATE TRIGGER trg_native_intake_addition_immutable BEFORE DELETE OR UPDATE ON public.native_intake_item_additions FOR EACH ROW EXECUTE FUNCTION public.native_intake_addition_append_only();

CREATE TRIGGER trg_native_intake_addition_no_truncate BEFORE TRUNCATE ON public.native_intake_item_additions FOR EACH STATEMENT EXECUTE FUNCTION public.native_intake_addition_append_only();

CREATE TRIGGER trg_native_intake_addition_prepare BEFORE INSERT ON public.native_intake_item_additions FOR EACH ROW EXECUTE FUNCTION public.prepare_native_intake_item_addition();

CREATE CONSTRAINT TRIGGER trg_native_intake_cancellation_commit AFTER INSERT ON public.native_intake_cancellations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_intake_cancellation();

CREATE TRIGGER trg_native_intake_cancellation_immutable BEFORE DELETE OR UPDATE ON public.native_intake_cancellations FOR EACH ROW EXECUTE FUNCTION public.reject_native_process_price_history_mutation();

CREATE TRIGGER trg_native_intake_cancellation_no_truncate BEFORE TRUNCATE ON public.native_intake_cancellations FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_process_price_history_mutation();

CREATE TRIGGER trg_native_intake_cancellation_prepare BEFORE INSERT ON public.native_intake_cancellations FOR EACH ROW EXECUTE FUNCTION public.prepare_native_intake_cancellation();

CREATE TRIGGER trg_native_intake_discount_fact_guard BEFORE INSERT ON public.native_intake_discount_facts FOR EACH ROW EXECUTE FUNCTION public.guard_native_intake_discount_fact();

CREATE TRIGGER trg_native_intake_discount_facts_immutable BEFORE DELETE OR UPDATE ON public.native_intake_discount_facts FOR EACH ROW EXECUTE FUNCTION public.native_intake_discount_fact_immutable();

CREATE TRIGGER trg_native_intake_discount_facts_no_truncate BEFORE TRUNCATE ON public.native_intake_discount_facts FOR EACH STATEMENT EXECUTE FUNCTION public.native_intake_discount_fact_immutable();

CREATE TRIGGER trg_native_intake_item_discount_fact_guard BEFORE INSERT ON public.native_intake_item_discount_facts FOR EACH ROW EXECUTE FUNCTION public.guard_native_intake_item_discount_fact();

CREATE TRIGGER trg_native_intake_item_discount_facts_immutable BEFORE DELETE OR UPDATE ON public.native_intake_item_discount_facts FOR EACH ROW EXECUTE FUNCTION public.native_intake_discount_fact_immutable();

CREATE TRIGGER trg_native_intake_item_discount_facts_no_truncate BEFORE TRUNCATE ON public.native_intake_item_discount_facts FOR EACH STATEMENT EXECUTE FUNCTION public.native_intake_discount_fact_immutable();

CREATE CONSTRAINT TRIGGER trg_native_intake_product_group_base_snapshots_complete AFTER INSERT ON public.native_intake_product_group_base_snapshots DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.native_intake_product_group_complete();

CREATE TRIGGER trg_native_intake_product_group_base_snapshots_immutable BEFORE DELETE OR UPDATE ON public.native_intake_product_group_base_snapshots FOR EACH ROW EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_intake_product_group_base_snapshots_no_truncate BEFORE TRUNCATE ON public.native_intake_product_group_base_snapshots FOR EACH STATEMENT EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE CONSTRAINT TRIGGER trg_native_intake_product_group_charges_complete AFTER INSERT ON public.native_intake_product_group_charges DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.native_intake_product_group_complete();

CREATE TRIGGER trg_native_intake_product_group_charges_immutable BEFORE DELETE OR UPDATE ON public.native_intake_product_group_charges FOR EACH ROW EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_intake_product_group_charges_no_truncate BEFORE TRUNCATE ON public.native_intake_product_group_charges FOR EACH STATEMENT EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE CONSTRAINT TRIGGER trg_native_intake_product_group_components_complete AFTER INSERT ON public.native_intake_product_group_components DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.native_intake_product_group_complete();

CREATE TRIGGER trg_native_intake_product_group_components_immutable BEFORE DELETE OR UPDATE ON public.native_intake_product_group_components FOR EACH ROW EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_intake_product_group_components_no_truncate BEFORE TRUNCATE ON public.native_intake_product_group_components FOR EACH STATEMENT EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_intake_product_group_price_corrections_immutable BEFORE DELETE OR UPDATE ON public.native_intake_product_group_price_corrections FOR EACH ROW EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_intake_product_group_price_corrections_no_truncate BEFORE TRUNCATE ON public.native_intake_product_group_price_corrections FOR EACH STATEMENT EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_intake_product_group_price_overrides_immutable BEFORE DELETE OR UPDATE ON public.native_intake_product_group_price_overrides FOR EACH ROW EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_intake_product_group_price_overrides_no_truncate BEFORE TRUNCATE ON public.native_intake_product_group_price_overrides FOR EACH STATEMENT EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_intake_product_group_write_disabled BEFORE INSERT ON public.native_intake_product_groups FOR EACH ROW EXECUTE FUNCTION public.native_intake_product_group_write_disabled();

CREATE CONSTRAINT TRIGGER trg_native_intake_product_groups_complete AFTER INSERT ON public.native_intake_product_groups DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.native_intake_product_group_complete();

CREATE TRIGGER trg_native_intake_product_groups_immutable BEFORE DELETE OR UPDATE ON public.native_intake_product_groups FOR EACH ROW EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_intake_product_groups_no_truncate BEFORE TRUNCATE ON public.native_intake_product_groups FOR EACH STATEMENT EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_item_attribute_events_immutable BEFORE INSERT OR DELETE OR UPDATE ON public.native_item_attribute_events FOR EACH ROW EXECUTE FUNCTION public.guard_native_item_attribute_events();

CREATE TRIGGER trg_native_item_attribute_events_no_truncate BEFORE TRUNCATE ON public.native_item_attribute_events FOR EACH STATEMENT EXECUTE FUNCTION public.guard_native_item_attribute_events();

CREATE TRIGGER trg_native_item_attributes_guard BEFORE INSERT OR UPDATE ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.guard_native_item_attributes();

CREATE TRIGGER trg_native_item_attributes_record AFTER INSERT OR UPDATE ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.record_native_item_attributes();

CREATE TRIGGER trg_native_item_handoff_insert_guard BEFORE INSERT ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.guard_native_item_handoff_projection();

CREATE TRIGGER trg_native_item_handoff_update_guard BEFORE UPDATE OF handoff_method_override, custody_state, handed_off_at, handoff_revision, shipped_at ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.guard_native_item_handoff_projection();

CREATE TRIGGER trg_native_item_option_no_delete BEFORE DELETE ON public.native_item_options FOR EACH ROW EXECUTE FUNCTION public.reject_native_item_option_delete();

CREATE TRIGGER trg_native_item_option_no_truncate BEFORE TRUNCATE ON public.native_item_options FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_item_option_delete();

CREATE TRIGGER trg_native_item_option_update BEFORE UPDATE ON public.native_item_options FOR EACH ROW EXECUTE FUNCTION public.guard_native_item_option_update();

CREATE TRIGGER trg_native_item_payment_timing_snapshot_immutable BEFORE UPDATE OF payment_timing_snapshot ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.guard_native_item_payment_timing_snapshot();

CREATE TRIGGER trg_native_item_storage_insert_guard BEFORE INSERT ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.guard_native_item_storage_projection();

CREATE TRIGGER trg_native_item_storage_update_guard BEFORE UPDATE OF storage_location_id, storage_revision, stored_at ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.guard_native_item_storage_projection();

CREATE CONSTRAINT TRIGGER trg_native_legacy_item_price_commit AFTER INSERT ON public.native_legacy_item_price_corrections DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_legacy_item_price_correction();

CREATE TRIGGER trg_native_legacy_item_price_immutable BEFORE DELETE OR UPDATE ON public.native_legacy_item_price_corrections FOR EACH ROW EXECUTE FUNCTION public.reject_native_legacy_item_price_history_mutation();

CREATE TRIGGER trg_native_legacy_item_price_no_truncate BEFORE TRUNCATE ON public.native_legacy_item_price_corrections FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_legacy_item_price_history_mutation();

CREATE TRIGGER trg_native_legacy_item_price_prepare BEFORE INSERT ON public.native_legacy_item_price_corrections FOR EACH ROW EXECUTE FUNCTION public.prepare_native_legacy_item_price_correction();

CREATE TRIGGER trg_native_no_charge_immutable BEFORE DELETE OR UPDATE ON public.native_no_charge_confirmations FOR EACH ROW EXECUTE FUNCTION public.reject_native_payment_history_mutation();

CREATE TRIGGER trg_native_no_charge_immutable BEFORE DELETE OR UPDATE ON public.native_no_charge_invalidations FOR EACH ROW EXECUTE FUNCTION public.reject_native_payment_history_mutation();

CREATE TRIGGER trg_native_no_charge_invalidate AFTER INSERT OR DELETE OR UPDATE ON public.laundry_intakes FOR EACH ROW EXECUTE FUNCTION public.invalidate_native_no_charge_confirmation();

CREATE TRIGGER trg_native_no_charge_invalidate AFTER INSERT OR DELETE OR UPDATE ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.invalidate_native_no_charge_confirmation();

CREATE TRIGGER trg_native_no_charge_invalidate AFTER INSERT OR DELETE OR UPDATE ON public.native_item_process_lines FOR EACH ROW EXECUTE FUNCTION public.invalidate_native_no_charge_confirmation();

CREATE TRIGGER trg_native_no_charge_invalidate AFTER INSERT OR DELETE OR UPDATE ON public.native_payment_allocations FOR EACH ROW EXECUTE FUNCTION public.invalidate_native_no_charge_confirmation();

CREATE TRIGGER trg_native_no_charge_invalidation_guard BEFORE INSERT ON public.native_no_charge_invalidations FOR EACH ROW EXECUTE FUNCTION public.guard_native_no_charge_invalidation();

CREATE TRIGGER trg_native_no_charge_no_truncate BEFORE TRUNCATE ON public.native_no_charge_confirmations FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_payment_history_mutation();

CREATE TRIGGER trg_native_no_charge_no_truncate BEFORE TRUNCATE ON public.native_no_charge_invalidations FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_payment_history_mutation();

CREATE TRIGGER trg_native_no_charge_prepare BEFORE INSERT ON public.native_no_charge_confirmations FOR EACH ROW EXECUTE FUNCTION public.prepare_native_no_charge_confirmation();

CREATE TRIGGER trg_native_payment_allocation_prepare BEFORE INSERT ON public.native_payment_allocations FOR EACH ROW EXECUTE FUNCTION public.prepare_native_payment_allocation();

CREATE CONSTRAINT TRIGGER trg_native_payment_balanced AFTER INSERT ON public.native_payment_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_native_payment_operation();

CREATE CONSTRAINT TRIGGER trg_native_payment_balanced AFTER INSERT ON public.native_payment_headers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_native_payment_operation();

CREATE CONSTRAINT TRIGGER trg_native_payment_balanced AFTER INSERT ON public.native_payment_tenders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_native_payment_operation();

CREATE TRIGGER trg_native_payment_header_prepare BEFORE INSERT ON public.native_payment_headers FOR EACH ROW EXECUTE FUNCTION public.prepare_native_payment_header();

CREATE TRIGGER trg_native_payment_immutable BEFORE DELETE OR UPDATE ON public.native_payment_allocations FOR EACH ROW EXECUTE FUNCTION public.reject_native_payment_history_mutation();

CREATE TRIGGER trg_native_payment_immutable BEFORE DELETE OR UPDATE ON public.native_payment_headers FOR EACH ROW EXECUTE FUNCTION public.reject_native_payment_history_mutation();

CREATE TRIGGER trg_native_payment_immutable BEFORE DELETE OR UPDATE ON public.native_payment_tenders FOR EACH ROW EXECUTE FUNCTION public.reject_native_payment_history_mutation();

CREATE TRIGGER trg_native_payment_no_truncate BEFORE TRUNCATE ON public.native_payment_allocations FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_payment_history_mutation();

CREATE TRIGGER trg_native_payment_no_truncate BEFORE TRUNCATE ON public.native_payment_headers FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_payment_history_mutation();

CREATE TRIGGER trg_native_payment_no_truncate BEFORE TRUNCATE ON public.native_payment_tenders FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_payment_history_mutation();

CREATE CONSTRAINT TRIGGER trg_native_payment_posting_allocation AFTER INSERT ON public.native_payment_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_payment_posting();

CREATE CONSTRAINT TRIGGER trg_native_payment_posting_header AFTER INSERT ON public.native_payment_headers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_payment_posting();

CREATE TRIGGER trg_native_payment_reflection_guard BEFORE INSERT ON public.native_payment_headers FOR EACH ROW EXECUTE FUNCTION public.guard_native_payment_against_reflection_hold();

CREATE TRIGGER trg_native_payment_tender_prepare BEFORE INSERT ON public.native_payment_tenders FOR EACH ROW EXECUTE FUNCTION public.prepare_native_payment_tender();

CREATE TRIGGER trg_native_payment_write_token BEFORE INSERT OR DELETE OR UPDATE ON public.native_payment_write_guards FOR EACH ROW EXECUTE FUNCTION public.guard_native_payment_write_token();

CREATE TRIGGER trg_native_payment_write_token_truncate BEFORE TRUNCATE ON public.native_payment_write_guards FOR EACH STATEMENT EXECUTE FUNCTION public.guard_native_payment_write_token();

CREATE CONSTRAINT TRIGGER trg_native_process_added_line_commit AFTER INSERT ON public.native_item_process_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_process_addition();

CREATE CONSTRAINT TRIGGER trg_native_process_addition_commit AFTER INSERT ON public.native_intake_process_additions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_process_addition();

CREATE TRIGGER trg_native_process_addition_immutable BEFORE DELETE OR UPDATE ON public.native_intake_process_additions FOR EACH ROW EXECUTE FUNCTION public.reject_native_process_price_history_mutation();

CREATE TRIGGER trg_native_process_addition_no_truncate BEFORE TRUNCATE ON public.native_intake_process_additions FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_process_price_history_mutation();

CREATE TRIGGER trg_native_process_addition_prepare BEFORE INSERT ON public.native_intake_process_additions FOR EACH ROW EXECUTE FUNCTION public.prepare_native_process_addition();

CREATE TRIGGER trg_native_price_guard BEFORE UPDATE ON public.laundry_intakes FOR EACH ROW EXECUTE FUNCTION public.guard_intake_price_change();

CREATE TRIGGER trg_native_price_guard BEFORE INSERT OR DELETE OR UPDATE ON public.laundry_items FOR EACH ROW EXECUTE FUNCTION public.guard_intake_price_change();

CREATE CONSTRAINT TRIGGER trg_native_process_intake_commit AFTER UPDATE ON public.laundry_intakes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_native_process_aggregate();

CREATE CONSTRAINT TRIGGER trg_native_process_item_commit AFTER INSERT OR DELETE OR UPDATE ON public.laundry_items DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_native_process_aggregate();

CREATE CONSTRAINT TRIGGER trg_native_process_line_commit AFTER INSERT ON public.native_item_process_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_native_process_aggregate();

CREATE TRIGGER trg_native_process_line_immutable BEFORE DELETE OR UPDATE ON public.native_item_process_lines FOR EACH ROW EXECUTE FUNCTION public.native_item_process_history_immutable();

CREATE TRIGGER trg_native_process_line_no_truncate BEFORE TRUNCATE ON public.native_item_process_lines FOR EACH STATEMENT EXECUTE FUNCTION public.native_item_process_history_immutable();

CREATE TRIGGER trg_native_process_line_prepare BEFORE INSERT ON public.native_item_process_lines FOR EACH ROW EXECUTE FUNCTION public.prepare_native_item_process_line();

CREATE CONSTRAINT TRIGGER trg_native_process_price_correction_commit AFTER INSERT ON public.native_intake_process_price_corrections DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_process_price_correction();

CREATE TRIGGER trg_native_process_price_correction_prepare BEFORE INSERT ON public.native_intake_process_price_corrections FOR EACH ROW EXECUTE FUNCTION public.prepare_native_process_price_correction();

CREATE TRIGGER trg_native_process_price_immutable BEFORE DELETE OR UPDATE ON public.native_intake_process_price_corrections FOR EACH ROW EXECUTE FUNCTION public.reject_native_process_price_history_mutation();

CREATE TRIGGER trg_native_process_price_immutable BEFORE DELETE OR UPDATE ON public.native_item_process_price_overrides FOR EACH ROW EXECUTE FUNCTION public.reject_native_process_price_history_mutation();

CREATE TRIGGER trg_native_process_price_no_truncate BEFORE TRUNCATE ON public.native_intake_process_price_corrections FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_process_price_history_mutation();

CREATE TRIGGER trg_native_process_price_no_truncate BEFORE TRUNCATE ON public.native_item_process_price_overrides FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_process_price_history_mutation();

CREATE CONSTRAINT TRIGGER trg_native_process_price_override_commit AFTER INSERT ON public.native_item_process_price_overrides DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_process_price_correction();

CREATE TRIGGER trg_native_process_price_override_prepare BEFORE INSERT ON public.native_item_process_price_overrides FOR EACH ROW EXECUTE FUNCTION public.prepare_native_process_price_override();

CREATE CONSTRAINT TRIGGER trg_native_product_template_component_complete AFTER INSERT ON public.native_product_template_components DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_product_template_revision();

CREATE TRIGGER trg_native_product_template_component_prepare BEFORE INSERT ON public.native_product_template_components FOR EACH ROW EXECUTE FUNCTION public.prepare_native_product_template_component();

CREATE TRIGGER trg_native_product_template_components_immutable BEFORE DELETE OR UPDATE ON public.native_product_template_components FOR EACH ROW EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_product_template_components_no_truncate BEFORE TRUNCATE ON public.native_product_template_components FOR EACH STATEMENT EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE CONSTRAINT TRIGGER trg_native_product_template_group_charge_complete AFTER INSERT ON public.native_product_template_group_charges DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_product_template_revision();

CREATE TRIGGER trg_native_product_template_group_charges_immutable BEFORE DELETE OR UPDATE ON public.native_product_template_group_charges FOR EACH ROW EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_product_template_group_charges_no_truncate BEFORE TRUNCATE ON public.native_product_template_group_charges FOR EACH STATEMENT EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE CONSTRAINT TRIGGER trg_native_product_template_revision_complete AFTER INSERT ON public.native_product_template_revisions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_native_product_template_revision();

CREATE TRIGGER trg_native_product_template_revision_prepare BEFORE INSERT ON public.native_product_template_revisions FOR EACH ROW EXECUTE FUNCTION public.prepare_native_product_template_revision();

CREATE TRIGGER trg_native_product_template_revisions_immutable BEFORE DELETE OR UPDATE ON public.native_product_template_revisions FOR EACH ROW EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_product_template_revisions_no_truncate BEFORE TRUNCATE ON public.native_product_template_revisions FOR EACH STATEMENT EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_product_templates_immutable BEFORE DELETE OR UPDATE ON public.native_product_templates FOR EACH ROW EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_native_product_templates_no_truncate BEFORE TRUNCATE ON public.native_product_templates FOR EACH STATEMENT EXECUTE FUNCTION public.native_product_group_history_immutable();

CREATE TRIGGER trg_payment_reflection_immutable BEFORE DELETE OR UPDATE ON public.native_payment_reflection_hold_tenders FOR EACH ROW EXECUTE FUNCTION public.reject_native_payment_reflection_history_mutation();

CREATE TRIGGER trg_payment_reflection_immutable BEFORE DELETE OR UPDATE ON public.native_payment_reflection_holds FOR EACH ROW EXECUTE FUNCTION public.reject_native_payment_reflection_history_mutation();

CREATE TRIGGER trg_payment_reflection_no_truncate BEFORE TRUNCATE ON public.native_payment_reflection_hold_tenders FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_payment_reflection_history_mutation();

CREATE TRIGGER trg_payment_reflection_no_truncate BEFORE TRUNCATE ON public.native_payment_reflection_holds FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_payment_reflection_history_mutation();

CREATE TRIGGER trg_payment_reflection_resolution_immutable BEFORE DELETE OR UPDATE ON public.native_payment_reflection_hold_resolutions FOR EACH ROW EXECUTE FUNCTION public.reject_native_payment_reflection_resolution_mutation();

CREATE TRIGGER trg_payment_reflection_resolution_no_truncate BEFORE TRUNCATE ON public.native_payment_reflection_hold_resolutions FOR EACH STATEMENT EXECUTE FUNCTION public.reject_native_payment_reflection_resolution_mutation();

CREATE TRIGGER trg_physical_tag_immutable BEFORE DELETE OR UPDATE ON public.physical_tag_records FOR EACH ROW EXECUTE FUNCTION public.reject_physical_tag_history_mutation();

CREATE TRIGGER trg_physical_tag_no_truncate BEFORE TRUNCATE ON public.physical_tag_records FOR EACH STATEMENT EXECUTE FUNCTION public.reject_physical_tag_history_mutation();

CREATE TRIGGER trg_physical_tag_prepare BEFORE INSERT ON public.physical_tag_records FOR EACH ROW EXECUTE FUNCTION public.prepare_physical_tag_record();

CREATE INDEX idx_api_idempotency_resource ON public.api_idempotency_keys USING btree (store_id, resource_type, resource_id);

CREATE UNIQUE INDEX idx_customers_orderhub ON public.customers USING btree (store_id, orderhub_customer_id) WHERE (orderhub_customer_id IS NOT NULL);

CREATE INDEX idx_item_handoff_events_intake_history ON public.item_handoff_events USING btree (store_id, intake_id, occurred_at DESC, id);

CREATE INDEX idx_item_handoff_events_item_history ON public.item_handoff_events USING btree (store_id, laundry_item_id, handoff_revision DESC, occurred_at DESC);

CREATE INDEX idx_item_storage_events_item_history ON public.item_storage_events USING btree (store_id, laundry_item_id, storage_revision DESC, occurred_at DESC);

CREATE INDEX idx_item_storage_events_location_history ON public.item_storage_events USING btree (store_id, to_location_id, occurred_at DESC) WHERE (to_location_id IS NOT NULL);

CREATE INDEX idx_laundry_intakes_customer_name_snapshot ON public.laundry_intakes USING btree (store_id, customer_name_snapshot);

CREATE INDEX idx_laundry_intakes_orderhub_order ON public.laundry_intakes USING btree (store_id, source_order_id) WHERE (source = 'ORDERHUB'::public.intake_source);

CREATE INDEX idx_laundry_intakes_shipped_at ON public.laundry_intakes USING btree (store_id, shipped_at, updated_at DESC);

CREATE INDEX idx_laundry_intakes_work_queue ON public.laundry_intakes USING btree (store_id, intake_state, work_state, hold_state, updated_at DESC);

CREATE INDEX idx_laundry_items_current_storage ON public.laundry_items USING btree (store_id, storage_location_id, stored_at, id) WHERE (storage_location_id IS NOT NULL);

CREATE INDEX idx_laundry_items_shipping_queue ON public.laundry_items USING btree (store_id, completed_at, intake_id) WHERE ((work_state = 'COMPLETED'::public.laundry_work_state) AND (shipped_at IS NULL) AND (cancelled_at IS NULL));

CREATE INDEX idx_laundry_items_unlocated_completed ON public.laundry_items USING btree (store_id, completed_at, intake_id, id) WHERE ((work_state = 'COMPLETED'::public.laundry_work_state) AND (storage_location_id IS NULL) AND (shipped_at IS NULL) AND (cancelled_at IS NULL));

CREATE INDEX idx_laundry_method_price_events_method ON public.laundry_method_price_events USING btree (store_id, laundry_method_id, recorded_at);

CREATE INDEX idx_laundry_methods_settings ON public.laundry_methods USING btree (store_id, is_active, sort_order);

CREATE INDEX idx_native_checklist_latest ON public.native_item_work_checklist_event_lines USING btree (store_id, item_id, process_id, checklist_revision DESC);

CREATE INDEX idx_native_completion_correction_history ON public.native_completion_corrections USING btree (store_id, intake_id, after_version DESC);

CREATE INDEX idx_native_intake_cancellations_history ON public.native_intake_cancellations USING btree (store_id, intake_id, after_version DESC);

CREATE INDEX idx_native_intake_item_additions_intake ON public.native_intake_item_additions USING btree (store_id, intake_id, after_version DESC);

CREATE INDEX idx_native_item_attribute_events_item ON public.native_item_attribute_events USING btree (store_id, item_id, recorded_at, id);

CREATE INDEX idx_native_item_options_list ON public.native_item_options USING btree (store_id, kind, is_active, sort_order, id);

CREATE INDEX idx_native_legacy_item_price_history ON public.native_legacy_item_price_corrections USING btree (store_id, intake_id, item_id, item_price_revision DESC);

CREATE INDEX idx_native_no_charge_history ON public.native_no_charge_confirmations USING btree (store_id, intake_id, recorded_at DESC);

CREATE INDEX idx_native_payment_allocations_intake ON public.native_payment_allocations USING btree (store_id, intake_id, payment_id);

CREATE INDEX idx_native_payment_allocations_original ON public.native_payment_allocations USING btree (store_id, original_allocation_id) WHERE (original_allocation_id IS NOT NULL);

CREATE INDEX idx_native_payment_allocations_payment ON public.native_payment_allocations USING btree (store_id, payment_id);

CREATE INDEX idx_native_payment_headers_customer ON public.native_payment_headers USING btree (store_id, customer_id, occurred_at DESC, id);

CREATE INDEX idx_native_payment_headers_original ON public.native_payment_headers USING btree (store_id, original_payment_id) WHERE (original_payment_id IS NOT NULL);

CREATE UNIQUE INDEX idx_native_payment_one_resolution_source ON public.native_payment_headers USING btree (store_id, source_reflection_hold_id) WHERE (source_reflection_hold_id IS NOT NULL);

CREATE INDEX idx_native_payment_tenders_original ON public.native_payment_tenders USING btree (store_id, original_tender_id) WHERE (original_tender_id IS NOT NULL);

CREATE INDEX idx_native_payment_tenders_payment ON public.native_payment_tenders USING btree (store_id, payment_id);

CREATE INDEX idx_native_process_additions_history ON public.native_intake_process_additions USING btree (store_id, intake_id, item_id, after_version DESC);

CREATE INDEX idx_native_process_lines_intake ON public.native_item_process_lines USING btree (store_id, intake_id, item_id, line_seq);

CREATE UNIQUE INDEX idx_payment_reflection_hold_provider_reference ON public.native_payment_reflection_holds USING btree (store_id, evidence_source, external_transaction_id) WHERE (external_transaction_id IS NOT NULL);

CREATE INDEX idx_payment_reflection_hold_tenders_hold ON public.native_payment_reflection_hold_tenders USING btree (store_id, hold_id, id);

CREATE INDEX idx_payment_reflection_holds_customer ON public.native_payment_reflection_holds USING btree (store_id, customer_id, recorded_at DESC, id);

CREATE INDEX idx_payment_reflection_holds_intake ON public.native_payment_reflection_holds USING btree (store_id, intake_id, recorded_at DESC, id);

CREATE INDEX idx_payment_reflection_resolutions_intake ON public.native_payment_reflection_hold_resolutions USING btree (store_id, intake_id, recorded_at DESC, id);

CREATE INDEX idx_physical_tag_identity_evidence ON public.physical_tag_records USING btree (store_id, identity_rule, identity_key);

CREATE INDEX idx_physical_tag_intake_history ON public.physical_tag_records USING btree (store_id, intake_id, laundry_item_id, slot, seq DESC);

CREATE INDEX idx_price_catalog_categories_settings ON public.price_catalog_categories USING btree (store_id, catalog_version_id, is_active, sort_order);

CREATE INDEX idx_price_catalog_items_counter ON public.price_catalog_items USING btree (store_id, catalog_version_id, is_active, category_sort, sort_order);

CREATE UNIQUE INDEX idx_price_catalog_versions_one_active ON public.price_catalog_versions USING btree (store_id) WHERE is_active;

CREATE INDEX idx_process_price_corrections_history ON public.native_intake_process_price_corrections USING btree (store_id, intake_id, after_version DESC);

CREATE INDEX idx_status_events_intake ON public.status_events USING btree (intake_id, occurred_at DESC);

CREATE INDEX idx_storage_locations_active_order ON public.storage_locations USING btree (store_id, is_active DESC, kind, upper(btrim(code)), id);

CREATE UNIQUE INDEX idx_storage_locations_store_normalized_code ON public.storage_locations USING btree (store_id, upper(btrim(code)));

CREATE UNIQUE INDEX idx_tag_assignments_active_item ON public.tag_assignments USING btree (laundry_item_id) WHERE (released_at IS NULL);

CREATE UNIQUE INDEX idx_tag_assignments_store_normalized_label ON public.tag_assignments USING btree (store_id, upper(btrim(tag_label)));

ALTER TYPE public.outbound_handoff_method ADD VALUE IF NOT EXISTS 'LOCKER';

ALTER TABLE public.laundry_items
  DROP CONSTRAINT laundry_items_handoff_override_check,
  ADD CONSTRAINT laundry_items_handoff_override_check CHECK (
    handoff_method_override IS NULL
    OR handoff_method_override = ANY (ARRAY[
      'STORE_PICKUP'::public.outbound_handoff_method,
      'ORDERHUB_DELIVERY'::public.outbound_handoff_method,
      'LOCKER'::public.outbound_handoff_method
    ])
  );

-- Settings > 품목: a product's default 처리방법 for a new intake row.
-- Central only, and a side table instead of a price_catalog_items column: the device plan, the historical snapshot
-- (which captures price_catalog_items column for column and replays it on the device plan) and the catalog sync rows
-- stay exactly as they are, so a device keeps starting every row as 드라이 until a later device step.
-- Each save appends the item's next revision; the highest revision holds, and a NULL method means 기본(드라이).
-- Prices, saved intakes and payments never read it: the intake screen only picks the row's starting method.
-- A migration step cannot add a function, so the existing catalog history guard keeps these rows append-only.
CREATE TABLE native_catalog_item_default_methods (
  store_id uuid NOT NULL,
  catalog_item_id text NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  laundry_method_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, catalog_item_id, revision),
  FOREIGN KEY (store_id, catalog_item_id) REFERENCES price_catalog_items(store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (store_id, laundry_method_id) REFERENCES laundry_methods(store_id, id) ON DELETE RESTRICT
);
CREATE TRIGGER trg_native_catalog_item_default_methods_immutable BEFORE UPDATE OR DELETE ON native_catalog_item_default_methods
  FOR EACH ROW EXECUTE FUNCTION reject_price_catalog_item_event_rewrite();
CREATE TRIGGER trg_native_catalog_item_default_methods_no_truncate BEFORE TRUNCATE ON native_catalog_item_default_methods
  FOR EACH STATEMENT EXECUTE FUNCTION reject_price_catalog_item_event_rewrite();

-- Record money actually received rather than the cash tendered:
-- money received before an intake's price is final (an undecided or starting price remains) is recorded as received in
-- full. The confirmed-charge cap and the 'net exceeds confirmed' blocker no longer apply to such an intake; an intake
-- whose price is final keeps both, so nothing is recorded above its total. Uses S2 (rewrite an existing function).
CREATE OR REPLACE FUNCTION public.validate_native_confirmed_portion_payment(target_store uuid, target_payment uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
  header native_payment_headers%ROWTYPE;
  allocation native_payment_allocations%ROWTYPE;
  basis record;
  expected_snapshot jsonb;
  allocation_count bigint;
  price_open boolean;
  blockers jsonb;
BEGIN
  SELECT * INTO header FROM native_payment_headers
  WHERE store_id = target_store AND id = target_payment;
  IF NOT FOUND OR header.operation_kind <> 'PAYMENT'
    OR header.charge_basis_mode IS DISTINCT FROM 'CONFIRMED_PORTION'
    OR header.source_reflection_hold_id IS NOT NULL
    OR header.original_payment_id IS NOT NULL
    OR header.external_action_confirmed IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion payment identity invalid';
  END IF;

  SELECT COUNT(*) INTO allocation_count FROM native_payment_allocations
  WHERE store_id = header.store_id AND payment_id = header.id;
  IF allocation_count <> 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion requires one intake allocation';
  END IF;
  SELECT * INTO allocation FROM native_payment_allocations
  WHERE store_id = header.store_id AND payment_id = header.id;
  SELECT * INTO basis FROM native_payment_confirmed_charge_state(
    header.store_id, allocation.intake_id, header.id
  );
  IF NOT FOUND OR basis.intake_active IS DISTINCT FROM true
    OR basis.customer_id IS DISTINCT FROM header.customer_id
    OR allocation.customer_id IS DISTINCT FROM header.customer_id THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion intake ownership invalid';
  END IF;
  -- D④: the price is still open while the intake is not fully and finally priced.
  price_open := NOT EXISTS (SELECT 1 FROM laundry_intakes intake
    WHERE intake.store_id = header.store_id AND intake.id = allocation.intake_id
      AND intake.pricing_complete AND NOT intake.pricing_has_starting_price);
  blockers := CASE WHEN price_open THEN basis.blocked_reasons - 'NET_RECORDED_EXCEEDS_CONFIRMED_CHARGE'
    ELSE basis.blocked_reasons END;

  expected_snapshot := jsonb_build_object(
    'intakeVersion', basis.intake_version::text,
    'chargeBasisFingerprint', basis.charge_basis_fingerprint,
    'fullPriceFingerprint', basis.full_price_fingerprint,
    'confirmedChargeWon', basis.confirmed_charge_won::text,
    'netRecordedWon', basis.net_recorded_won::text,
    'arithmeticRemainingWon', basis.arithmetic_remaining_won::text,
    'referenceCapacityWon', basis.reference_capacity_won::text,
    'historyCoverageConfirmed', basis.history_coverage_confirmed,
    'ledgerRevision', basis.ledger_revision::text,
    'blockedReasons', basis.blocked_reasons
  );
  IF allocation.confirmed_charge_basis_version IS DISTINCT FROM 1
    OR allocation.confirmed_charge_basis_snapshot IS DISTINCT FROM expected_snapshot
    OR allocation.confirmed_charge_snapshot_won IS DISTINCT FROM basis.confirmed_charge_won
    OR allocation.confirmed_charge_fingerprint_snapshot IS DISTINCT FROM basis.charge_basis_fingerprint
    OR allocation.price_fingerprint_snapshot IS DISTINCT FROM basis.full_price_fingerprint
    OR allocation.intake_version_snapshot IS DISTINCT FROM basis.intake_version
    OR allocation.charge_total_snapshot_won IS DISTINCT FROM basis.full_charge_won
    OR allocation.legacy_payment_state_snapshot IS DISTINCT FROM basis.legacy_payment_state
    OR basis.pricing_snapshot_changed IS DISTINCT FROM false
    OR allocation.amount_won <> header.amount_won
    OR basis.net_recorded_won < 0
    OR (NOT price_open AND basis.net_recorded_won > basis.confirmed_charge_won)
    OR (NOT price_open AND allocation.amount_won > basis.arithmetic_remaining_won) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion basis stale or amount exceeds capacity';
  END IF;

  -- First-record confirmation is explicit evidence, not a change to the raw
  -- prior-history snapshot. The original false/history blocker remains audited.
  IF basis.payment_count = 0 THEN
    IF allocation.first_record_confirmation->'confirmedNoUnrecordedHistory'
        IS DISTINCT FROM 'true'::jsonb
      OR (basis.legacy_payment_state <> 'UNPAID' AND length(btrim(COALESCE(
        allocation.first_record_confirmation->>'legacyDifferenceReason', ''
      ))) < 4)
      OR blockers - 'PAYMENT_HISTORY_UNCONFIRMED' <> '[]'::jsonb THEN
      RAISE EXCEPTION USING ERRCODE = 'P0451',
        MESSAGE = 'ordinary confirmed portion first record confirmation required';
    END IF;
  ELSIF basis.history_coverage_confirmed IS DISTINCT FROM true
    OR allocation.first_record_confirmation IS NOT NULL
    OR blockers <> '[]'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion history or charge review required';
  END IF;
END;
$$;

-- D③-1: management tag numbers (NN-NNN) are
-- reused, and a tag is identified by its number and its color. History is never rewritten: existing rows keep a NULL
-- color and every released row stays.
-- 1. The store-wide label uniqueness index goes; one active tag per item (idx_tag_assignments_active_item) stays.
-- 2. tag_assignments.color_code: the item's 번호택 (NUMBER_TAG v1) color code when the tag was written, else NULL, in
--    the number-tag color code shape.
-- 3. Plain indexes for the latest-tag read (most recent by assignment time) and the recent-overlap check (the store's
--    latest 9,999 assignments, same number).
-- 4. prepare_native_intake_item_addition no longer refuses a planned tag whose number the store used before; it still
--    refuses a tag id that exists and the same number twice in one addition. The body is the released one with only
--    that condition changed. The server asks staff to confirm a recent same-number, same-color tag before it writes.
DROP INDEX public.idx_tag_assignments_store_normalized_label;
ALTER TABLE public.tag_assignments
  ADD COLUMN color_code text,
  ADD CONSTRAINT tag_assignments_color_code_check CHECK (color_code IS NULL OR color_code ~ '^[A-Z][A-Z0-9_]{1,19}$');
CREATE INDEX idx_tag_assignments_store_label ON public.tag_assignments USING btree (store_id, upper(btrim(tag_label)));
CREATE INDEX idx_tag_assignments_store_recent ON public.tag_assignments USING btree (store_id, assigned_at DESC, id DESC);
CREATE OR REPLACE FUNCTION public.prepare_native_intake_item_addition() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE i laundry_intakes%ROWTYPE; line jsonb; item laundry_items%ROWTYPE; max_seq integer;
  n integer:=0; added_subtotal bigint:=0; added_discount bigint:=0; complete boolean:=true;
  starting boolean:=false; expected_after jsonb; expected_items jsonb; previous_id uuid;
BEGIN
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO i FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  IF NOT FOUND OR i.customer_id<>NEW.customer_id OR i.intake_state<>'CONFIRMED' OR i.cancelled_at IS NOT NULL
    OR i.version<>NEW.before_version OR NEW.before_price IS DISTINCT FROM native_intake_price_snapshot(NEW.store_id,NEW.intake_id) THEN
    RAISE EXCEPTION USING ERRCODE='P0231', MESSAGE='item addition before snapshot stale';
  END IF;
  IF EXISTS(SELECT 1 FROM native_intake_item_additions a WHERE a.store_id=NEW.store_id
    AND a.intake_id=NEW.intake_id AND a.transaction_id=txid_current()) THEN
    RAISE EXCEPTION 'only one ADD_ITEMS per intake and transaction';
  END IF;
  SELECT id INTO previous_id FROM native_intake_item_additions
    WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id ORDER BY after_version DESC LIMIT 1;
  IF NEW.previous_addition_id IS DISTINCT FROM previous_id THEN RAISE EXCEPTION 'item addition chain stale'; END IF;
  IF NOT EXISTS(SELECT 1 FROM price_catalog_versions v WHERE v.store_id=NEW.store_id
    AND v.id=NEW.added_catalog_version_id AND v.is_active) THEN RAISE EXCEPTION 'item addition catalog invalid'; END IF;
  SELECT COALESCE(MAX(item_seq),0) INTO max_seq FROM laundry_items WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id;
  FOR line IN SELECT value FROM jsonb_array_elements(NEW.planned_items) LOOP
    n:=n+1;
    item:=jsonb_populate_record(NULL::laundry_items,line->'item');
    IF native_intake_addition_item_snapshot(item) IS DISTINCT FROM line->'item'
      OR item.id IS NULL OR item.item_seq<>max_seq+n OR item.item_name IS NULL
      OR (line->>'tagId')::uuid IS NULL OR COALESCE(line->>'tagLabel','') !~ '^[0-9]{2}-[0-9]{3}$'
      OR EXISTS(SELECT 1 FROM laundry_items existing WHERE existing.id=item.id)
      OR EXISTS(SELECT 1 FROM tag_assignments tag WHERE tag.id=(line->>'tagId')::uuid) THEN
      RAISE EXCEPTION 'item addition planned item or tag invalid';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM price_catalog_items c WHERE c.id=item.catalog_item_id AND c.store_id=NEW.store_id
      AND c.catalog_version_id=NEW.added_catalog_version_id AND c.is_active) THEN
      RAISE EXCEPTION 'item addition planned catalog item invalid';
    END IF;
    IF item.laundry_method_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM laundry_methods m
      WHERE m.id=item.laundry_method_id AND m.store_id=NEW.store_id) THEN RAISE EXCEPTION 'item addition method invalid'; END IF;
    IF (item.list_price_won_snapshot IS NULL) IS DISTINCT FROM (item.discount_won_snapshot IS NULL)
      OR (item.list_price_won_snapshot IS NULL) IS DISTINCT FROM (item.final_price_won_snapshot IS NULL)
      OR item.list_price_won_snapshot<0 OR item.discount_won_snapshot<0 OR item.final_price_won_snapshot<0
      OR item.final_price_won_snapshot IS DISTINCT FROM item.list_price_won_snapshot-item.discount_won_snapshot THEN
      RAISE EXCEPTION 'item addition price arithmetic invalid';
    END IF;
    added_subtotal:=added_subtotal+COALESCE(item.list_price_won_snapshot,0);
    added_discount:=added_discount+COALESCE(item.discount_won_snapshot,0);
    complete:=complete AND item.list_price_won_snapshot IS NOT NULL;
    starting:=starting OR COALESCE(item.price_is_starting_snapshot,false);
  END LOOP;
  IF (SELECT COUNT(DISTINCT value->'item'->>'id') FROM jsonb_array_elements(NEW.planned_items))<>n
    OR (SELECT COUNT(DISTINCT value->>'tagId') FROM jsonb_array_elements(NEW.planned_items))<>n
    OR (SELECT COUNT(DISTINCT value->>'tagLabel') FROM jsonb_array_elements(NEW.planned_items))<>n THEN
    RAISE EXCEPTION 'item addition duplicate planned identifiers';
  END IF;
  SELECT jsonb_agg(price ORDER BY price->>0) INTO expected_items FROM (
    SELECT value AS price FROM jsonb_array_elements(NEW.before_price->'items')
    UNION ALL SELECT native_intake_item_price_line(jsonb_populate_record(NULL::laundry_items,value->'item'))
      FROM jsonb_array_elements(NEW.planned_items)
  ) prices;
  expected_after:=jsonb_build_object('intake',jsonb_build_array(i.id,i.price_catalog_version_id,
    i.subtotal_won::bigint+added_subtotal,i.discount_basis_points,i.discount_won::bigint+added_discount,
    i.service_fee_won,i.total_won::bigint+added_subtotal-added_discount,
    i.pricing_complete AND complete,i.pricing_has_starting_price OR starting),'items',expected_items);
  IF NEW.after_price IS DISTINCT FROM expected_after THEN RAISE EXCEPTION 'item addition after snapshot invalid'; END IF;
  NEW.transaction_id:=txid_current();
  RETURN NEW;
END;
$_$;

-- Tag kinds are part of the
-- store's tag kinds as settings, so a kind can be added later with no code or database change. The three photographed
-- kinds are built into the code; a row here only holds what the store changed (names, use, barcode on/off, its own
-- kinds) and which kind is the default. A kind only says how a number is read, shown and searched; tag_assignments,
-- its NN-NNN check and every existing row stay as they are.
-- Central only, like the settings screen that writes it: the device plan and the central-to-device copy leave it out.
-- 1) The current settings, one row per store, replaced as a whole under compare-and-set on revision.
CREATE TABLE store_tag_kind_settings (
  store_id uuid NOT NULL PRIMARY KEY REFERENCES stores(id),
  revision integer NOT NULL CHECK (revision >= 1),
  default_kind_code text NOT NULL CHECK (default_kind_code ~ '^[A-Z][A-Z0-9_]{2,39}$'),
  kinds jsonb NOT NULL CHECK (jsonb_typeof(kinds) = 'array' AND jsonb_array_length(kinds) BETWEEN 1 AND 20),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- 2) Every saved version, appended in the same transaction as the row above: who saved it is the request id, so a
--    repeated request finds its own version instead of saving twice. Rows are only ever inserted.
CREATE TABLE store_tag_kind_setting_events (
  store_id uuid NOT NULL REFERENCES stores(id),
  id uuid NOT NULL,
  request_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  default_kind_code text NOT NULL CHECK (default_kind_code ~ '^[A-Z][A-Z0-9_]{2,39}$'),
  kinds jsonb NOT NULL CHECK (jsonb_typeof(kinds) = 'array' AND jsonb_array_length(kinds) BETWEEN 1 AND 20),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (store_id, id),
  UNIQUE (store_id, request_id),
  UNIQUE (store_id, revision)
);

-- An item with an open catalog price retains the original reference:
-- a plain 부터 catalog price kept as one item price (no process lines) is an open price like a 부터 process line. While
-- an intake's price is open, its snapshot review (PRICE_SNAPSHOT_REVIEW_REQUIRED) no longer blocks a confirmed-portion
-- 받음, so the checkout records the money actually received. (12-02 "미정이나 부터나"):
-- an item kept as one item price with no price at all (LEGACY_UNPRICED_ITEM) is an undecided price taken the same way.
-- An inconsistent price basis (PRICE_BASIS_INCONSISTENT, which every reviewed legacy snapshot also carries) and every
-- other blocker still block, and a final price is unchanged.
-- Same rule as the server and the payment form (openPriceReceiptBlockers). Uses S2 (rewrite an existing function); the
-- rest of the function is e2-0006's.
CREATE OR REPLACE FUNCTION public.validate_native_confirmed_portion_payment(target_store uuid, target_payment uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
  header native_payment_headers%ROWTYPE;
  allocation native_payment_allocations%ROWTYPE;
  basis record;
  expected_snapshot jsonb;
  allocation_count bigint;
  price_open boolean;
  blockers jsonb;
BEGIN
  SELECT * INTO header FROM native_payment_headers
  WHERE store_id = target_store AND id = target_payment;
  IF NOT FOUND OR header.operation_kind <> 'PAYMENT'
    OR header.charge_basis_mode IS DISTINCT FROM 'CONFIRMED_PORTION'
    OR header.source_reflection_hold_id IS NOT NULL
    OR header.original_payment_id IS NOT NULL
    OR header.external_action_confirmed IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion payment identity invalid';
  END IF;

  SELECT COUNT(*) INTO allocation_count FROM native_payment_allocations
  WHERE store_id = header.store_id AND payment_id = header.id;
  IF allocation_count <> 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion requires one intake allocation';
  END IF;
  SELECT * INTO allocation FROM native_payment_allocations
  WHERE store_id = header.store_id AND payment_id = header.id;
  SELECT * INTO basis FROM native_payment_confirmed_charge_state(
    header.store_id, allocation.intake_id, header.id
  );
  IF NOT FOUND OR basis.intake_active IS DISTINCT FROM true
    OR basis.customer_id IS DISTINCT FROM header.customer_id
    OR allocation.customer_id IS DISTINCT FROM header.customer_id THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion intake ownership invalid';
  END IF;
  -- D④: the price is still open while the intake is not fully and finally priced.
  price_open := NOT EXISTS (SELECT 1 FROM laundry_intakes intake
    WHERE intake.store_id = header.store_id AND intake.id = allocation.intake_id
      AND intake.pricing_complete AND NOT intake.pricing_has_starting_price);
  blockers := basis.blocked_reasons;
  IF price_open THEN
    blockers := blockers - 'NET_RECORDED_EXCEEDS_CONFIRMED_CHARGE';
    -- (가): a consistent plain 부터 item price is open, not a snapshot to review first; nor is a consistent item price
    -- with no price at all.
    IF NOT (blockers ? 'PRICE_BASIS_INCONSISTENT') THEN
      blockers := blockers - 'PRICE_SNAPSHOT_REVIEW_REQUIRED' - 'LEGACY_UNPRICED_ITEM';
    END IF;
  END IF;

  expected_snapshot := jsonb_build_object(
    'intakeVersion', basis.intake_version::text,
    'chargeBasisFingerprint', basis.charge_basis_fingerprint,
    'fullPriceFingerprint', basis.full_price_fingerprint,
    'confirmedChargeWon', basis.confirmed_charge_won::text,
    'netRecordedWon', basis.net_recorded_won::text,
    'arithmeticRemainingWon', basis.arithmetic_remaining_won::text,
    'referenceCapacityWon', basis.reference_capacity_won::text,
    'historyCoverageConfirmed', basis.history_coverage_confirmed,
    'ledgerRevision', basis.ledger_revision::text,
    'blockedReasons', basis.blocked_reasons
  );
  IF allocation.confirmed_charge_basis_version IS DISTINCT FROM 1
    OR allocation.confirmed_charge_basis_snapshot IS DISTINCT FROM expected_snapshot
    OR allocation.confirmed_charge_snapshot_won IS DISTINCT FROM basis.confirmed_charge_won
    OR allocation.confirmed_charge_fingerprint_snapshot IS DISTINCT FROM basis.charge_basis_fingerprint
    OR allocation.price_fingerprint_snapshot IS DISTINCT FROM basis.full_price_fingerprint
    OR allocation.intake_version_snapshot IS DISTINCT FROM basis.intake_version
    OR allocation.charge_total_snapshot_won IS DISTINCT FROM basis.full_charge_won
    OR allocation.legacy_payment_state_snapshot IS DISTINCT FROM basis.legacy_payment_state
    OR basis.pricing_snapshot_changed IS DISTINCT FROM false
    OR allocation.amount_won <> header.amount_won
    OR basis.net_recorded_won < 0
    OR (NOT price_open AND basis.net_recorded_won > basis.confirmed_charge_won)
    OR (NOT price_open AND allocation.amount_won > basis.arithmetic_remaining_won) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion basis stale or amount exceeds capacity';
  END IF;

  -- First-record confirmation is explicit evidence, not a change to the raw
  -- prior-history snapshot. The original false/history blocker remains audited.
  IF basis.payment_count = 0 THEN
    IF allocation.first_record_confirmation->'confirmedNoUnrecordedHistory'
        IS DISTINCT FROM 'true'::jsonb
      OR (basis.legacy_payment_state <> 'UNPAID' AND length(btrim(COALESCE(
        allocation.first_record_confirmation->>'legacyDifferenceReason', ''
      ))) < 4)
      OR blockers - 'PAYMENT_HISTORY_UNCONFIRMED' <> '[]'::jsonb THEN
      RAISE EXCEPTION USING ERRCODE = 'P0451',
        MESSAGE = 'ordinary confirmed portion first record confirmation required';
    END IF;
  ELSIF basis.history_coverage_confirmed IS DISTINCT FROM true
    OR allocation.first_record_confirmation IS NOT NULL
    OR blockers <> '[]'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE = 'P0451',
      MESSAGE = 'ordinary confirmed portion history or charge review required';
  END IF;
END;
$$;

-- 결제 '확인 필요'를 미정산 접수만 계산.
-- 1) native_payment_settlement_marks: per intake, whether the payment read derived it as settled (needsAttention false
--    from derivePaymentReadFacts, never a second rule) together with the basis that derivation read in the same
--    statement: the schema-logic digest, the intake's state, cancellation time and customer, the price snapshot's total
--    and flags, and the counts of the append-only rows the derivation depends on (price operation heads, payment
--    allocations, 0원 confirmations and their invalidations). A read trusts a settled mark only while every verified basis
--    column still equals the current value; a missing, stale, unsettled or wrong-digest mark makes the intake a
--    candidate that is derived in full (fail closed). It is a basis-verified read cache of a derived fact: no money
--    amount, no payment state and no status is stored, and the ledger stays the source. Only the application writes it
--    (src/server/payment-settlement-marks.ts, inside the writer's own transaction, and the operator repair command);
--    nothing here is a function, a trigger, a DO block or dynamic SQL.
--    Both targets: a device runs the same payment reads on its full local copy. The store-scoped composite key points
--    at the intake of the same store only.
-- 2) The partial index serves the read-time verification (settled rows only, with every verified basis column).
-- 3) idx_intakes_payment_list serves the ordered payment list over confirmed and cancelled intakes. The step runs in
--    one transaction, so building it holds intake writes for its duration.
CREATE TABLE native_payment_settlement_marks (
  store_id uuid NOT NULL,
  intake_id uuid NOT NULL,
  settled boolean NOT NULL,
  derivation_digest text NOT NULL CHECK (derivation_digest ~ '^r[0-9]{1,6}:[a-f0-9]{64}$'),
  basis_intake_state intake_state NOT NULL CHECK (basis_intake_state IN ('CONFIRMED', 'CANCELLED')),
  basis_cancelled_at timestamptz,
  basis_customer_id uuid NOT NULL,
  basis_total_won bigint,
  basis_pricing_complete boolean,
  basis_pricing_has_starting_price boolean,
  basis_price_operation_count bigint NOT NULL CHECK (basis_price_operation_count >= 0),
  basis_allocation_count bigint NOT NULL CHECK (basis_allocation_count >= 0),
  basis_no_charge_confirmation_count bigint NOT NULL CHECK (basis_no_charge_confirmation_count >= 0),
  basis_no_charge_invalidation_count bigint NOT NULL CHECK (basis_no_charge_invalidation_count >= 0),
  computed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT native_payment_settlement_marks_pkey PRIMARY KEY (store_id, intake_id),
  CONSTRAINT native_payment_settlement_marks_intake_fkey FOREIGN KEY (store_id, intake_id)
    REFERENCES laundry_intakes(store_id, id) ON DELETE RESTRICT
);
CREATE INDEX native_payment_settlement_marks_settled_idx ON native_payment_settlement_marks USING btree (store_id, intake_id)
  INCLUDE (derivation_digest, basis_intake_state, basis_cancelled_at, basis_customer_id, basis_price_operation_count,
    basis_allocation_count, basis_no_charge_confirmation_count, basis_no_charge_invalidation_count)
  WHERE settled;
CREATE INDEX idx_intakes_payment_list ON laundry_intakes USING btree (store_id, created_at, id)
  WHERE intake_state IN ('CONFIRMED', 'CANCELLED');
COMMENT ON TABLE native_payment_settlement_marks IS
  'basis-verified read cache of a derived fact; the ledger stays the source';

-- 처리 방법별 금액 배율 + 다림질. Settings > 처리방법 keeps one rate (%) per ordinary method: a catalog-priced intake line costs the
-- product's list price x the rate. Uses S2 (rewrite an existing function) for the price history writer, the process
-- line prepare guard, the item snapshot and the captured base line. Both targets: a device prices intakes on its own copy of the methods.
-- 1) laundry_methods.price_rate_percent: NULL is 100% (every existing method, so no amount changes until a store sets a
--    rate), otherwise 1..1000 and never 100 (100% is stored as NULL, one spelling). An ordinary (CLEANING) method only:
--    a repair keeps its own replacement price.
-- 2) laundry_items.method_price_rate_percent_snapshot and native_item_process_lines.method_price_rate_percent: the rate
--    the line's list price was multiplied by when it was priced. NULL means no rate was applied (100%, no method, a
--    repair, a price typed by staff, an undecided price or a product group price). A line keeps it as it was: the
--    process line is already append-only (P0252), and an item's snapshot may never change after insert (same P0252).
-- 3) laundry_method_price_events keeps the rate before and after as well, append-only as before (P7103): the trigger now
--    also fires for a rate change, and an event must change the price or the rate.
-- 4) A process line that names a rate must name its method's current rate (P0251, with the existing revision check).
-- 5) An item's snapshot (native_intake_addition_item_snapshot, compared by item additions and price corrections) carries
--    the item's rate only when it has one, like payment timing and attributes, so every existing item and every stored
--    plan without a rate keeps the same snapshot.
-- 6) The base line a first process addition captures (native_process_addition_base_line, compared whole by P0292) names
--    the new line column (NULL: a captured base applies no rate) and keeps the item's rate in its original item snapshot
--    only when the item has one, the same rule as 5).
-- Rollback: there is no down step. A store returns to the old amounts by setting every rate back to 100% (NULL); the
-- added columns stay NULL-safe for any reader that does not know them, and a release before this step does not read
-- them. Removing the columns would need a new step and would drop the recorded rates of past intakes.
ALTER TABLE laundry_methods ADD COLUMN price_rate_percent integer;
ALTER TABLE laundry_methods ADD CONSTRAINT laundry_methods_price_rate_percent_check
  CHECK (price_rate_percent IS NULL OR (kind = 'CLEANING' AND price_rate_percent BETWEEN 1 AND 1000 AND price_rate_percent <> 100));

ALTER TABLE laundry_items ADD COLUMN method_price_rate_percent_snapshot integer;
ALTER TABLE laundry_items ADD CONSTRAINT laundry_items_method_price_rate_percent_snapshot_check
  CHECK (method_price_rate_percent_snapshot IS NULL OR (laundry_method_id IS NOT NULL
    AND method_price_rate_percent_snapshot BETWEEN 1 AND 1000 AND method_price_rate_percent_snapshot <> 100));
CREATE TRIGGER trg_native_item_method_rate_snapshot_immutable BEFORE UPDATE OF method_price_rate_percent_snapshot ON laundry_items
  FOR EACH ROW WHEN (old.method_price_rate_percent_snapshot IS DISTINCT FROM new.method_price_rate_percent_snapshot)
  EXECUTE FUNCTION native_item_process_history_immutable();

ALTER TABLE native_item_process_lines ADD COLUMN method_price_rate_percent integer;
ALTER TABLE native_item_process_lines ADD CONSTRAINT native_item_process_lines_method_price_rate_percent_check
  CHECK (method_price_rate_percent IS NULL OR (laundry_method_id IS NOT NULL AND method_pricing_mode = 'BASE'
    AND method_price_rate_percent BETWEEN 1 AND 1000 AND method_price_rate_percent <> 100));

ALTER TABLE laundry_method_price_events ADD COLUMN before_price_rate_percent integer;
ALTER TABLE laundry_method_price_events ADD COLUMN after_price_rate_percent integer;
ALTER TABLE laundry_method_price_events DROP CONSTRAINT laundry_method_price_events_changed;
ALTER TABLE laundry_method_price_events ADD CONSTRAINT laundry_method_price_events_changed
  CHECK (before_default_price_won IS DISTINCT FROM after_default_price_won
    OR before_price_rate_percent IS DISTINCT FROM after_price_rate_percent);

DROP TRIGGER trg_laundry_method_price_event ON laundry_methods;
CREATE TRIGGER trg_laundry_method_price_event AFTER UPDATE OF default_price_won, price_rate_percent ON laundry_methods
  FOR EACH ROW WHEN (old.default_price_won IS DISTINCT FROM new.default_price_won
    OR old.price_rate_percent IS DISTINCT FROM new.price_rate_percent)
  EXECUTE FUNCTION record_laundry_method_price_event();

CREATE OR REPLACE FUNCTION public.record_laundry_method_price_event() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- S5 plan D15: every change of a laundry method's default price is kept, whoever
  -- writes it (settings, sync or raw SQL), because the trigger records it. The trigger fires only when the price changed.
  -- e2-0015: the method's price rate (%) is kept the same way, in the same row.
  INSERT INTO laundry_method_price_events(store_id, laundry_method_id, method_revision, before_default_price_won, after_default_price_won,
    before_price_rate_percent, after_price_rate_percent)
  VALUES (NEW.store_id, NEW.id, NEW.revision, OLD.default_price_won, NEW.default_price_won,
    OLD.price_rate_percent, NEW.price_rate_percent);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_native_item_process_line() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent laundry_intakes%ROWTYPE; physical laundry_items%ROWTYPE; planned native_item_process_lines%ROWTYPE;
BEGIN
  IF TG_OP='INSERT' AND to_regprocedure('public.counter_offline_intake_plan_row(text,jsonb)') IS NOT NULL THEN
    IF public.counter_offline_intake_plan_row('native_item_process_lines',to_jsonb(NEW)) THEN RETURN NEW; END IF;
  END IF;
  PERFORM id FROM stores WHERE id=NEW.store_id FOR UPDATE;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=NEW.store_id AND id=NEW.intake_id FOR UPDATE;
  SELECT * INTO physical FROM laundry_items WHERE store_id=NEW.store_id AND intake_id=NEW.intake_id AND id=NEW.item_id FOR UPDATE;
  IF physical.id IS NULL OR physical.cancelled_at IS NOT NULL OR physical.shipped_at IS NOT NULL OR physical.custody_state<>'STORE' THEN
    RAISE EXCEPTION USING ERRCODE='P0251',MESSAGE='process line item ownership or state invalid'; END IF;
  IF parent.intake_state='DRAFT' AND parent.cancelled_at IS NULL AND NEW.source_kind='NATIVE_PROCESS' AND NEW.addition_id IS NULL THEN
    NULL;
  ELSE
    SELECT line.* INTO planned FROM native_intake_process_additions p,
      LATERAL jsonb_populate_recordset(NULL::native_item_process_lines,p.planned_lines) line
      WHERE p.store_id=NEW.store_id AND p.intake_id=NEW.intake_id AND p.item_id=NEW.item_id AND p.id=NEW.addition_id
        AND p.transaction_id=txid_current() AND line.id=NEW.id;
    IF NOT FOUND OR to_jsonb(planned) IS DISTINCT FROM to_jsonb(NEW) THEN
      RAISE EXCEPTION USING ERRCODE='P0251',MESSAGE='confirmed process insert requires exact addition plan'; END IF;
    IF NEW.source_kind='ORIGINAL_ITEM_SNAPSHOT' THEN RETURN NEW; END IF;
  END IF;
  IF NEW.catalog_item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM price_catalog_items c JOIN price_catalog_versions v ON v.id=c.catalog_version_id AND v.store_id=c.store_id
    WHERE c.store_id=NEW.store_id AND c.id=NEW.catalog_item_id AND c.catalog_version_id=NEW.catalog_version_id
      AND c.revision=NEW.catalog_revision AND c.item_name=NEW.catalog_item_name AND c.is_active AND v.is_active) THEN
    RAISE EXCEPTION USING ERRCODE='P0251',MESSAGE='process line catalog snapshot stale'; END IF;
  -- e2-0015: a line priced with a method's rate names that method's current rate.
  IF NEW.laundry_method_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM laundry_methods m WHERE m.store_id=NEW.store_id AND m.id=NEW.laundry_method_id
    AND m.revision=NEW.method_revision AND m.name=NEW.laundry_method_name AND m.pricing_mode=NEW.method_pricing_mode AND m.is_active
    AND (NEW.method_price_rate_percent IS NULL OR m.price_rate_percent=NEW.method_price_rate_percent)) THEN
    RAISE EXCEPTION USING ERRCODE='P0251',MESSAGE='process line method snapshot stale'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.native_intake_addition_item_snapshot(item public.laundry_items) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT jsonb_build_object('id',item.id,'item_seq',item.item_seq,'item_name',item.item_name,
    'treatment',item.treatment,'color_or_features',item.color_or_features,
    'catalog_item_id',item.catalog_item_id,'catalog_item_name_snapshot',item.catalog_item_name_snapshot,
    'laundry_method_id',item.laundry_method_id,'pricing_override_won_snapshot',item.pricing_override_won_snapshot,
    'pricing_override_source',item.pricing_override_source,'base_price_won_snapshot',item.base_price_won_snapshot,
    'surcharge_won_snapshot',item.surcharge_won_snapshot,'list_price_won_snapshot',item.list_price_won_snapshot,
    'discount_won_snapshot',item.discount_won_snapshot,'final_price_won_snapshot',item.final_price_won_snapshot,
    'price_status_snapshot',item.price_status_snapshot,'price_is_starting_snapshot',item.price_is_starting_snapshot)
    || CASE WHEN item.payment_timing_snapshot IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('payment_timing_snapshot',item.payment_timing_snapshot) END
    || CASE WHEN item.attribute_snapshot IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('attribute_snapshot',item.attribute_snapshot) END
    -- e2-0015: only an item priced with a method rate carries it, so every snapshot taken before this step is unchanged.
    || CASE WHEN item.method_price_rate_percent_snapshot IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('method_price_rate_percent_snapshot',item.method_price_rate_percent_snapshot) END;
$$;

CREATE OR REPLACE FUNCTION public.native_process_addition_base_line(target_store uuid, target_intake uuid, target_item uuid, base_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE physical laundry_items%ROWTYPE; parent laundry_intakes%ROWTYPE; basis integer;
BEGIN
  SELECT * INTO physical FROM laundry_items WHERE store_id=target_store AND intake_id=target_intake AND id=target_item;
  SELECT * INTO parent FROM laundry_intakes WHERE store_id=target_store AND id=target_intake;
  IF physical.id IS NULL OR parent.id IS NULL OR physical.price_status_snapshot='MULTI_PROCESS' THEN RAISE EXCEPTION USING ERRCODE='P0290',MESSAGE='base target missing or existing process evidence invalid'; END IF;
  basis:=CASE WHEN physical.pricing_override_source='METHOD' THEN 0 ELSE native_intake_item_discount_basis_or_refuse(target_store,target_intake,target_item,parent.discount_basis_points) END;
  IF physical.list_price_won_snapshot IS NOT NULL AND physical.discount_won_snapshot IS DISTINCT FROM price_line_discount(physical.list_price_won_snapshot,basis) THEN
    IF physical.discount_won_snapshot=0 THEN basis:=0;
    ELSE RAISE EXCEPTION USING ERRCODE='P0290',MESSAGE='original item discount evidence invalid'; END IF;
  END IF;
  -- e2-0015: the captured base line is compared whole with the planned line (P0292), so it names every column of a process
  -- line. It applies no rate of its own (its amount is the item's saved amount, and it has no BASE pricing mode), so its
  -- rate is NULL; the item's rate stays in the original item snapshot, which leaves the rate out when the item has none, as
  -- it leaves out payment timing, so a base captured before and after this step reads the same.
  RETURN jsonb_build_object('id',base_id,'store_id',target_store,'intake_id',target_intake,'item_id',target_item,
    'line_seq',1,'role','BASE','client_line_id',NULL,'label',COALESCE(NULLIF(btrim(physical.treatment),''),'기존 접수 공정'),
    'catalog_item_id',physical.catalog_item_id,'catalog_item_name',physical.catalog_item_name_snapshot,
    'catalog_version_id',NULL,'catalog_revision',NULL,'laundry_method_id',physical.laundry_method_id,
    'laundry_method_name',physical.treatment,'method_revision',NULL,
    'method_pricing_mode',CASE WHEN physical.pricing_override_source='METHOD' THEN 'REPLACE' ELSE NULL END,
    'manual_price_won',CASE WHEN physical.pricing_override_source='MANUAL' THEN physical.pricing_override_won_snapshot ELSE NULL END,
    'base_price_won',physical.base_price_won_snapshot,'surcharge_won',physical.surcharge_won_snapshot,
    'list_price_won',physical.list_price_won_snapshot,'discount_basis_points',basis,
    'discount_won',physical.discount_won_snapshot,'final_price_won',physical.final_price_won_snapshot,
    'price_status',physical.price_status_snapshot,'is_starting_price',COALESCE(physical.price_is_starting_snapshot,false),
    'created_at',NULL,'source_kind','ORIGINAL_ITEM_SNAPSHOT','original_item_snapshot',
      to_jsonb(physical)-array_remove(ARRAY[CASE WHEN physical.payment_timing_snapshot IS NULL THEN 'payment_timing_snapshot' END,
        CASE WHEN physical.method_price_rate_percent_snapshot IS NULL THEN 'method_price_rate_percent_snapshot' END],NULL),
    'addition_id',NULL,
    'payment_timing_snapshot',physical.payment_timing_snapshot,
    'method_price_rate_percent',NULL);
END $$;

-- The proof edition permits only native local intake and cash. There is no user/provider authority to refer to.
ALTER TABLE laundry_intakes ADD CONSTRAINT offline_intake_local_only CHECK (
  source IN ('WALK_IN', 'PHONE') AND source_order_id IS NULL AND source_order_no IS NULL AND
  outbound_handoff_method IN ('UNDECIDED', 'STORE_PICKUP') AND delivery_plan_snapshot IS NULL
  AND sync_state = 'LOCAL_ONLY' AND created_by IS NULL AND updated_by IS NULL);
ALTER TABLE customers ADD CONSTRAINT offline_customer_local_only CHECK (orderhub_customer_id IS NULL);
ALTER TABLE status_events ADD CONSTRAINT offline_status_local_actor CHECK (actor_user_id IS NULL);
ALTER TABLE tag_assignments ADD CONSTRAINT offline_tags_local_actor CHECK (assigned_by IS NULL AND released_by IS NULL);
ALTER TABLE native_payment_headers ADD CONSTRAINT offline_payment_local_cash_header CHECK (
  actor_role = 'LOCAL_API' AND operation_kind = 'PAYMENT' AND original_payment_id IS NULL AND source_reflection_hold_id IS NULL
  AND external_action_confirmed IS TRUE
  AND operation_key !~ '^(payment-execution|payment:|ohpg:|counter-hold-resolution:)');
ALTER TABLE native_payment_tenders ADD CONSTRAINT offline_payment_cash_tender CHECK (method = 'CASH' AND original_tender_id IS NULL);
ALTER TABLE native_completion_corrections ADD CONSTRAINT offline_completion_corrections_unavailable CHECK (false);
ALTER TABLE native_payment_reflection_holds ADD CONSTRAINT offline_provider_hold_unavailable CHECK (false);
ALTER TABLE native_payment_reflection_hold_resolutions ADD CONSTRAINT offline_provider_resolution_unavailable CHECK (false);
ALTER TABLE native_payment_reflection_hold_tenders ADD CONSTRAINT offline_provider_tender_unavailable CHECK (false);

CREATE TABLE offline_ledger_identity (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  store_id uuid NOT NULL UNIQUE REFERENCES stores(id),
  schema_sha256 text NOT NULL CHECK (schema_sha256 ~ '^[0-9a-f]{64}$')
);
