-- exp_account_number_not_null
SELECT * FROM "product"."account" WHERE "account_number" IS NULL;

-- exp_opened_on_not_null
SELECT * FROM "product"."account" WHERE "opened_on" IS NULL;

-- exp_currency_not_null
SELECT * FROM "product"."account" WHERE "currency" IS NULL;

-- exp_currency_in_vvl
SELECT * FROM "product"."account" WHERE ("currency" IN ('EUR', 'GBP', 'USD')) IS FALSE;

-- exp_account_primary_key
SELECT * FROM "product"."account" WHERE "account_number" IS NOT NULL QUALIFY count(*) OVER (PARTITION BY "account_number") > 1;

-- exp_loan_id_not_null
SELECT * FROM "product"."loan" WHERE "loan_id" IS NULL;

-- exp_product_type_not_null
SELECT * FROM "product"."loan" WHERE "product_type" IS NULL;

-- exp_product_type_in_vvl
SELECT * FROM "product"."loan" WHERE ("product_type" IN ('PERSONAL_LOAN', 'MORTGAGE', 'CAR_LOAN', 'OVERDRAFT')) IS FALSE;

-- exp_principal_not_null
SELECT * FROM "product"."loan" WHERE "principal" IS NULL;

-- exp_loan_primary_key
SELECT * FROM "product"."loan" WHERE "loan_id" IS NOT NULL QUALIFY count(*) OVER (PARTITION BY "loan_id") > 1;

-- exp_account_loans_referential
SELECT c.* FROM "product"."loan" AS c WHERE (c."account_number" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "product"."account" AS p WHERE p."account_number" = c."account_number"));

-- exp_address_id_not_null
SELECT * FROM "customer"."address" WHERE "address_id" IS NULL;

-- exp_line_1_not_null
SELECT * FROM "customer"."address" WHERE "line_1" IS NULL;

-- exp_country_in_vvl
SELECT * FROM "customer"."address" WHERE ("country" IN ('DE', 'GB', 'IE', 'NL')) IS FALSE;

-- exp_address_primary_key
SELECT * FROM "customer"."address" WHERE "address_id" IS NOT NULL QUALIFY count(*) OVER (PARTITION BY "address_id") > 1;

-- exp_customer_number_not_null
SELECT * FROM "customer"."customer" WHERE "customer_number" IS NULL;

-- exp_full_name_not_null
SELECT * FROM "customer"."customer" WHERE "full_name" IS NULL;

-- exp_customer_no_overlap
SELECT * FROM "customer"."customer" QUALIFY max(coalesce("valid_to", CAST('infinity' AS TIMESTAMP))) OVER (PARTITION BY "customer_number" ORDER BY "valid_from", "valid_to" ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) > "valid_from";

-- exp_customer_no_gaps
SELECT * FROM "customer"."customer" QUALIFY lead("valid_from") OVER (PARTITION BY "customer_number" ORDER BY "valid_from") > "valid_to";

-- exp_customer_address_referential
SELECT c.* FROM "customer"."customer_address" AS c WHERE ((c."customer_sk" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "customer"."customer" AS p WHERE p."customer_sk" = c."customer_sk")) OR (c."address_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "customer"."address" AS p WHERE p."address_id" = c."address_id")));

-- exp_holds_referential
SELECT c.* FROM "customer"."holds" AS c WHERE ((c."customer_sk" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "customer"."customer" AS p WHERE p."customer_sk" = c."customer_sk")) OR (c."account_number" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "product"."account" AS p WHERE p."account_number" = c."account_number")));
