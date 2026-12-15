-- Hand-written Databricks DDL for the fictional retail lender: the variants import has to cope with.
USE CATALOG lending;

CREATE TABLE IF NOT EXISTS lending.servicing.branch (
  branch_code STRING NOT NULL COMMENT 'Short code, e.g. "NTH-01".',
  branch_name VARCHAR(80) NOT NULL,
  opened_at TIMESTAMP_NTZ,
  PRIMARY KEY (branch_code)
) USING DELTA COMMENT 'A branch of the fictional lender.';

/* Multi-line comment; the FK below points at the branch primary key. */
CREATE OR REPLACE TABLE lending.servicing.repayment (
  repayment_id BIGINT NOT NULL,
  loan_ref STRING NOT NULL,
  branch STRING NOT NULL,
  amount DECIMAL(18, 2) NOT NULL,
  fx_rate DOUBLE,
  channel STRING,
  tags ARRAY<STRING>,
  paid_on DATE NOT NULL DEFAULT current_date(),
  CONSTRAINT repayment_pk PRIMARY KEY (repayment_id),
  CONSTRAINT repayment_branch_fk FOREIGN KEY (branch) REFERENCES lending.servicing.branch (branch_code) NOT ENFORCED,
  CONSTRAINT repayment_loan_fk FOREIGN KEY (loan_ref) REFERENCES lending.product.loan (loan_id)
)
USING DELTA
PARTITIONED BY (paid_on)
LOCATION 's3://example-bucket/repayment'
TBLPROPERTIES (delta.appendOnly = true, 'quality' = 'silver');

ALTER TABLE lending.servicing.repayment ADD CONSTRAINT repayment_channel_ck CHECK (channel IN ('BRANCH', 'ONLINE', 'DIRECT_DEBIT'));
ALTER TABLE lending.servicing.repayment ADD CONSTRAINT repayment_amount_ck CHECK (amount > 0);

CREATE TABLE lending.servicing.repayment_line (
  repayment_id BIGINT NOT NULL,
  line_no INT NOT NULL,
  CONSTRAINT repayment_line_pk PRIMARY KEY (repayment_id, line_no),
  CONSTRAINT repayment_line_fk FOREIGN KEY (repayment_id) REFERENCES lending.servicing.repayment (repayment_id)
);

CREATE TABLE lending.servicing.branch_partner (
  branch_code STRING NOT NULL,
  partner_branch STRING NOT NULL,
  CONSTRAINT branch_partner_pk PRIMARY KEY (branch_code, partner_branch),
  CONSTRAINT branch_partner_a_fk FOREIGN KEY (branch_code) REFERENCES lending.servicing.branch,
  CONSTRAINT branch_partner_b_fk FOREIGN KEY (partner_branch) REFERENCES lending.servicing.branch (branch_code)
) COMMENT 'Branches that cover for each other.';

CREATE VIEW lending.servicing.recent_repayment COMMENT 'Last 30 days.' AS
SELECT * FROM lending.servicing.repayment WHERE paid_on >= date_sub(current_date(), 30);

GRANT SELECT ON TABLE lending.servicing.branch TO `analysts`;
