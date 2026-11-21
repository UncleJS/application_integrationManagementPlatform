-- SPDX-License-Identifier: CC-BY-NC-SA-4.0
-- Copyright (C) 2026 Jaco Steyn
-- IMP initial schema (MariaDB 11.x). Archive-only lifecycle; every UTC datetime
-- column name ends in `_UTC`; uniqueness-among-active is enforced via STORED
-- generated columns (MariaDB has no partial unique indexes).

SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION';
SET SESSION time_zone = '+00:00';

-- ─────────────────────────── Identity & access ───────────────────────────────
CREATE TABLE app_user (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  email           VARCHAR(255) NOT NULL,
  display_name    VARCHAR(255) NOT NULL,
  password_hash   VARCHAR(255) NOT NULL,
  role            ENUM('admin','editor','viewer') NOT NULL DEFAULT 'viewer',
  last_login_at_UTC  DATETIME(6) NULL,
  redacted_at_UTC    DATETIME(6) NULL,
  created_at_UTC     DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC     DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC    DATETIME(6) NULL,
  email_active VARCHAR(255) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN email ELSE NULL END) STORED,
  UNIQUE KEY uk_app_user_email_active (email_active)
) ENGINE=InnoDB;

CREATE TABLE app_session (
  id              CHAR(64) PRIMARY KEY,                  -- random token (hex)
  user_id         BIGINT UNSIGNED NOT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at_UTC  DATETIME(6) NOT NULL,
  revoked_at_UTC  DATETIME(6) NULL,
  FOREIGN KEY (user_id) REFERENCES app_user(id),
  INDEX idx_app_session_user (user_id)
) ENGINE=InnoDB;

-- ─────────────────────────── ID sequence (per project, per entity_type) ──────
CREATE TABLE id_sequence (
  project_id      BIGINT UNSIGNED NOT NULL,             -- 0 = global (used for PROJ-NN)
  entity_type     VARCHAR(64) NOT NULL,                 -- 'project','system','endpoint',...
  next_value      INT UNSIGNED NOT NULL DEFAULT 1,
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (project_id, entity_type)
) ENGINE=InnoDB;

INSERT INTO id_sequence (project_id, entity_type, next_value) VALUES (0, 'project', 1);

-- ─────────────────────────── Project ────────────────────────────────────────
CREATE TABLE project (
  id                 BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  stable_id          VARCHAR(32) NOT NULL,              -- PROJ-01
  name               VARCHAR(255) NOT NULL,
  status             ENUM('draft','in_review','approved') NOT NULL DEFAULT 'draft',
  problem_statement  TEXT NULL,
  desired_outcome    TEXT NULL,
  scope              TEXT NULL,
  out_of_scope       TEXT NULL,
  created_at_UTC     DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC     DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC    DATETIME(6) NULL,
  name_active        VARCHAR(255) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN name ELSE NULL END) STORED,
  stable_id_active   VARCHAR(32) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN stable_id ELSE NULL END) STORED,
  UNIQUE KEY uk_project_name_active (name_active),
  UNIQUE KEY uk_project_stable_id_active (stable_id_active)
) ENGINE=InnoDB;

-- ─────────────────────────── Environment (per project) ──────────────────────
CREATE TABLE environment (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  code            VARCHAR(16) NOT NULL,                  -- DEV / TEST / STG / PROD
  name            VARCHAR(64) NOT NULL,
  ordinal         SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  code_active     VARCHAR(16) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN code ELSE NULL END) STORED,
  UNIQUE KEY uk_environment_code_active (project_id, code_active),
  FOREIGN KEY (project_id) REFERENCES project(id),
  INDEX idx_environment_project (project_id)
) ENGINE=InnoDB;

-- ─────────────────────────── Person ─────────────────────────────────────────
CREATE TABLE person (
  id                 BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id         BIGINT UNSIGNED NOT NULL,
  full_name          VARCHAR(255) NOT NULL,
  email              VARCHAR(255) NULL,
  phone              VARCHAR(64) NULL,
  channel            VARCHAR(255) NULL,                  -- slack/teams/etc.
  org                VARCHAR(255) NULL,
  department         VARCHAR(255) NULL,
  notes              TEXT NULL,                          -- their area of knowledge / ownership
  redacted_at_UTC    DATETIME(6) NULL,
  created_at_UTC     DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC     DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC    DATETIME(6) NULL,
  FOREIGN KEY (project_id) REFERENCES project(id),
  INDEX idx_person_project (project_id)
) ENGINE=InnoDB;

CREATE TABLE project_person (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  person_id       BIGINT UNSIGNED NOT NULL,
  role            VARCHAR(64) NOT NULL,                  -- sponsor, delivery_manager, BA, etc.
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  role_active     VARCHAR(64) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN role ELSE NULL END) STORED,
  UNIQUE KEY uk_project_person_role_active (project_id, person_id, role_active),
  FOREIGN KEY (project_id) REFERENCES project(id),
  FOREIGN KEY (person_id) REFERENCES person(id)
) ENGINE=InnoDB;

