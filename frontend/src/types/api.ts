export type UserRole = "SUPER_ADMIN" | "DIRECTOR" | "MANAGER" | "OPERATOR";
export type AttributeTargetType = "PRODUCT" | "TX_INBOUND" | "TX_OUTBOUND";
export type FieldType = "TEXT" | "NUMBER" | "SELECT" | "DATE" | "BOOLEAN";
export type TransactionType = "INBOUND" | "OUTBOUND" | "ADJUSTMENT";

export interface Store {
  id: string;
  name: string;
  code?: string | null;
  store_type?: "SSP_RAW" | "INTERMEDIATE_WAREHOUSE" | "PRODUCTION" | "FGS_WAREHOUSE" | "OTHER";
  address?: string | null;
  is_active: boolean;
  created_at: string;
}

export interface Supplier {
  id: string;
  name: string;
  code?: string | null;
  contact_person?: string | null;
  phone?: string | null;
  address?: string | null;
  notes?: string | null;
  is_active: boolean;
  created_at: string;
}

export interface EmployeeOption {
  id: string;
  full_name: string;
  role: UserRole;
  shift_name?: string | null;
}

export interface ConfiguredAttribute {
  id: string;
  key: string;
  label: string;
  field_type: "TEXT" | "NUMBER" | "DATE" | "SELECT";
  options?: string[];
  applies_to: "INBOUND" | "OUTBOUND" | "BOTH" | "PRODUCT";
  is_required?: boolean;
  default_value?: unknown;
}

export interface UserSummary {
  id: string;
  username: string;
  full_name: string;
  role: UserRole;
  shift_name: string | null;
  store_id?: string | null;
  store_name?: string | null;
  store_ids?: string[];
  stores?: Store[];
  permissions?: Record<string, boolean>;
  is_active: boolean;
}

export interface UserRead extends UserSummary {
  store_id: string | null;
  store?: Store | null;
  created_by: string | null;
  created_at: string;
}

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  user: UserSummary;
}

export interface UnitOfMeasure {
  id: string;
  code: string;
  name: string;
  plural_name: string | null;
  is_active: boolean;
}

export interface DictionaryItem {
  value: string;
  label: string;
  is_active: boolean;
}

export interface CustomDictionary {
  id: string;
  name: string;
  slug: string;
  items: DictionaryItem[];
  is_active: boolean;
  created_at: string;
}

export interface AttributeDefinition {
  id: string;
  target_type: AttributeTargetType;
  key: string;
  label: string;
  field_type: FieldType;
  dictionary_id: string | null;
  default_value: unknown;
  is_required: boolean;
  sort_order: number;
  is_active: boolean;
  dictionary: CustomDictionary | null;
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  is_active: boolean;
}

export interface AllowedUnit {
  unit_id: string;
  multiplier_to_base: string;
  unit: UnitOfMeasure;
}

export interface Product {
  id: string;
  barcode: string;
  name: string;
  sku: string;
  category_id: string | null;
  base_unit_id: string;
  secondary_unit_id: string | null;
  conversion_factor: string | null;
  current_stock_base: string;
  secondary_stock_calculated: string | null;
  stock_display: string;
  allow_negative_stock: boolean;
  enabled_attribute_ids: string[];
  configured_attributes?: ConfiguredAttribute[];
  custom_attributes: Record<string, unknown>;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  category: Category | null;
  base_unit: UnitOfMeasure;
  secondary_unit: UnitOfMeasure | null;
  allowed_units: AllowedUnit[];
}

export interface InventoryTransaction {
  id: string;
  tx_type: TransactionType;
  product_id: string;
  quantity_entered: string | number;
  unit_id: string;
  quantity_base_calculated: string | number;
  stock_before_base: string | number;
  stock_after_base: string | number;
  balance_before_store: number;
  balance_after_store: number;
  performed_by_user_id: string;
  store_id?: string | null;
  counterparty_name: string;
  performed_at: string;
  custom_attributes: Record<string, unknown>;
  notes: string | null;
  created_at: string;
  product: {
    id: string;
    barcode: string;
    name: string;
    sku: string;
    base_unit: UnitOfMeasure;
    secondary_unit: UnitOfMeasure | null;
    conversion_factor: string | null;
  };
  unit: UnitOfMeasure;
  performed_by: {
    id: string;
    username: string;
    full_name: string;
    role: UserRole;
    shift_name: string | null;
  };
  store?: Store | null;
}

export interface AuditLog {
  id: string;
  user_id: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  payload: Record<string, unknown>;
  ip_address: string | null;
  created_at: string;
  user: {
    id: string;
    username: string;
    full_name: string;
    role: UserRole;
  } | null;
}

