## `customer.model.json` (Customer)

Logical: 5 added, 7 changed, 1 moved, 1 reordered · physical: 5 added, 1 removed, 5 changed, 1 reordered

### Model

#### Model details

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| model | changed | `/model/description` | `"Fictional retail-lending customer domain."` | `"Fictional retail-lending customer domain, v2."` |
| settings | changed | `/settings/namingStandard/maxLength` | `64` | `128` |

### Value lists

#### value list **Branch type** (`vvl_branch_type`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| value list **Branch type** (`vvl_branch_type`) | added |  |  |  |
| value `RETAIL` (Retail) | added |  |  |  |

#### value list **Customer status** (`vvl_customer_status`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| value `DORMANT` (Dormant) | added |  |  |  |
| value `PROSPECT` (Prospect) | changed | `/effectiveTo` | (none) | `"2026-06-01"` |
|  |  | `/status` | (none) | `"deprecated"` |

### Objects

#### object **Postal address** (`obj_address`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| object **Postal address** (`obj_address`) | changed | `/name` | `"Address"` | `"Postal address"` |

#### object **Branch** (`obj_branch`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| object **Branch** (`obj_branch`) | added |  |  |  |
| attribute **Branch code** (`att_branch_code`) | added |  |  |  |

#### object **Customer** (`obj_customer`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| order | reordered | `/attributes` | **Customer id** (`att_customer_id`), **Status** (`att_status`), **Birth date** (`att_birth_date`), **Closed date** (`att_closed_date`), **Credit limit** (`att_credit_limit`) | **Customer id** (`att_customer_id`), **Birth date** (`att_birth_date`), **Status** (`att_status`), **Closed date** (`att_closed_date`), **Credit limit** (`att_credit_limit`) |
| attribute **Country** (`att_country`) | moved here | `from` | **Postal address** (`obj_address`) | **Customer** (`obj_customer`) |
| attribute **Credit limit** (`att_credit_limit`) | changed | `/precision` | `18` | `20` |
| attribute **Customer id** (`att_customer_id`) | changed | `/businessName` | `"Customer number"` | (none) |

### Relationships

#### relationship **resides at** (`rel_customer_address`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| relationship **resides at** (`rel_customer_address`) | changed | `/name` | `"lives at"` | `"resides at"` |

### Physical (generated)

_Generated from the logical model; review the changes above first._

#### table **postal\_address** (`tbl_address`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| table **postal\_address** (`tbl_address`) | changed | `/name` | `"address"` | `"postal_address"` |
| column **country** (`col_address__country`) | removed |  |  |  |
| column **postal\_address\_sk** (`col_address__surrogate_key`) | changed | `/name` | `"address_sk"` | `"postal_address_sk"` |

#### table **branch** (`tbl_branch`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| table **branch** (`tbl_branch`) | added |  |  |  |
| column **load\_ts** (`col_branch__audit_load_ts`) | added |  |  |  |
| column **branch\_code** (`col_branch__branch_code`) | added |  |  |  |
| column **branch\_sk** (`col_branch__surrogate_key`) | added |  |  |  |

#### table **cust** (`tbl_customer`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| order | reordered | `/columns` | **cust\_sk** (`col_customer__surrogate_key`), **cust\_no** (`col_customer__customer_id`), **status** (`col_customer__status`), **birth\_date** (`col_customer__birth_date`), **closed\_date** (`col_customer__closed_date`), **credit\_limit** (`col_customer__credit_limit`), **valid\_from** (`col_customer__valid_from`), **valid\_to** (`col_customer__valid_to`), **is\_current** (`col_customer__is_current`), **load\_ts** (`col_customer__audit_load_ts`) | **cust\_sk** (`col_customer__surrogate_key`), **cust\_no** (`col_customer__customer_id`), **birth\_date** (`col_customer__birth_date`), **status** (`col_customer__status`), **closed\_date** (`col_customer__closed_date`), **credit\_limit** (`col_customer__credit_limit`), **valid\_from** (`col_customer__valid_from`), **valid\_to** (`col_customer__valid_to`), **is\_current** (`col_customer__is_current`), **load\_ts** (`col_customer__audit_load_ts`) |
| column **country** (`col_customer__country`) | added |  |  |  |
| column **credit\_limit** (`col_customer__credit_limit`) | changed | `/physicalType` | `"DECIMAL(18,2)"` | `"DECIMAL(20,2)"` |

#### table **resides\_at** (`tbl_customer_address`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| table **resides\_at** (`tbl_customer_address`) | changed | `/name` | `"lives_at"` | `"resides_at"` |
| column **postal\_address\_sk** (`col_customer_address__address_sk`) | changed | `/name` | `"address_sk"` | `"postal_address_sk"` |
