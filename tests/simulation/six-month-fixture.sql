-- Run only in a new, migrated, disposable database.
BEGIN;
DO $$ BEGIN
  IF current_database() NOT LIKE 'ipoint_sixmonth_qa%' OR EXISTS (SELECT 1 FROM members)
    THEN RAISE EXCEPTION 'Expected unused simulation database'; END IF;
END $$;
CREATE SCHEMA qa;
CREATE FUNCTION qa.uid(prefix text, n integer) RETURNS uuid LANGUAGE sql IMMUTABLE
  AS $$ SELECT md5(prefix || ':' || n::text)::uuid $$;
CREATE TABLE qa.members AS
SELECT n, qa.uid('member',n) id,
  CASE WHEN n=1 THEN NULL WHEN n<=41 THEN n-1
    ELSE 1+mod(('x'||substr(md5('tree-1213:'||n),1,7))::bit(28)::int,n-1) END parent,
  mod(('x'||substr(md5('agent-1213:'||n),1,7))::bit(28)::int,5)=0 agent
FROM generate_series(1,1500) n;
CREATE TABLE qa.tiers(code text, fee numeric, daily numeric);
INSERT INTO qa.tiers VALUES ('A',2.5,.0125),('B',5,.025),('C',10,.05),('D',15,.05),('E',20,.05),('F',25,.05);
CREATE TABLE qa.stores AS
SELECT n, qa.uid('store',n) id, chr(65+mod(n-1,6)) tier,
  CASE WHEN mod(n,9)<>0 THEN (SELECT m.n FROM qa.members m WHERE m.agent ORDER BY md5('recruiter:'||stores.n::text||':'||m.n::text) LIMIT 1) END recruiter
FROM generate_series(1,150) stores(n);
INSERT INTO markets(id,code,name,status,currency_code,timezone,default_locale)
VALUES(qa.uid('market',1),'MY','QA Malaysia','ACTIVE','MYR','Asia/Kuala_Lumpur','en');
INSERT INTO market_transaction_settings(market_id,currency_code,currency_scale,minimum_transaction_amount,maximum_transaction_amount)
VALUES(qa.uid('market',1),'MYR',2,.01,100000);
INSERT INTO accounts(id,public_id,email,account_country,status)
SELECT qa.uid('account',n),'QA-M-'||n,'member-'||n||'@example.invalid','MY','ACTIVE'::account_status FROM qa.members
UNION ALL SELECT qa.uid('owner',n),'QA-S-'||n,'store-'||n||'@example.invalid','MY','ACTIVE'::account_status FROM qa.stores;
INSERT INTO admin_users(id,account_id,display_name) VALUES(qa.uid('admin',1),qa.uid('owner',1),'QA rule owner');
INSERT INTO members(id,account_id,public_member_id,referral_code,status,kyc_level)
SELECT id,qa.uid('account',n),'QM-'||n,'QR-'||n,'ACTIVE','LEVEL_1' FROM qa.members;
INSERT INTO member_profiles(member_id,display_name) SELECT id,'QA Member '||n FROM qa.members;
INSERT INTO member_qr_identities(member_id,public_qr_id,token_hash,status)
SELECT id,'QA-QR-'||n,encode(sha256(convert_to('qa-sixmonth-'||n,'UTF8')),'hex'),'ACTIVE' FROM qa.members;
INSERT INTO referral_relationship(referee_id,referrer_id) SELECT id,qa.uid('member',parent) FROM qa.members WHERE parent IS NOT NULL;
INSERT INTO member_referrals(member_id,referrer_member_id,referral_code_snapshot,source,status)
SELECT id,qa.uid('member',parent),'QR-'||parent,'REGISTRATION','ACTIVE' FROM qa.members WHERE parent IS NOT NULL;
UPDATE members SET kyc_level='LEVEL_2' WHERE id IN (SELECT id FROM qa.members WHERE agent);
INSERT INTO agent_activation(member_id,status,market,activated_at) SELECT id,'ACTIVE','MY','2026-01-01' FROM qa.members WHERE agent;
INSERT INTO merchant_groups(id,account_id,market_id,name) SELECT qa.uid('group',n),qa.uid('owner',n),qa.uid('market',1),'QA group '||n FROM qa.stores;
INSERT INTO merchant_account_access(account_id,merchant_group_id,access_type) SELECT qa.uid('owner',n),qa.uid('group',n),'PRIMARY_OWNER' FROM qa.stores;
INSERT INTO merchant_branches(id,merchant_group_id,merchant_id,market_id,name,status)
SELECT id,qa.uid('group',n),'QS-'||n,qa.uid('market',1),'QA store '||n,'ACTIVE' FROM qa.stores;
INSERT INTO mcp_accounts(merchant_branch_id,market_id,available_balance,total_balance,status)
SELECT id,qa.uid('market',1),100000,100000,'ACTIVE' FROM qa.stores;
INSERT INTO merchant_attribution(merchant_account_id,attributed_entity_type,branch_id,recruiter_member_id,attribution_source,attribution_scope,effective_from,created_by)
SELECT qa.uid('owner',n),'BRANCH',id,qa.uid('member',recruiter),'REGISTRATION','PERMANENT','2026-01-01',qa.uid('owner',n) FROM qa.stores WHERE recruiter IS NOT NULL;
INSERT INTO service_fee_profiles(id,code,name,market_id) SELECT qa.uid('profile',ascii(code)),code,'QA '||code,qa.uid('market',1) FROM qa.tiers;
INSERT INTO service_fee_versions(id,service_fee_profile_id,rate,effective_from,status,market_id)
SELECT qa.uid('version',ascii(code)),qa.uid('profile',ascii(code)),fee,'2026-01-01','ACTIVE',qa.uid('market',1) FROM qa.tiers;
INSERT INTO merchant_package_assignments(merchant_branch_id,service_fee_version_id,status,is_default)
SELECT id,qa.uid('version',ascii(tier)),'ACTIVE',true FROM qa.stores;
INSERT INTO reward_rule_versions(name,effective_from,reward_rate,cap_type,cap_value,minimum_reward,market_id,created_by,package_reference)
SELECT 'QA '||code,'2026-01-01',daily,'RATIO',1,0,qa.uid('market',1),qa.uid('admin',1),code FROM qa.tiers;
CREATE TABLE qa.sales(seq integer PRIMARY KEY, business_day date NOT NULL, member_no integer NOT NULL, store_no integer NOT NULL, cents integer NOT NULL, transaction_number bigint UNIQUE);
-- Synthetic successor rates for verifying whether a configured change reaches earnings.
INSERT INTO commission_rate_version(commission_type,generation,market,rate_value,rate_type,effective_from,created_by,reason)
SELECT commission_type,generation,market,rate_value*2,rate_type,'2026-11-01 00:00:00+08',created_by,'QA synthetic successor'
FROM commission_rate_version WHERE market='MY' AND effective_from='2026-07-25 00:00:00Z'
  AND (commission_type='MEMBER_CONSUMPTION' OR (commission_type='MERCHANT_RECRUITMENT' AND generation=0));
COMMIT;
