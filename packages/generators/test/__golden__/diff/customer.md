## `customer.model.json` (Customer)

Logical: 5 added, 7 changed, 1 moved, 1 reordered · layout: 2 change(s), collapsed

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

<details>
<summary>Layout: 2 change(s)</summary>

_Diagram positions only._

#### diagram **Main** (`dgm_main`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| node **Branch** (`obj_branch`) | added |  |  |  |
| node **Customer** (`obj_customer`) | changed | `/x` | `0` | `40` |

</details>