-- ─────────────────────────── RACI ───────────────────────────────────────────
CREATE TABLE raci_assignment (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  work_item_type  VARCHAR(64) NOT NULL,                  -- 'project','system','connection','flow','mapping','requirement', ...
  work_item_id    BIGINT UNSIGNED NOT NULL,              -- FK into the relevant table (not enforced cross-table)
  role            ENUM('R','A','C','I') NOT NULL,
  person_id       BIGINT UNSIGNED NOT NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  -- "at-most-one Accountable" enforced via stored generated column + unique
  is_accountable_active TINYINT GENERATED ALWAYS AS
    (CASE WHEN role = 'A' AND archived_at_UTC IS NULL THEN 1 ELSE NULL END) STORED,
  UNIQUE KEY uk_raci_accountable_one (work_item_type, work_item_id, is_accountable_active),
  -- one R/C/I per person per work item among active
  person_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN person_id ELSE NULL END) STORED,
  role_person_active VARCHAR(96) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN CONCAT(role,'|',person_id) ELSE NULL END) STORED,
  UNIQUE KEY uk_raci_role_person_active (work_item_type, work_item_id, role_person_active),
  FOREIGN KEY (project_id) REFERENCES project(id),
  FOREIGN KEY (person_id) REFERENCES person(id),
  INDEX idx_raci_work_item (work_item_type, work_item_id)
) ENGINE=InnoDB;

-- ─────────────────────────── System ─────────────────────────────────────────
CREATE TABLE `system` (
  id                  BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id          BIGINT UNSIGNED NOT NULL,
  stable_id           VARCHAR(32) NOT NULL,              -- SYS-A
  name                VARCHAR(255) NOT NULL,
  role                ENUM('source','target','both') NOT NULL DEFAULT 'both',
  vendor              VARCHAR(255) NULL,
  product             VARCHAR(255) NULL,
  version             VARCHAR(64) NULL,
  hosting             ENUM('saas','on_prem','private_cloud','hybrid') NULL,
  auth_method         ENUM('api_key','oauth2','basic','mtls','saml','token','none') NULL,
  base_url            VARCHAR(512) NULL,
  api_doc_url         VARCHAR(512) NULL,
  rate_limit_notes    TEXT NULL,
  sandbox_available   BOOLEAN NOT NULL DEFAULT FALSE,
  sor_for             TEXT NULL,                         -- free text: comma list of entities
  notes               TEXT NULL,
  created_at_UTC      DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC      DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC     DATETIME(6) NULL,
  stable_id_active    VARCHAR(32) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN stable_id ELSE NULL END) STORED,
  UNIQUE KEY uk_system_stable_id_active (project_id, stable_id_active),
  FOREIGN KEY (project_id) REFERENCES project(id),
  INDEX idx_system_project (project_id)
) ENGINE=InnoDB;

CREATE TABLE system_person (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  system_id       BIGINT UNSIGNED NOT NULL,
  person_id       BIGINT UNSIGNED NOT NULL,
  responsibility  VARCHAR(64) NOT NULL,                  -- business_owner, technical_sme, api_contact, vendor_support, security_contact, data_steward
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  responsibility_active VARCHAR(64) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN responsibility ELSE NULL END) STORED,
  UNIQUE KEY uk_system_person_responsibility_active (system_id, person_id, responsibility_active),
  FOREIGN KEY (system_id) REFERENCES `system`(id),
  FOREIGN KEY (person_id) REFERENCES person(id)
) ENGINE=InnoDB;

-- ─────────────────────────── Endpoint ──────────────────────────────────────
CREATE TABLE endpoint (
  id                       BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  system_id                BIGINT UNSIGNED NOT NULL,
  project_id               BIGINT UNSIGNED NOT NULL,
  local_seq                INT UNSIGNED NOT NULL,        -- 1, 2, 3 ...
  -- We denormalize the parent system's stable_id so the dotted full ID (e.g.
  -- 'SYS-A.E1') can be a STORED generated column (MariaDB cannot reference
  -- other tables from a generated column expression).
  system_stable_id         VARCHAR(32) NOT NULL,
  stable_id_dotted         VARCHAR(48) GENERATED ALWAYS AS
    (CONCAT(system_stable_id, '.E', local_seq)) STORED,
  name                     VARCHAR(255) NOT NULL,
  purpose                  TEXT NULL,
  mechanism                ENUM('rest','soap','graphql','webhook','file_sftp','message_queue','db') NOT NULL,
  operation                VARCHAR(32) NULL,             -- GET/POST/PUT/DELETE/SUBSCRIBE/PUBLISH/QUERY
  path_or_resource         VARCHAR(512) NULL,
  auth_method_override     VARCHAR(64) NULL,
  rate_limit_notes         TEXT NULL,
  pagination_model         ENUM('none','offset','cursor','token','link_header') NULL,
  delta_supported          BOOLEAN NOT NULL DEFAULT FALSE,
  delta_field              VARCHAR(128) NULL,            -- e.g. updated_at
  idempotency_key_jsonpath VARCHAR(512) NULL,            -- for webhook endpoints
  notes                    TEXT NULL,
  created_at_UTC           DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC           DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC          DATETIME(6) NULL,
  local_seq_active         INT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN local_seq ELSE NULL END) STORED,
  UNIQUE KEY uk_endpoint_seq_active (system_id, local_seq_active),
  FOREIGN KEY (system_id) REFERENCES `system`(id),
  FOREIGN KEY (project_id) REFERENCES project(id),
  INDEX idx_endpoint_system (system_id),
  INDEX idx_endpoint_dotted (stable_id_dotted)
) ENGINE=InnoDB;

