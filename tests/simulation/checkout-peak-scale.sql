DO $$ BEGIN IF current_database() !~ '^ipoint_sixmonth_qa_a4(_[a-z]+)?_load OR (select count(*) from transactions)>0 THEN RAISE EXCEPTION 'QA only'; END IF; END $$;
BEGIN;
create temp table new_shops as select n,qa.uid('store',n) id,chr(65+mod(n-1,6)) tier,case when n%9<>0 then (select min(n) from qa.members where agent) end recruiter from generate_series(151,10050) n;
insert into qa.stores select * from new_shops;
INSERT INTO accounts(id,public_id,email,account_country,status) SELECT qa.uid('owner',n),'QA-S-'||n,'store-'||n||'@example.invalid','MY','ACTIVE'::account_status FROM new_shops;
INSERT INTO merchant_groups(id,account_id,market_id,name) SELECT qa.uid('group',n),qa.uid('owner',n),qa.uid('market',1),'QA group '||n FROM new_shops;
INSERT INTO merchant_account_access(account_id,merchant_group_id,access_type) SELECT qa.uid('owner',n),qa.uid('group',n),'PRIMARY_OWNER' FROM new_shops;
INSERT INTO merchant_branches(id,merchant_group_id,merchant_id,market_id,name,status)
SELECT id,qa.uid('group',n),'QS-'||n,qa.uid('market',1),'QA store '||n,'ACTIVE' FROM new_shops;
INSERT INTO mcp_accounts(merchant_branch_id,market_id,available_balance,total_balance,status)
SELECT id,qa.uid('market',1),100000,100000,'ACTIVE' FROM new_shops;
INSERT INTO merchant_attribution(merchant_account_id,attributed_entity_type,branch_id,recruiter_member_id,attribution_source,attribution_scope,effective_from,created_by)
SELECT qa.uid('owner',n),'BRANCH',id,qa.uid('member',recruiter),'REGISTRATION','PERMANENT','2026-01-01',qa.uid('owner',n) FROM new_shops WHERE recruiter IS NOT NULL;

INSERT INTO merchant_package_assignments(merchant_branch_id,service_fee_version_id,status,is_default)
SELECT id,qa.uid('version',ascii(tier)),'ACTIVE',true FROM new_shops;
COMMIT;
CREATE PROCEDURE qa.expand_members(target int) LANGUAGE plpgsql AS $$
DECLARE n0 int; n1 int;
BEGIN
IF current_database()<>'ipoint_sixmonth_qa_a4_load' or target>1000000 THEN RAISE EXCEPTION 'QA only'; END IF;
SELECT count(*)+1 INTO n0 FROM members;
while n0<=target loop
n1:=least(n0+24999,target);
INSERT INTO accounts(id,public_id,email,account_country,status)
SELECT qa.uid('account',n),'QA-M-'||n,'member-'||n||'@example.invalid','MY','ACTIVE'::account_status FROM generate_series(n0,n1) n;
INSERT INTO members(id,account_id,public_member_id,referral_code,status,kyc_level)
SELECT qa.uid('member',n),qa.uid('account',n),'QM-'||n,'QR-'||n,'ACTIVE','LEVEL_1' FROM generate_series(n0,n1) n;
INSERT INTO member_profiles(member_id,display_name) SELECT qa.uid('member',n),'QA Member '||n FROM generate_series(n0,n1) n;
INSERT INTO member_qr_identities(member_id,public_qr_id,token_hash,status)
SELECT qa.uid('member',n),'QA-QR-'||n,encode(sha256(convert_to('qa-sixmonth-'||n,'UTF8')),'hex'),'ACTIVE' FROM generate_series(n0,n1) n;
COMMIT;
n0:=n1+1;
end loop;
END $$;
CALL qa.expand_members(100000);
CALL qa.expand_members(1000000);
-- Only the extra active buyers need oracle rows. These buyers have no upline.
INSERT INTO qa.members SELECT n,qa.uid('member',n),NULL,false FROM generate_series(1501,11550) n;
ANALYZE;
select count(*) from members; select count(*) from merchant_branches; OR (select count(*) from transactions)>0 THEN RAISE EXCEPTION 'QA only'; END IF; END $$;
BEGIN;
create temp table new_shops as select n,qa.uid('store',n) id,chr(65+mod(n-1,6)) tier,case when n%9<>0 then (select min(n) from qa.members where agent) end recruiter from generate_series(151,10050) n;
insert into qa.stores select * from new_shops;
INSERT INTO accounts(id,public_id,email,account_country,status) SELECT qa.uid('owner',n),'QA-S-'||n,'store-'||n||'@example.invalid','MY','ACTIVE'::account_status FROM new_shops;
INSERT INTO merchant_groups(id,account_id,market_id,name) SELECT qa.uid('group',n),qa.uid('owner',n),qa.uid('market',1),'QA group '||n FROM new_shops;
INSERT INTO merchant_account_access(account_id,merchant_group_id,access_type) SELECT qa.uid('owner',n),qa.uid('group',n),'PRIMARY_OWNER' FROM new_shops;
INSERT INTO merchant_branches(id,merchant_group_id,merchant_id,market_id,name,status)
SELECT id,qa.uid('group',n),'QS-'||n,qa.uid('market',1),'QA store '||n,'ACTIVE' FROM new_shops;
INSERT INTO mcp_accounts(merchant_branch_id,market_id,available_balance,total_balance,status)
SELECT id,qa.uid('market',1),100000,100000,'ACTIVE' FROM new_shops;
INSERT INTO merchant_attribution(merchant_account_id,attributed_entity_type,branch_id,recruiter_member_id,attribution_source,attribution_scope,effective_from,created_by)
SELECT qa.uid('owner',n),'BRANCH',id,qa.uid('member',recruiter),'REGISTRATION','PERMANENT','2026-01-01',qa.uid('owner',n) FROM new_shops WHERE recruiter IS NOT NULL;

