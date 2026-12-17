-- exp_balance_not_null (notNull)
SELECT * FROM "lending"."facility" WHERE "balance" IS NULL;

-- exp_notional_when_swap (notNull)
SELECT * FROM "lending"."facility" WHERE ("facility_type" = 'SWAP') IS TRUE AND "notional" IS NULL;

-- exp_type_in_vvl (inVvl)
SELECT * FROM "lending"."facility" WHERE ("facility_type" IN ('TERM_LOAN', 'SWAP')) IS FALSE;

-- exp_balance_range (range)
SELECT * FROM "lending"."facility" WHERE ("balance" >= 0 AND "balance" <= 1000000) IS FALSE;

-- exp_maturity_after_2000 (range)
SELECT * FROM "lending"."facility" WHERE ("maturity_date" >= '2000-01-01') IS FALSE;

-- exp_account_number_format (format)
SELECT * FROM "lending"."account" WHERE (regexp_full_match(CAST("account_number" AS VARCHAR), 'AC[0-9]{6}')) IS FALSE;

-- exp_reference_unique (unique)
SELECT * FROM "lending"."facility" WHERE "reference" IS NOT NULL QUALIFY count(*) OVER (PARTITION BY "reference") > 1;

-- exp_facility_key (unique)
SELECT * FROM "lending"."facility" WHERE "facility_id" IS NOT NULL AND "facility_type" IS NOT NULL QUALIFY count(*) OVER (PARTITION BY "facility_id", "facility_type") > 1;

-- exp_matures_after_start (rowRule)
SELECT * FROM "lending"."facility" WHERE ("maturity_date" > "start_date") IS FALSE;

-- exp_term_loans_mature (rowRule)
SELECT * FROM "lending"."facility" WHERE ((NOT ("facility_type" IN ('TERM_LOAN'))) OR ((NOT ("maturity_date" IS NULL)) AND ("maturity_date" <= '2060-12-31'))) IS FALSE;

-- exp_facilities_referential (referential)
SELECT c.* FROM "lending"."facility" AS c WHERE (c."account_number" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "lending"."account" AS p WHERE p."account_number" = c."account_number"));

-- exp_borrower_accounts_referential (referential)
SELECT c.* FROM "lending"."borrower_accounts" AS c WHERE ((c."borrower_sk" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "lending"."borrower" AS p WHERE p."borrower_sk" = c."borrower_sk")) OR (c."account_number" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "lending"."account" AS p WHERE p."account_number" = c."account_number")));

-- exp_facility_count (rowCount)
SELECT count(*) AS row_count FROM "lending"."facility" HAVING NOT (count(*) >= 1 AND count(*) <= 100000);

-- exp_open_swap_count (rowCount)
SELECT count(*) AS row_count FROM "lending"."facility" WHERE ("maturity_date" IS NULL) IS TRUE HAVING NOT (count(*) >= 1);

-- exp_balance_by_type (aggregate)
SELECT "facility_type", sum("balance") AS value FROM "lending"."facility" WHERE ("balance" > 0) IS TRUE GROUP BY "facility_type" HAVING (sum("balance") <= 1000000000) IS NOT TRUE;

-- exp_some_facilities (aggregate)
SELECT count(*) AS value FROM "lending"."facility" HAVING (count(*) >= 1) IS NOT TRUE;

-- exp_distinct_references (aggregate)
SELECT count(DISTINCT "reference") AS value FROM "lending"."facility" HAVING (count(DISTINCT "reference") > 10) IS NOT TRUE;

-- exp_borrower_no_overlap (noOverlap)
SELECT * FROM "lending"."borrower" QUALIFY max(coalesce("valid_to", CAST('infinity' AS TIMESTAMP))) OVER (PARTITION BY "borrower_number" ORDER BY "valid_from", "valid_to" ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) > "valid_from";

-- exp_borrower_no_gaps (noGaps)
SELECT * FROM "lending"."borrower" QUALIFY lead("valid_from") OVER (PARTITION BY "borrower_number" ORDER BY "valid_from") > "valid_to";