CREATE TABLE endpoint_env_overlay (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  endpoint_id     BIGINT UNSIGNED NOT NULL,
  environment_id  BIGINT UNSIGNED NOT NULL,
  base_url        VARCHAR(512) NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  env_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN environment_id ELSE NULL END) STORED,
  UNIQUE KEY uk_endpoint_env (endpoint_id, env_active),
  FOREIGN KEY (endpoint_id) REFERENCES endpoint(id),
  FOREIGN KEY (environment_id) REFERENCES environment(id)
) ENGINE=InnoDB;

-- ─────────────────────────── Connection ─────────────────────────────────────
CREATE TABLE connection (
  id                  BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id          BIGINT UNSIGNED NOT NULL,
  stable_id           VARCHAR(32) NOT NULL,              -- CONN-01
  name                VARCHAR(255) NOT NULL,
  source_endpoint_id  BIGINT UNSIGNED NOT NULL,
  dest_endpoint_id    BIGINT UNSIGNED NOT NULL,
  source_host         VARCHAR(255) NULL,
  source_cidr         VARCHAR(64) NULL,
  dest_host           VARCHAR(255) NULL,
  dest_cidr           VARCHAR(64) NULL,
  ports               VARCHAR(255) NULL,                 -- comma list "443" or "443,8443"
  protocol            ENUM('tcp','udp','http','https','grpc','amqp','sftp','custom') NOT NULL DEFAULT 'https',
  direction           ENUM('outbound','inbound') NOT NULL,
  notes               TEXT NULL,
  created_at_UTC      DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC      DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC     DATETIME(6) NULL,
  stable_id_active    VARCHAR(32) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN stable_id ELSE NULL END) STORED,
  UNIQUE KEY uk_connection_stable_id_active (project_id, stable_id_active),
  FOREIGN KEY (project_id) REFERENCES project(id),
  FOREIGN KEY (source_endpoint_id) REFERENCES endpoint(id),
  FOREIGN KEY (dest_endpoint_id) REFERENCES endpoint(id),
  INDEX idx_connection_project (project_id)
) ENGINE=InnoDB;

CREATE TABLE connection_env_overlay (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  connection_id   BIGINT UNSIGNED NOT NULL,
  environment_id  BIGINT UNSIGNED NOT NULL,
  source_host     VARCHAR(255) NULL,
  source_cidr     VARCHAR(64) NULL,
  dest_host       VARCHAR(255) NULL,
  dest_cidr       VARCHAR(64) NULL,
  ports           VARCHAR(255) NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  env_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN environment_id ELSE NULL END) STORED,
  UNIQUE KEY uk_connection_env (connection_id, env_active),
  FOREIGN KEY (connection_id) REFERENCES connection(id),
  FOREIGN KEY (environment_id) REFERENCES environment(id)
) ENGINE=InnoDB;

CREATE TABLE connection_person (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  connection_id   BIGINT UNSIGNED NOT NULL,
  person_id       BIGINT UNSIGNED NOT NULL,
  responsibility  VARCHAR(64) NOT NULL,                  -- source_sme, dest_sme, firewall_engineer, security_approver, cert_owner, proxy_owner, vpn_owner, dns_owner, oncall
  side            ENUM('source','destination','network','both') NOT NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  responsibility_active VARCHAR(64) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN responsibility ELSE NULL END) STORED,
  UNIQUE KEY uk_connection_person (connection_id, person_id, responsibility_active, side),
  FOREIGN KEY (connection_id) REFERENCES connection(id),
  FOREIGN KEY (person_id) REFERENCES person(id)
) ENGINE=InnoDB;

-- ─────────────────────────── Connectivity (per endpoint) ───────────────────
CREATE TABLE connectivity (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  endpoint_id     BIGINT UNSIGNED NOT NULL,
  environment_id  BIGINT UNSIGNED NULL,
  fqdn            VARCHAR(255) NULL,
  resolved_ips    VARCHAR(512) NULL,
  ports           VARCHAR(255) NULL,
  protocol        VARCHAR(32) NULL,
  direction       ENUM('outbound','inbound') NULL,
  tls_details     TEXT NULL,
  egress_source_ip VARCHAR(64) NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  FOREIGN KEY (endpoint_id) REFERENCES endpoint(id),
  FOREIGN KEY (environment_id) REFERENCES environment(id),
  INDEX idx_connectivity_endpoint (endpoint_id)
) ENGINE=InnoDB;