export interface AnalyticsSummary {
  total_active_products: number;
  zero_stock_products: number;
  inbound_today_count: number;
  outbound_today_count: number;
  transactions_last_24h: number;
  server_time_dushanbe: string;
}

export interface StoreStockBreakdown {
  store_id: string;
  store_name: string;
  store_code: string;
  store_address: string | null;
  stock_base: number;
  stock_secondary: number | null;
  stock_display: string;
  operations_count: number;
  last_operation_at: string | null;
}

export interface StoreMovementRow {
  id: string;
  store_id: string | null;
  store_name: string;
  store_code: string | null;
  product_id: string;
  barcode: string;
  product_name: string;
  tx_type: "INBOUND" | "OUTBOUND" | "ADJUSTMENT" | "INITIAL_STOCK";
  counterparty_name: string;
  quantity_entered: number;
  unit_name: string;
  balance_before_store?: number;
  balance_after_store?: number;
  current_store_stock: number;
  base_unit_name: string;
  performed_at: string;
  performed_by_name: string;
  performed_by_role: UserRole;
  custom_attributes: Record<string, unknown>;
  notes: string | null;
}

export interface StoreProductItem {
  product_id: string;
  barcode: string;
  name: string;
  sku: string;
  category_name: string;
  base_unit_name: string;
  current_store_stock: number;
  configured_attributes?: ConfiguredAttribute[];
  last_operation_at?: string | null;
  operations_count: number;
  passports_count?: number;
  by_state?: Record<string, number>;
  passports?: PassportRead[];
}

export interface StoreInventorySummary {
  id: string;
  name: string;
  code?: string | null;
  address?: string | null;
  store_type?: string;
  is_active: boolean;
  products_count: number;
  total_stock: number;
  passports_count?: number;
  in_transit_incoming_count?: number;
  products: StoreProductItem[];
}

export interface ProductMovementSummary {
  product_id: string;
  product_name: string;
  barcode: string;
  sku: string;
  unit_name: string;
  total_inbound: number;
  total_outbound: number;
  total_stock_all_stores: number;
  transactions_count: number;
  transactions: InventoryTransaction[];
}

// =========================================================================
// MES / WMS Cell Passports (LPN) & EPCIS Event Ledger
// =========================================================================

export type PassportStatus =
  | "IN_STOCK"
  | "IN_TRANSIT"
  | "IN_PRODUCTION"
  | "DEPLETED"
  | "PROCESSED"
  | "SHIPPED";

export type PassportEventType =
  | "INITIAL_RECEIPT"
  | "SPLIT_OUT"
  | "DISPATCH"
  | "ACCEPT_RECEIPT"
  | "PROCESSING_CONSUME"
  | "PROCESSING_PRODUCE"
  | "SHIPMENT";

export interface PassportEventRead {
  id: string;
  passport_id: string;
  dispatch_group_id?: string | null;
  event_type: PassportEventType | string;
  state_snapshot: string;
  product_type_snapshot: string;
  product_name_snapshot: string;
  barcode_qr_snapshot: string;
  qty_snapshot: number;
  qty_delta: number;
  batch_number_snapshot: string;
  production_date_snapshot: string;
  storage_responsible_snapshot: string;
  registered_at: string;
  operator_id?: string | null;
  operator_name_snapshot: string;
  to_location_name: string;
  to_store_id?: string | null;
  from_location_name: string;
  from_store_id?: string | null;
  balance_before_store: number;
  balance_after_store: number;
  fifo_bypassed?: boolean;
  recommended_passport_code?: string | null;
  state_changed_from?: string | null;
  notes?: string | null;
  custom_attributes: Record<string, unknown>;
}

export interface EarlierPassportBrief {
  id: string;
  passport_code: string;
  production_date: string;
  current_qty: number;
  current_state: string;
  arrived_at_store_at?: string | null;
}

export interface PriorityHintRead {
  is_recommended_first: boolean;
  earlier_passport?: EarlierPassportBrief | null;
}

export interface ProcessingActRead {
  id: string;
  act_code: string;
  source_passport_id: string;
  source_passport_code?: string | null;
  source_product_name?: string | null;
  store_id: string;
  store_name?: string | null;
  target_store_id: string;
  target_store_name?: string | null;
  performed_by_id: string;
  performed_by_name?: string | null;
  performed_at: string;
  input_qty: number;
  output_qty: number;
  loss_qty: number;
  loss_percent: number;
  loss_reason?: string | null;
  notes?: string | null;
  created_at: string;
}

export interface DispatchGroupBrief {
  id: string;
  group_code: string;
  from_store_id: string;
  from_store_name: string;
  to_store_id: string;
  to_store_name: string;
  sent_by_name: string;
  status: string;
  comment?: string | null;
  created_at: string;
  total_items: number;
  pending_items: number;
}

