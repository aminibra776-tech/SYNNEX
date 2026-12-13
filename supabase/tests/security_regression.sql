-- Run with psql against a disposable Supabase database:
-- psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/security_regression.sql
-- All fixture data is rolled back at the end.

begin;

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
values
('11111111-1111-4111-8111-111111111111','authenticated','authenticated','synnex-test-rep@example.invalid','{}','{}',now(),now()),
('22222222-2222-4222-8222-222222222222','authenticated','authenticated','synnex-test-student@example.invalid','{}','{}',now(),now());

insert into public.profiles(id,full_name,email) values
('11111111-1111-4111-8111-111111111111','SYNNEX Test Rep','synnex-test-rep@example.invalid'),
('22222222-2222-4222-8222-222222222222','SYNNEX Test Student','synnex-test-student@example.invalid');

insert into public.institutions(name) values ('SYNNEX Security Test Institution');
insert into public.departments(institution_id,name)
select id,'SYNNEX Security Test Department' from public.institutions
where name='SYNNEX Security Test Institution';
insert into public.classes(id,department_id,name,invite_code)
select '33333333-3333-4333-8333-333333333333',d.id,'SYNNEX Security Test Class','SYNTEST2026'
from public.departments d join public.institutions i on i.id=d.institution_id
where i.name='SYNNEX Security Test Institution';
insert into public.class_memberships(user_id,class_id,role,status)
values ('11111111-1111-4111-8111-111111111111',
  '33333333-3333-4333-8333-333333333333','Class Representative','approved');
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
insert into public.announcements(id,class_id,title,body,author_name)
values ('44444444-4444-4444-8444-444444444444',
  '33333333-3333-4333-8333-333333333333','Test announcement','Security test','Test Rep');
set local role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);

do $$
begin
  begin
    insert into public.class_memberships(user_id,class_id,role,status)
    values ('22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333','Student','pending');
    raise exception 'TEST FAILED: direct membership insert bypassed invite-code RPC';
  exception when insufficient_privilege then null;
  end;

  if exists(select 1 from public.profiles where id='11111111-1111-4111-8111-111111111111') then
    raise exception 'TEST FAILED: pending student can read another member profile';
  end if;

  if private.can_upload_class_file('33333333-3333-4333-8333-333333333333',1) then
    raise exception 'TEST FAILED: pending student can upload to class storage';
  end if;

  begin
    insert into storage.objects(bucket_id,name,metadata,owner_id)
    values ('synnex-vault',
      '33333333-3333-4333-8333-333333333333/pending-upload-test.txt',
      '{"size":1234,"mimetype":"text/plain"}',
      '22222222-2222-4222-8222-222222222222');
    raise exception 'TEST FAILED: pending student uploaded directly to class storage';
  exception when insufficient_privilege then null;
  end;

  begin
    insert into public.announcement_views(announcement_id,user_id)
    values ('44444444-4444-4444-8444-444444444444',
      '22222222-2222-4222-8222-222222222222');
    raise exception 'TEST FAILED: pending student can record a class announcement view';
  exception when insufficient_privilege then null;
  end;
end $$;

select public.request_class_membership('SYNTEST2026');
do $$
begin
  if not exists(select 1 from public.class_memberships
    where user_id='22222222-2222-4222-8222-222222222222'
      and class_id='33333333-3333-4333-8333-333333333333'
      and role='Student' and status='pending') then
    raise exception 'TEST FAILED: valid invite code did not create pending Student membership';
  end if;
end $$;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);