-- ─────────────────────────── Path Intermediary ─────────────────────────────
CREATE TABLE path_intermediary (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  component       VARCHAR(64) NOT NULL,                  -- egress_proxy, api_gateway, load_balancer, vpn, ingress, nat, bastion, mesh
  role            VARCHAR(255) NULL,
  host            VARCHAR(255) NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  FOREIGN KEY (project_id) REFERENCES project(id),
  INDEX idx_path_intermediary_project (project_id)
) ENGINE=InnoDB;

CREATE TABLE path_intermediary_target (
  id                  BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  path_intermediary_id BIGINT UNSIGNED NOT NULL,
  target_type         ENUM('connection','endpoint','flow') NOT NULL,
  target_id           BIGINT UNSIGNED NOT NULL,
  created_at_UTC      DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC     DATETIME(6) NULL,
  UNIQUE KEY uk_pim_target (path_intermediary_id, target_type, target_id),
  FOREIGN KEY (path_intermediary_id) REFERENCES path_intermediary(id),
  INDEX idx_pim_target (target_type, target_id)
) ENGINE=InnoDB;

-- ─────────────────────────── Credential location (location only) ───────────
CREATE TABLE credential_location (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  connection_id   BIGINT UNSIGNED NULL,
  endpoint_id     BIGINT UNSIGNED NULL,
  secret_type     VARCHAR(64) NOT NULL,                  -- api_key, oauth2_client, basic, mtls_cert, mtls_key, ...
  store_location  VARCHAR(255) NOT NULL,                 -- e.g. env:IMP_SYS_A_API_KEY, vault:/imp/sys-a/key
  env_var_name    VARCHAR(255) NULL,                     -- denormalized convenience for env:* locations
  rotation_cadence VARCHAR(128) NULL,
  expires_at_UTC  DATETIME(6) NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  FOREIGN KEY (project_id) REFERENCES project(id),
  FOREIGN KEY (connection_id) REFERENCES connection(id),
  FOREIGN KEY (endpoint_id) REFERENCES endpoint(id),
  INDEX idx_credential_location_project (project_id)
) ENGINE=InnoDB;

CREATE TABLE credential_location_env_overlay (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  credential_location_id BIGINT UNSIGNED NOT NULL,
  environment_id  BIGINT UNSIGNED NOT NULL,
  store_location  VARCHAR(255) NULL,
  env_var_name    VARCHAR(255) NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  env_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN environment_id ELSE NULL END) STORED,
  UNIQUE KEY uk_cred_env (credential_location_id, env_active),
  FOREIGN KEY (credential_location_id) REFERENCES credential_location(id),
  FOREIGN KEY (environment_id) REFERENCES environment(id)
) ENGINE=InnoDB;

-- ─────────────────────────── Mapping ───────────────────────────────────────
CREATE TABLE data_mapping (
  id                       BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id               BIGINT UNSIGNED NOT NULL,
  stable_id                VARCHAR(32) NOT NULL,         -- MAP-01
  entity                   VARCHAR(128) NOT NULL,        -- Customer, Order, ...
  source_endpoint_id       BIGINT UNSIGNED NOT NULL,
  target_endpoint_id       BIGINT UNSIGNED NOT NULL,
  direction                ENUM('one_way','two_way') NOT NULL DEFAULT 'one_way',
  unique_key_strategy      ENUM('source_field','target_field','xref_table','composite') NOT NULL DEFAULT 'source_field',
  source_unique_field      VARCHAR(255) NULL,
  target_unique_field      VARCHAR(255) NULL,
  unmapped_field_policy    ENUM('ignore','store','error') NOT NULL DEFAULT 'ignore',
  enum_lookups_json        JSON NULL,                    -- { "status": { "A": "active", "I": "inactive" } }
  notes                    TEXT NULL,
  created_at_UTC           DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC           DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC          DATETIME(6) NULL,
  stable_id_active         VARCHAR(32) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN stable_id ELSE NULL END) STORED,
  UNIQUE KEY uk_mapping_stable_id_active (project_id, stable_id_active),
  FOREIGN KEY (project_id) REFERENCES project(id),
  FOREIGN KEY (source_endpoint_id) REFERENCES endpoint(id),
  FOREIGN KEY (target_endpoint_id) REFERENCES endpoint(id),
  INDEX idx_mapping_project (project_id)
) ENGINE=InnoDB;

