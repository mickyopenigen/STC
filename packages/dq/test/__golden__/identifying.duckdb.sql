-- exp_charge_instalment_range
SELECT * FROM "instalments"."charge" WHERE ("charged_instalment" >= 1) IS FALSE;

-- exp_charge_primary_key
SELECT * FROM "instalments"."charge" WHERE "charged_loan" IS NOT NULL AND "charged_instalment" IS NOT NULL AND "charge_no" IS NOT NULL QUALIFY count(*) OVER (PARTITION BY "charged_loan", "charged_instalment", "charge_no") > 1;

-- exp_instalment_no_range
SELECT * FROM "instalments"."instalment" WHERE ("instalment_no" >= 1) IS FALSE;

-- exp_instalment_primary_key
SELECT * FROM "instalments"."instalment" WHERE "loan_no" IS NOT NULL AND "instalment_no" IS NOT NULL QUALIFY count(*) OVER (PARTITION BY "loan_no", "instalment_no") > 1;

-- exp_loan_primary_key
SELECT * FROM "instalments"."loan" WHERE "loan_no" IS NOT NULL QUALIFY count(*) OVER (PARTITION BY "loan_no") > 1;

-- exp_waiver_primary_key
SELECT * FROM "instalments"."waiver" WHERE "waiver_id" IS NOT NULL QUALIFY count(*) OVER (PARTITION BY "waiver_id") > 1;

-- exp_charge_waiver_referential
SELECT c.* FROM "instalments"."waiver" AS c WHERE (c."charged_loan" IS NOT NULL AND c."charged_instalment" IS NOT NULL AND c."charge_no" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "instalments"."charge" AS p WHERE p."charged_loan" = c."charged_loan" AND p."charged_instalment" = c."charged_instalment" AND p."charge_no" = c."charge_no"));

-- exp_instalment_charge_referential
SELECT c.* FROM "instalments"."charge" AS c WHERE (c."charged_loan" IS NOT NULL AND c."charged_instalment" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "instalments"."instalment" AS p WHERE p."loan_no" = c."charged_loan" AND p."instalment_no" = c."charged_instalment"));

-- exp_loan_instalment_referential
SELECT c.* FROM "instalments"."instalment" AS c WHERE (c."loan_no" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "instalments"."loan" AS p WHERE p."loan_no" = c."loan_no"));