do $$
begin
  if not private.can_upload_class_file('33333333-3333-4333-8333-333333333333',1) then
    raise exception 'TEST FAILED: approved representative cannot upload within quota';
  end if;
  if not exists(select 1 from public.profiles where id='22222222-2222-4222-8222-222222222222') then
    raise exception 'TEST FAILED: class representative cannot review pending student profile';
  end if;
  begin
    update public.class_memberships set role='Founder'
    where user_id='22222222-2222-4222-8222-222222222222'
      and class_id='33333333-3333-4333-8333-333333333333';
    raise exception 'TEST FAILED: client promoted a student to Founder';
  exception when raise_exception then
    if sqlerrm = 'TEST FAILED: client promoted a student to Founder' then raise; end if;
  end;
  update public.class_memberships set status='approved'
  where user_id='22222222-2222-4222-8222-222222222222'
    and class_id='33333333-3333-4333-8333-333333333333';
  update public.class_memberships set role='Assistant Class Representative'
  where user_id='22222222-2222-4222-8222-222222222222'
    and class_id='33333333-3333-4333-8333-333333333333';
end $$;

insert into storage.objects(bucket_id,name,metadata,owner_id)
values ('synnex-vault',
  '33333333-3333-4333-8333-333333333333/server-size-test.txt',
  '{"size":1234567,"mimetype":"text/plain"}',
  '11111111-1111-4111-8111-111111111111');
insert into public.resources(class_id,title,unit,file_path,file_type,size_mb,uploaded_by)
values ('33333333-3333-4333-8333-333333333333',
  'server-size-test.txt','General Notes',
  '33333333-3333-4333-8333-333333333333/server-size-test.txt',
  'TXT',999,'Spoofed Uploader');
do $body$
begin
  if (select size_mb from public.resources where file_path='33333333-3333-4333-8333-333333333333/server-size-test.txt') <> 1.18
    then raise exception 'TEST FAILED: resource size was not derived from Storage metadata'; end if;
  if (select uploaded_by from public.resources where file_path='33333333-3333-4333-8333-333333333333/server-size-test.txt') <> 'SYNNEX Test Rep (Class Representative)'
    then raise exception 'TEST FAILED: resource uploader identity can be spoofed'; end if;
end $body$;
insert into public.discussions(id,class_id,unit,question,author_name)
values ('55555555-5555-4555-8555-555555555555',
  '33333333-3333-4333-8333-333333333333','Test Unit','Test question','Spoofed Author');
insert into public.discussion_replies(id,discussion_id,class_id,author_name,text)
values ('66666666-6666-4666-8666-666666666666',
  '55555555-5555-4555-8555-555555555555',
  '33333333-3333-4333-8333-333333333333','Spoofed Author','Test reply');
do $body$
begin
  if (select author_name from public.discussions where id='55555555-5555-4555-8555-555555555555') <> 'SYNNEX Test Rep'
    then raise exception 'TEST FAILED: discussion author label can be spoofed'; end if;
  if (select author_name from public.discussion_replies where id='66666666-6666-4666-8666-666666666666') <> 'SYNNEX Test Rep'
    then raise exception 'TEST FAILED: reply author label can be spoofed'; end if;
end $body$;
select public.create_class_as_rep(
  'SYNNEX Security Test Institution',
  'SYNNEX Security Test Department',
  'SYNNEX RPC Created Class',
  'SYNNEW2026'
);

reset role;
do $$
begin
  if not exists(select 1 from public.classes c
    join public.class_memberships cm on cm.class_id=c.id
    where c.invite_code='SYNNEW2026'
      and cm.user_id='11111111-1111-4111-8111-111111111111'
      and cm.role='Class Representative' and cm.status='approved') then
    raise exception 'TEST FAILED: class creation did not atomically assign creator membership';
  end if;
  if has_function_privilege('anon','public.create_class_as_rep(text,text,text,text)','execute')
    or has_function_privilege('anon','public.request_class_membership(text)','execute')
    or has_schema_privilege('anon','private','USAGE') then
    raise exception 'TEST FAILED: anonymous access to privileged API remains enabled';
  end if;
  if to_regprocedure('public.is_approved_member(uuid)') is not null
    or to_regprocedure('public.is_class_moderator(uuid)') is not null then
    raise exception 'TEST FAILED: obsolete public authorization helpers still exist';
  end if;
end $$;

rollback;