CREATE TABLE field_rule (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  mapping_id      BIGINT UNSIGNED NOT NULL,
  ordinal         INT UNSIGNED NOT NULL DEFAULT 0,
  source_field    VARCHAR(255) NOT NULL,
  source_type     VARCHAR(64) NULL,
  target_field    VARCHAR(255) NOT NULL,
  target_type     VARCHAR(64) NULL,
  transform       VARCHAR(64) NOT NULL DEFAULT 'copy',   -- copy, trim, upper, lower, enum_lookup, json_path, constant, concat, coerce
  transform_args  JSON NULL,
  required        BOOLEAN NOT NULL DEFAULT FALSE,
  default_if_empty TEXT NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  FOREIGN KEY (mapping_id) REFERENCES data_mapping(id),
  INDEX idx_field_rule_mapping (mapping_id)
) ENGINE=InnoDB;

-- ─────────────────────────── System-of-record ──────────────────────────────
CREATE TABLE system_of_record (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  entity          VARCHAR(128) NOT NULL,                 -- Customer
  system_id       BIGINT UNSIGNED NOT NULL,              -- SoR for that entity
  conflict_policy ENUM('source_wins','target_wins','last_write_wins','field_merge','manual_queue') NOT NULL DEFAULT 'source_wins',
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  entity_active   VARCHAR(128) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN entity ELSE NULL END) STORED,
  UNIQUE KEY uk_sor_entity_active (project_id, entity_active),
  FOREIGN KEY (project_id) REFERENCES project(id),
  FOREIGN KEY (system_id) REFERENCES `system`(id)
) ENGINE=InnoDB;

-- ─────────────────────────── Flow ──────────────────────────────────────────
CREATE TABLE flow (
  id                     BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id             BIGINT UNSIGNED NOT NULL,
  stable_id              VARCHAR(32) NOT NULL,           -- FLOW-01
  name                   VARCHAR(255) NOT NULL,
  direction              ENUM('a_to_b','b_to_a','bidirectional') NOT NULL DEFAULT 'a_to_b',
  trigger_type           ENUM('schedule','webhook','poll','on_demand') NOT NULL,
  trigger_cron           VARCHAR(64) NULL,               -- when schedule/poll
  trigger_endpoint_id    BIGINT UNSIGNED NULL,           -- when webhook
  operation_types        SET('create','read','update','delete','upsert') NOT NULL DEFAULT 'upsert',
  delete_propagation     ENUM('none','soft','hard') NOT NULL DEFAULT 'none',
  expected_volume        INT NULL,
  ordering_notes         TEXT NULL,
  end_to_end_path_json   JSON NULL,                      -- stored ordered chain (set at validate-time)
  verified_working_at_UTC DATETIME(6) NULL,
  verified_working_by    BIGINT UNSIGNED NULL,
  notes                  TEXT NULL,
  created_at_UTC         DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC         DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC        DATETIME(6) NULL,
  stable_id_active       VARCHAR(32) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN stable_id ELSE NULL END) STORED,
  UNIQUE KEY uk_flow_stable_id_active (project_id, stable_id_active),
  FOREIGN KEY (project_id) REFERENCES project(id),
  FOREIGN KEY (trigger_endpoint_id) REFERENCES endpoint(id),
  INDEX idx_flow_project (project_id)
) ENGINE=InnoDB;

CREATE TABLE flow_connection (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  flow_id         BIGINT UNSIGNED NOT NULL,
  connection_id   BIGINT UNSIGNED NOT NULL,
  ordinal         INT UNSIGNED NOT NULL DEFAULT 0,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  connection_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN connection_id ELSE NULL END) STORED,
  UNIQUE KEY uk_flow_connection (flow_id, connection_active),
  FOREIGN KEY (flow_id) REFERENCES flow(id),
  FOREIGN KEY (connection_id) REFERENCES connection(id)
) ENGINE=InnoDB;

CREATE TABLE flow_mapping (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  flow_id         BIGINT UNSIGNED NOT NULL,
  mapping_id      BIGINT UNSIGNED NOT NULL,
  ordinal         INT UNSIGNED NOT NULL DEFAULT 0,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  mapping_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN mapping_id ELSE NULL END) STORED,
  UNIQUE KEY uk_flow_mapping (flow_id, mapping_active),
  FOREIGN KEY (flow_id) REFERENCES flow(id),
  FOREIGN KEY (mapping_id) REFERENCES data_mapping(id)
) ENGINE=InnoDB;

CREATE TABLE flow_dependency (
  id                     BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  flow_id                BIGINT UNSIGNED NOT NULL,
  depends_on_flow_id     BIGINT UNSIGNED NOT NULL,
  created_at_UTC         DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC        DATETIME(6) NULL,
  depends_on_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN depends_on_flow_id ELSE NULL END) STORED,
  UNIQUE KEY uk_flow_dependency (flow_id, depends_on_active),
  FOREIGN KEY (flow_id) REFERENCES flow(id),
  FOREIGN KEY (depends_on_flow_id) REFERENCES flow(id)
) ENGINE=InnoDB;