INSERT INTO merchant_package_assignments(merchant_branch_id,service_fee_version_id,status,is_default)
SELECT id,qa.uid('version',ascii(tier)),'ACTIVE',true FROM new_shops;
COMMIT;
CREATE PROCEDURE qa.expand_members(target int) LANGUAGE plpgsql AS $$
DECLARE n0 int; n1 int;
BEGIN
IF current_database() !~ '^ipoint_sixmonth_qa_a4(_[a-z]+)?_load or target>1000000 THEN RAISE EXCEPTION 'QA only'; END IF;
SELECT count(*)+1 INTO n0 FROM members;
while n0<=target loop
n1:=least(n0+24999,target);
INSERT INTO accounts(id,public_id,email,account_country,status)
SELECT qa.uid('account',n),'QA-M-'||n,'member-'||n||'@example.invalid','MY','ACTIVE'::account_status FROM generate_series(n0,n1) n;
INSERT INTO members(id,account_id,public_member_id,referral_code,status,kyc_level)
SELECT qa.uid('member',n),qa.uid('account',n),'QM-'||n,'QR-'||n,'ACTIVE','LEVEL_1' FROM generate_series(n0,n1) n;
INSERT INTO member_profiles(member_id,display_name) SELECT qa.uid('member',n),'QA Member '||n FROM generate_series(n0,n1) n;
INSERT INTO member_qr_identities(member_id,public_qr_id,token_hash,status)
SELECT qa.uid('member',n),'QA-QR-'||n,encode(sha256(convert_to('qa-sixmonth-'||n,'UTF8')),'hex'),'ACTIVE' FROM generate_series(n0,n1) n;
COMMIT;
n0:=n1+1;
end loop;
END $$;
CALL qa.expand_members(100000);
ANALYZE;
select count(*) from members; select count(*) from merchant_branches; or target>1000000 THEN RAISE EXCEPTION 'QA only'; END IF;
SELECT count(*)+1 INTO n0 FROM members;
while n0<=target loop
n1:=least(n0+24999,target);
INSERT INTO accounts(id,public_id,email,account_country,status)
SELECT qa.uid('account',n),'QA-M-'||n,'member-'||n||'@example.invalid','MY','ACTIVE'::account_status FROM generate_series(n0,n1) n;
INSERT INTO members(id,account_id,public_member_id,referral_code,status,kyc_level)
SELECT qa.uid('member',n),qa.uid('account',n),'QM-'||n,'QR-'||n,'ACTIVE','LEVEL_1' FROM generate_series(n0,n1) n;
INSERT INTO member_profiles(member_id,display_name) SELECT qa.uid('member',n),'QA Member '||n FROM generate_series(n0,n1) n;
INSERT INTO member_qr_identities(member_id,public_qr_id,token_hash,status)
SELECT qa.uid('member',n),'QA-QR-'||n,encode(sha256(convert_to('qa-sixmonth-'||n,'UTF8')),'hex'),'ACTIVE' FROM generate_series(n0,n1) n;
COMMIT;
n0:=n1+1;
end loop;
END $$;
CALL qa.expand_members(100000);
ANALYZE;
select count(*) from members; select count(*) from merchant_branches;