export interface PassportRead {
  id: string;
  passport_code: string;
  lineage_path: string;
  qr_payload: string;
  root_passport_id?: string | null;
  parent_passport_id?: string | null;
  parent_passport_code?: string | null;
  processing_act_id?: string | null;
  dispatch_group_id?: string | null;
  dispatch_group?: DispatchGroupBrief | null;
  child_seq: number;
  product_id: string;
  product_name: string;
  product_barcode: string;
  product_sku: string;
  unit_name: string;
  batch_number: string;
  production_date: string;
  current_state: string;
  current_product_type: string;
  initial_qty: number;
  current_qty: number;
  current_store_id: string;
  current_store_name: string;
  current_store_type: string;
  pending_target_store_id?: string | null;
  pending_target_store_name?: string | null;
  current_storage_responsible: string;
  status: PassportStatus;
  custom_attributes: Record<string, unknown>;
  created_by_operator_id?: string | null;
  created_by_operator_name?: string | null;
  arrived_at_store_at?: string | null;
  is_recommended_first?: boolean;
  priority_hint?: PriorityHintRead | null;
  created_at: string;
  updated_at: string;
  events: PassportEventRead[];
  processing_act?: ProcessingActRead | null;
}

export interface PassportDispatchResult {
  parent_passport?: PassportRead | null;
  dispatched_passport: PassportRead;
  split_occurred: boolean;
  remaining_qty_in_parent?: number | null;
}

export interface ConsumedBatchBrief {
  passport_id: string;
  passport_code: string;
  taken_qty: number;
  remaining_qty: number;
  status: string;
}

export interface DispatchByProductResult {
  dispatched_passport: PassportRead;
  source_batches: ConsumedBatchBrief[];
  balance_before_store: number;
  balance_after_store: number;
  split_occurred: boolean;
}

export interface DispatchGroupResult {
  dispatch_group?: DispatchGroupBrief | null;
  dispatched_passports: PassportRead[];
  total_items: number;
  total_qty: number;
}

export interface DispatchGroupAcceptResult {
  dispatch_group: DispatchGroupBrief;
  accepted_passports: PassportRead[];
  accepted_count: number;
}

export interface InitialReceiptBatchResult {
  received_passports: PassportRead[];
  total_items: number;
}

export interface AcceptReceiptBatchResult {
  accepted_passports: PassportRead[];
  accepted_count: number;
}

export interface BatchNumberCheckResult {
  exists: boolean;
  batch_number: string;
  exact_matches_count: number;
  active_matches_count: number;
  stores: string[];
  products: string[];
  latest_production_date?: string | null;
}

export interface WaybillStoreBrief {
  store_id: string;
  store_name: string;
  store_type: string;
  active_count: number;
}

export interface WaybillPassportRead {
  batch_number: string;
  qr_payload: string;
  total_passports: number;
  active_passports: number;
  in_transit_passports: number;
  totals_by_unit: Record<string, number>;
  stores: WaybillStoreBrief[];
  suppliers: string[];
  states: string[];
  responsibles: string[];
  production_dates: string[];
  passports: PassportRead[];
  events: PassportEventRead[];
}

export interface PassportGenealogyNode {
  id: string;
  passport_code: string;
  lineage_path: string;
  qr_payload: string;
  product_name: string;
  unit_name: string;
  initial_qty: number;
  current_qty: number;
  current_state: string;
  current_product_type: string;
  current_store_name: string;
  current_store_type: string;
  status: PassportStatus;
  processing_act?: ProcessingActRead | null;
  children: PassportGenealogyNode[];
}

export interface PassportGenealogyTree {
  current: PassportRead;
  processing_act?: ProcessingActRead | null;
  acts?: ProcessingActRead[];
  tree_root?: PassportGenealogyNode | null;
  ancestors: PassportRead[];
  descendants: PassportRead[];
}

export interface PassportProcessResult {
  act: ProcessingActRead;
  act_id: string;
  processing_act_id: string;
  act_code: string;
  input_qty: number;
  output_qty: number;
  loss_qty: number;
  loss_percent: number;
  loss_reason?: string | null;
  source_passport: PassportRead;
  child_passports: PassportRead[];
  created_passports: PassportRead[];
}

export interface StorePassportAggregatedProduct {
  product_id: string;
  product_name: string;
  barcode: string;
  sku: string;
  unit_name: string;
  total_qty: number;
  passports_count: number;
  by_state: Record<string, number>;
  by_product_type: Record<string, number>;
  passports: PassportRead[];
}

export interface StorePassportInventorySummary {
  store_id: string;
  store_name: string;
  store_code?: string | null;
  store_type: string;
  total_stock: number;
  products_count: number;
  passports_count: number;
  in_transit_incoming_count: number;
  products: StorePassportAggregatedProduct[];
}