-- ─────────────────────────── Firewall rule ─────────────────────────────────
CREATE TABLE firewall_rule (
  id                BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id        BIGINT UNSIGNED NOT NULL,
  stable_id         VARCHAR(32) NOT NULL,                -- FW-01
  source_host       VARCHAR(255) NULL,
  source_cidr       VARCHAR(64) NULL,
  dest_host         VARCHAR(255) NULL,
  dest_cidr         VARCHAR(64) NULL,
  ports             VARCHAR(255) NULL,
  protocol          ENUM('tcp','udp','any') NOT NULL DEFAULT 'tcp',
  device            VARCHAR(255) NULL,
  change_ref        VARCHAR(255) NULL,
  status            ENUM('requested','open','verified') NOT NULL DEFAULT 'requested',
  notes             TEXT NULL,
  created_at_UTC    DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC    DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC   DATETIME(6) NULL,
  stable_id_active  VARCHAR(32) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN stable_id ELSE NULL END) STORED,
  UNIQUE KEY uk_firewall_rule_stable_id_active (project_id, stable_id_active),
  FOREIGN KEY (project_id) REFERENCES project(id)
) ENGINE=InnoDB;

CREATE TABLE firewall_rule_connection (
  id                BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  firewall_rule_id  BIGINT UNSIGNED NOT NULL,
  connection_id     BIGINT UNSIGNED NOT NULL,
  created_at_UTC    DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC   DATETIME(6) NULL,
  conn_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN connection_id ELSE NULL END) STORED,
  UNIQUE KEY uk_fw_conn (firewall_rule_id, conn_active),
  FOREIGN KEY (firewall_rule_id) REFERENCES firewall_rule(id),
  FOREIGN KEY (connection_id) REFERENCES connection(id)
) ENGINE=InnoDB;

CREATE TABLE firewall_rule_flow (
  id                BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  firewall_rule_id  BIGINT UNSIGNED NOT NULL,
  flow_id           BIGINT UNSIGNED NOT NULL,
  created_at_UTC    DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC   DATETIME(6) NULL,
  flow_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN flow_id ELSE NULL END) STORED,
  UNIQUE KEY uk_fw_flow (firewall_rule_id, flow_active),
  FOREIGN KEY (firewall_rule_id) REFERENCES firewall_rule(id),
  FOREIGN KEY (flow_id) REFERENCES flow(id)
) ENGINE=InnoDB;

CREATE TABLE firewall_rule_env_overlay (
  id                BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  firewall_rule_id  BIGINT UNSIGNED NOT NULL,
  environment_id    BIGINT UNSIGNED NOT NULL,
  status            ENUM('requested','open','verified') NOT NULL DEFAULT 'requested',
  change_ref        VARCHAR(255) NULL,
  notes             TEXT NULL,
  created_at_UTC    DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC    DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC   DATETIME(6) NULL,
  env_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN environment_id ELSE NULL END) STORED,
  UNIQUE KEY uk_fw_env (firewall_rule_id, env_active),
  FOREIGN KEY (firewall_rule_id) REFERENCES firewall_rule(id),
  FOREIGN KEY (environment_id) REFERENCES environment(id)
) ENGINE=InnoDB;

-- ─────────────────────────── Requirements & rules ──────────────────────────
CREATE TABLE functional_req (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  stable_id       VARCHAR(32) NOT NULL,                  -- FR-01
  statement       TEXT NOT NULL,
  priority        ENUM('must','should','could','wont') NOT NULL DEFAULT 'must',
  acceptance      TEXT NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  stable_id_active VARCHAR(32) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN stable_id ELSE NULL END) STORED,
  UNIQUE KEY uk_fr_stable_id_active (project_id, stable_id_active),
  FOREIGN KEY (project_id) REFERENCES project(id)
) ENGINE=InnoDB;

CREATE TABLE non_functional_req (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  stable_id       VARCHAR(32) NOT NULL,                  -- NFR-01
  category        VARCHAR(64) NOT NULL,
  target          TEXT NOT NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  stable_id_active VARCHAR(32) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN stable_id ELSE NULL END) STORED,
  UNIQUE KEY uk_nfr_stable_id_active (project_id, stable_id_active),
  FOREIGN KEY (project_id) REFERENCES project(id)
) ENGINE=InnoDB;

CREATE TABLE business_rule (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  stable_id       VARCHAR(32) NOT NULL,                  -- BR-01
  rule            TEXT NOT NULL,
  applies_to      VARCHAR(255) NULL,                     -- entity name
  conflict_policy ENUM('source_wins','target_wins','last_write_wins','field_merge','manual_queue') NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  stable_id_active VARCHAR(32) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN stable_id ELSE NULL END) STORED,
  UNIQUE KEY uk_br_stable_id_active (project_id, stable_id_active),
  FOREIGN KEY (project_id) REFERENCES project(id)
) ENGINE=InnoDB;

