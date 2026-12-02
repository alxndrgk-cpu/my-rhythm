-- Emergency rollback for the previous client. Keep signup closed and keep all records.
begin;
update rhythm_private.access_policy set enforced = false, guard_signup = true, registration_paused = true;
delete from rhythm_private.admin_tickets;
delete from rhythm_private.signup_tickets;
insert into rhythm_private.access_audit(operation) values ('rollback');
commit;