CREATE TABLE error_handling_policy (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  retry_max       INT UNSIGNED NOT NULL DEFAULT 5,
  retry_backoff   ENUM('fixed','linear','exponential') NOT NULL DEFAULT 'exponential',
  retry_base_ms   INT UNSIGNED NOT NULL DEFAULT 1000,
  partial_failure ENUM('continue','halt','rollback') NOT NULL DEFAULT 'continue',
  dead_letter_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  alert_threshold INT UNSIGNED NOT NULL DEFAULT 1,
  notification_target VARCHAR(255) NULL,
  notes           TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  active_flag TINYINT GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN 1 ELSE NULL END) STORED,
  UNIQUE KEY uk_error_handling_policy_one_per_project (project_id, active_flag),
  FOREIGN KEY (project_id) REFERENCES project(id)
) ENGINE=InnoDB;

-- Open Question / Assumption / Risk / Glossary
CREATE TABLE open_question (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  question        TEXT NOT NULL,
  status          ENUM('open','answered','closed') NOT NULL DEFAULT 'open',
  answer          TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  FOREIGN KEY (project_id) REFERENCES project(id)
) ENGINE=InnoDB;

CREATE TABLE assumption (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  statement       TEXT NOT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  FOREIGN KEY (project_id) REFERENCES project(id)
) ENGINE=InnoDB;

CREATE TABLE risk (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  description     TEXT NOT NULL,
  likelihood      ENUM('low','medium','high') NOT NULL DEFAULT 'medium',
  impact          ENUM('low','medium','high') NOT NULL DEFAULT 'medium',
  mitigation      TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  FOREIGN KEY (project_id) REFERENCES project(id)
) ENGINE=InnoDB;

CREATE TABLE glossary_term (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  term            VARCHAR(255) NOT NULL,
  definition      TEXT NOT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  term_active VARCHAR(255) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN term ELSE NULL END) STORED,
  UNIQUE KEY uk_glossary_term_active (project_id, term_active),
  FOREIGN KEY (project_id) REFERENCES project(id)
) ENGINE=InnoDB;

-- ─────────────────────────── Runtime / Engine tables ───────────────────────
CREATE TABLE job_queue (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  flow_id         BIGINT UNSIGNED NOT NULL,
  environment_id  BIGINT UNSIGNED NOT NULL,
  status          ENUM('ready','running','done','failed','cancelled') NOT NULL DEFAULT 'ready',
  trigger_source  ENUM('schedule','webhook','manual','reprocess','dependency') NOT NULL,
  payload_json    JSON NULL,                             -- webhook body if applicable
  not_before_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  picked_up_at_UTC DATETIME(6) NULL,
  finished_at_UTC DATETIME(6) NULL,
  worker_id       VARCHAR(64) NULL,
  attempt         INT UNSIGNED NOT NULL DEFAULT 0,
  last_error      TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  FOREIGN KEY (project_id) REFERENCES project(id),
  FOREIGN KEY (flow_id) REFERENCES flow(id),
  FOREIGN KEY (environment_id) REFERENCES environment(id),
  INDEX idx_job_queue_ready (status, not_before_UTC),
  INDEX idx_job_queue_flow (flow_id, created_at_UTC)
) ENGINE=InnoDB;

CREATE TABLE flow_run (
  id                BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  job_id            BIGINT UNSIGNED NOT NULL,
  project_id        BIGINT UNSIGNED NOT NULL,
  flow_id           BIGINT UNSIGNED NOT NULL,
  environment_id    BIGINT UNSIGNED NOT NULL,
  status            ENUM('running','succeeded','partial','failed','cancelled') NOT NULL DEFAULT 'running',
  trigger_source    ENUM('schedule','webhook','manual','reprocess','dependency') NOT NULL,
  records_total     INT UNSIGNED NOT NULL DEFAULT 0,
  records_succeeded INT UNSIGNED NOT NULL DEFAULT 0,
  records_failed    INT UNSIGNED NOT NULL DEFAULT 0,
  records_skipped   INT UNSIGNED NOT NULL DEFAULT 0,
  started_at_UTC    DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  finished_at_UTC   DATETIME(6) NULL,
  error_summary     TEXT NULL,
  FOREIGN KEY (job_id) REFERENCES job_queue(id),
  FOREIGN KEY (project_id) REFERENCES project(id),
  FOREIGN KEY (flow_id) REFERENCES flow(id),
  FOREIGN KEY (environment_id) REFERENCES environment(id),
  INDEX idx_flow_run_flow (flow_id, started_at_UTC)
) ENGINE=InnoDB;

CREATE TABLE flow_run_step (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  flow_run_id     BIGINT UNSIGNED NOT NULL,
  ordinal         INT UNSIGNED NOT NULL,
  step_name       VARCHAR(64) NOT NULL,                  -- preflight, extract, transform, match, load, reconcile
  status          ENUM('running','succeeded','failed','skipped') NOT NULL DEFAULT 'running',
  detail          TEXT NULL,
  started_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  finished_at_UTC DATETIME(6) NULL,
  FOREIGN KEY (flow_run_id) REFERENCES flow_run(id),
  INDEX idx_flow_run_step_run (flow_run_id, ordinal)
) ENGINE=InnoDB;

CREATE TABLE record_sync_log (
  id                BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  idempotency_key   CHAR(64) NOT NULL,                   -- sha256 hex
  flow_run_id       BIGINT UNSIGNED NOT NULL,
  flow_id           BIGINT UNSIGNED NOT NULL,
  project_id        BIGINT UNSIGNED NOT NULL,
  source_system_id  BIGINT UNSIGNED NOT NULL,
  target_system_id  BIGINT UNSIGNED NOT NULL,
  source_pk         VARCHAR(255) NOT NULL,
  remote_id         VARCHAR(255) NULL,
  status            ENUM('succeeded','failed','skipped') NOT NULL,
  remote_version    VARCHAR(128) NULL,
  payload_json      JSON NULL,                           -- transformed payload
  error             TEXT NULL,
  recorded_at_UTC   DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uk_record_sync_log_idempotency (idempotency_key),
  FOREIGN KEY (flow_run_id) REFERENCES flow_run(id),
  FOREIGN KEY (flow_id) REFERENCES flow(id),
  INDEX idx_record_sync_log_flow (flow_id, recorded_at_UTC)
) ENGINE=InnoDB;

CREATE TABLE dead_letter (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  idempotency_key CHAR(64) NOT NULL,
  flow_run_id     BIGINT UNSIGNED NOT NULL,
  flow_id         BIGINT UNSIGNED NOT NULL,
  project_id      BIGINT UNSIGNED NOT NULL,
  source_pk       VARCHAR(255) NULL,
  payload_json    JSON NOT NULL,
  error           TEXT NOT NULL,
  retryable       BOOLEAN NOT NULL DEFAULT TRUE,
  reprocessed_run_id BIGINT UNSIGNED NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,                      -- set when reprocess succeeded
  FOREIGN KEY (flow_run_id) REFERENCES flow_run(id),
  FOREIGN KEY (flow_id) REFERENCES flow(id),
  INDEX idx_dead_letter_flow (flow_id, created_at_UTC),
  INDEX idx_dead_letter_idempotency (idempotency_key)
) ENGINE=InnoDB;

CREATE TABLE reconciliation_report (
  id                BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  flow_run_id       BIGINT UNSIGNED NOT NULL,
  flow_id           BIGINT UNSIGNED NOT NULL,
  project_id        BIGINT UNSIGNED NOT NULL,
  source_count      INT NOT NULL DEFAULT 0,
  target_count      INT NOT NULL DEFAULT 0,
  drift_count       INT NOT NULL DEFAULT 0,
  source_checksum   CHAR(64) NULL,
  target_checksum   CHAR(64) NULL,
  detail_json       JSON NULL,
  created_at_UTC    DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  FOREIGN KEY (flow_run_id) REFERENCES flow_run(id),
  FOREIGN KEY (flow_id) REFERENCES flow(id),
  INDEX idx_reconciliation_flow (flow_id, created_at_UTC)
) ENGINE=InnoDB;

CREATE TABLE preflight_report (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  flow_id         BIGINT UNSIGNED NOT NULL,
  environment_id  BIGINT UNSIGNED NOT NULL,
  status          ENUM('ok','warning','failed') NOT NULL,
  detail_json     JSON NOT NULL,                         -- hosts, ports, FW rules, people, check results
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  FOREIGN KEY (project_id) REFERENCES project(id),
  FOREIGN KEY (flow_id) REFERENCES flow(id),
  FOREIGN KEY (environment_id) REFERENCES environment(id),
  INDEX idx_preflight_flow (flow_id, created_at_UTC)
) ENGINE=InnoDB;

-- ─────────────────────────── Audit & outbox ────────────────────────────────
CREATE TABLE audit_entry (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  actor_user_id   BIGINT UNSIGNED NULL,
  actor_label     VARCHAR(128) NOT NULL,                 -- 'admin@…','system:worker', etc.
  entity_type     VARCHAR(64) NOT NULL,
  entity_id       BIGINT UNSIGNED NULL,
  action          ENUM('create','update','archive','restore','redact','run','reprocess','login','logout') NOT NULL,
  before_json     JSON NULL,
  after_json      JSON NULL,
  request_id      CHAR(36) NULL,
  occurred_at_UTC DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX idx_audit_entity (entity_type, entity_id, occurred_at_UTC),
  INDEX idx_audit_actor (actor_user_id, occurred_at_UTC)
) ENGINE=InnoDB;

CREATE TABLE outbox_event (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  topic           VARCHAR(64) NOT NULL,                  -- 'flow.finished', 'preflight.failed', ...
  payload_json    JSON NOT NULL,
  published_at_UTC DATETIME(6) NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX idx_outbox_pending (published_at_UTC, created_at_UTC)
) ENGINE=InnoDB;
