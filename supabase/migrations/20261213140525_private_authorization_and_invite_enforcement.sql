-- SYNNEX: move privileged helpers out of the exposed API schema,
-- enforce invite-code redemption, and close announcement-view data leakage.
begin;
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.is_approved_member(target_class uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$ select exists(select 1 from public.class_memberships
  where user_id=(select auth.uid()) and class_id=target_class and status='approved'); $$;

create or replace function private.is_class_moderator(target_class uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$ select exists(select 1 from public.class_memberships
  where class_id=target_class and user_id=(select auth.uid()) and status='approved'
  and role in ('Founder','Class Representative','Assistant Class Representative')); $$;

create or replace function private.is_primary_class_rep(target_class uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$ select exists(select 1 from public.class_memberships
  where class_id=target_class and user_id=(select auth.uid()) and status='approved'
  and role in ('Founder','Class Representative')); $$;

create or replace function private.is_class_member(target_class uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$ select exists(select 1 from public.class_memberships
  where class_id=target_class and user_id=(select auth.uid())); $$;

create or replace function private.can_read_profile(target_user uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select target_user=(select auth.uid()) or exists(
    select 1 from public.class_memberships target_membership
    join public.class_memberships viewer_membership
      on viewer_membership.class_id=target_membership.class_id
    where target_membership.user_id=target_user
      and viewer_membership.user_id=(select auth.uid())
      and viewer_membership.status='approved'
      and (target_membership.status='approved'
        or private.is_class_moderator(target_membership.class_id))
  );
$$;

create or replace function private.request_class_membership(p_invite_code text)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare caller_id uuid:=auth.uid(); matched_class public.classes%rowtype; new_membership_id uuid;
begin
  if caller_id is null then raise exception 'You must be signed in to request class access.'; end if;
  if p_invite_code is null or length(trim(p_invite_code)) not between 1 and 64
    then raise exception 'Enter a valid class invite code.'; end if;
  select * into matched_class from public.classes
    where upper(invite_code)=upper(trim(p_invite_code));
  if not found then raise exception 'Invalid class invite code.'; end if;
  insert into public.class_memberships(user_id,class_id,role,status)
    values(caller_id,matched_class.id,'Student','pending')
    on conflict(user_id,class_id) do nothing returning id into new_membership_id;
  if new_membership_id is null then
    raise exception 'You already have an active or pending request for this class.' using errcode='23505';
  end if;
  return jsonb_build_object('class_id',matched_class.id,'class_name',matched_class.name,'status','pending');
end;
$$;

create or replace function private.create_class_as_rep(
  p_institution_name text,p_department_name text,p_class_name text,p_invite_code text
)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  caller_id uuid:=auth.uid();
  caller_name text;
  institution_row public.institutions%rowtype;
  department_row public.departments%rowtype;
  class_row public.classes%rowtype;
begin
  if caller_id is null then raise exception 'You must be signed in to create a class.'; end if;
  if coalesce(length(trim(p_institution_name)),0) not between 2 and 120
    or coalesce(length(trim(p_department_name)),0) not between 2 and 120
    or coalesce(length(trim(p_class_name)),0) not between 2 and 120
    or coalesce(length(trim(p_invite_code)),0) not between 3 and 32
    or upper(trim(p_invite_code)) !~ '^[A-Z0-9_-]+$'
    then raise exception 'Complete all class details. Invite codes must be 3-32 letters, numbers, hyphens or underscores.'; end if;
  select * into institution_row from public.institutions
    where lower(name)=lower(trim(p_institution_name)) limit 1;
  if not found then
    insert into public.institutions(name) values(trim(p_institution_name))
      on conflict(name) do update set name=excluded.name returning * into institution_row;
  end if;
  select * into department_row from public.departments
    where institution_id=institution_row.id and lower(name)=lower(trim(p_department_name)) limit 1;
  if not found then
    insert into public.departments(institution_id,name) values(institution_row.id,trim(p_department_name))
      on conflict(institution_id,name) do update set name=excluded.name returning * into department_row;
  end if;
  insert into public.classes(department_id,name,invite_code)
    values(department_row.id,trim(p_class_name),upper(trim(p_invite_code))) returning * into class_row;
  select coalesce((select full_name from public.profiles where id=caller_id),'Class Representative')
    into caller_name;
  insert into public.class_memberships(user_id,class_id,role,status)
    values(caller_id,class_row.id,'Class Representative','approved');
  insert into public.announcements(class_id,title,body,author_name,tag)
    values(class_row.id,'Welcome to '||class_row.name,
      institution_row.name||' → '||department_row.name||' → '||class_row.name||
      '. Share invite code '||class_row.invite_code||' with your classmates.',
      caller_name||' (Class Representative)','Pinned');
  return jsonb_build_object('class_id',class_row.id,'class_name',class_row.name,
    'invite_code',class_row.invite_code,'institution_name',institution_row.name,
    'department_name',department_row.name);
end;
$$;

create or replace function private.can_upload_class_file(target_class uuid,target_size bigint)
returns boolean language plpgsql volatile security definer
set search_path = pg_catalog, public, storage, pg_temp
as $$
declare current_bytes bigint; class_limit constant bigint:=1073741824;
begin
  if target_class is null or target_size is null or target_size<=0 or target_size>class_limit
    or not private.is_approved_member(target_class) then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(target_class::text,0));
  select coalesce(sum((metadata->>'size')::bigint),0) into current_bytes
    from storage.objects where bucket_id='synnex-vault'
    and (storage.foldername(name))[1]=target_class::text;
  return current_bytes+target_size<=class_limit;
end;
$$;

create or replace function private.guard_class_membership_updates()
returns trigger language plpgsql security invoker
set search_path = pg_catalog, public, private, auth, pg_temp
as $$
begin
  if new.user_id is distinct from old.user_id or new.class_id is distinct from old.class_id
    then raise exception 'A membership cannot be transferred between users or classes.'; end if;
  if old.user_id=(select auth.uid()) and new.role is distinct from old.role
    then raise exception 'You cannot change your own class role.'; end if;
  if new.role='Founder' and old.role<>'Founder'
    then raise exception 'Founder status is reserved and cannot be assigned from the client.'; end if;
  if new.role is distinct from old.role and not private.is_primary_class_rep(old.class_id)
    then raise exception 'Only the primary Class Representative can change member roles.'; end if;
  return new;
end;
$$;

create or replace function private.sync_resource_file_size()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public, storage, pg_temp
as $$
declare actual_size bigint;
begin
  if new.file_path is null or split_part(new.file_path,'/',1)<>new.class_id::text
    then raise exception 'Resource file must be stored inside its class folder.'; end if;
  select (metadata->>'size')::bigint into actual_size from storage.objects
    where bucket_id='synnex-vault' and name=new.file_path;
  if actual_size is null or actual_size<=0
    then raise exception 'The uploaded file could not be verified in class storage.'; end if;
  new.size_mb:=round(actual_size::numeric/1048576,2);
  return new;
end;
$$;

create or replace function public.request_class_membership(p_invite_code text)
returns jsonb language sql security invoker
set search_path = pg_catalog, public, private, pg_temp
as $$ select private.request_class_membership(p_invite_code); $$;

create or replace function public.create_class_as_rep(
  p_institution_name text,p_department_name text,p_class_name text,p_invite_code text
)
returns jsonb language sql security invoker
set search_path = pg_catalog, public, private, pg_temp
as $$ select private.create_class_as_rep(
  p_institution_name,p_department_name,p_class_name,p_invite_code
); $$;

drop trigger if exists guard_class_membership_updates on public.class_memberships;
create trigger guard_class_membership_updates before update on public.class_memberships
for each row execute function private.guard_class_membership_updates();
drop trigger if exists sync_resource_file_size on public.resources;
create trigger sync_resource_file_size before insert or update of class_id,file_path,size_mb
on public.resources for each row execute function private.sync_resource_file_size();

drop policy if exists "Approved members read announcements" on public.announcements;
drop policy if exists "Moderators insert announcements" on public.announcements;
drop policy if exists "Moderators delete announcements" on public.announcements;
drop policy if exists "Reps can update urgent status on class announcements" on public.announcements;
create policy "Approved members read announcements" on public.announcements
for select to authenticated using((select private.is_approved_member(class_id)));
create policy "Moderators insert announcements" on public.announcements
for insert to authenticated with check((select private.is_class_moderator(class_id)));
create policy "Moderators delete announcements" on public.announcements
for delete to authenticated using((select private.is_class_moderator(class_id)));
create policy "Reps can update urgent status on class announcements" on public.announcements
for update to authenticated using((select private.is_class_moderator(class_id)))
with check((select private.is_class_moderator(class_id)));

drop policy if exists "Read memberships" on public.class_memberships;
create policy "Read memberships" on public.class_memberships for select to authenticated
using(user_id=(select auth.uid()) or (select private.is_approved_member(class_id)));
drop policy if exists "Students request their own membership" on public.class_memberships;
drop policy if exists "Request or create membership" on public.class_memberships;
drop policy if exists "Moderators update other memberships" on public.class_memberships;
create policy "Moderators update other memberships" on public.class_memberships for update to authenticated
using((select private.is_class_moderator(class_id)) and user_id<>(select auth.uid()))
with check((select private.is_class_moderator(class_id)) and user_id<>(select auth.uid()));
drop policy if exists "Moderators delete eligible memberships" on public.class_memberships;
create policy "Moderators delete eligible memberships" on public.class_memberships for delete to authenticated
using((select private.is_class_moderator(class_id)) and user_id<>(select auth.uid())
  and role<>'Founder' and ((select private.is_primary_class_rep(class_id)) or role='Student'));

drop policy if exists "Members read their classes" on public.classes;
create policy "Members read their classes" on public.classes for select to authenticated
using((select private.is_class_member(id)));
drop policy if exists "Moderators update their classes" on public.classes;
create policy "Moderators update their classes" on public.classes for update to authenticated
using((select private.is_class_moderator(id))) with check((select private.is_class_moderator(id)));

drop policy if exists "Users read permitted profiles" on public.profiles;
create policy "Users read permitted profiles" on public.profiles for select to authenticated
using((select private.can_read_profile(id)));

drop policy if exists "Approved members read deadlines" on public.deadlines;
create policy "Approved members read deadlines" on public.deadlines for select to authenticated
using((select private.is_approved_member(class_id)));
drop policy if exists "Moderators insert deadlines" on public.deadlines;
create policy "Moderators insert deadlines" on public.deadlines for insert to authenticated
with check((select private.is_class_moderator(class_id)));
drop policy if exists "Moderators delete deadlines" on public.deadlines;
create policy "Moderators delete deadlines" on public.deadlines for delete to authenticated
using((select private.is_class_moderator(class_id)));

drop policy if exists "Approved members read discussions" on public.discussions;
create policy "Approved members read discussions" on public.discussions for select to authenticated
using((select private.is_approved_member(class_id)));
drop policy if exists "Approved members create discussions" on public.discussions;
create policy "Approved members create discussions" on public.discussions for insert to authenticated
with check((select private.is_approved_member(class_id)));
drop policy if exists "Moderators delete discussions" on public.discussions;
create policy "Moderators delete discussions" on public.discussions for delete to authenticated
using((select private.is_class_moderator(class_id)));

drop policy if exists "Approved members read replies" on public.discussion_replies;
create policy "Approved members read replies" on public.discussion_replies for select to authenticated
using((select private.is_approved_member(class_id)));
drop policy if exists "Approved members create replies" on public.discussion_replies;
create policy "Approved members create replies" on public.discussion_replies for insert to authenticated
with check((select private.is_approved_member(class_id)));

drop policy if exists "Approved members read resources" on public.resources;
create policy "Approved members read resources" on public.resources for select to authenticated
using((select private.is_approved_member(class_id)));
drop policy if exists "Approved members upload resources" on public.resources;
create policy "Approved members upload resources" on public.resources for insert to authenticated
with check((select private.is_approved_member(class_id)));
drop policy if exists "Moderators delete resources" on public.resources;
create policy "Moderators delete resources" on public.resources for delete to authenticated
using((select private.is_class_moderator(class_id)));

drop policy if exists "Users can view announcement_views" on public.announcement_views;
drop policy if exists "Users can insert own announcement_views" on public.announcement_views;
drop policy if exists "Users can update own announcement_views" on public.announcement_views;
create policy "Users can view permitted announcement_views" on public.announcement_views for select to authenticated
using(user_id=(select auth.uid()) and exists(select 1 from public.announcements a
  where a.id=announcement_views.announcement_id and (select private.is_approved_member(a.class_id))));
create policy "Users can insert own announcement_views" on public.announcement_views for insert to authenticated
with check(user_id=(select auth.uid()) and exists(select 1 from public.announcements a
  where a.id=announcement_views.announcement_id and (select private.is_approved_member(a.class_id))));
create policy "Users can update own announcement_views" on public.announcement_views for update to authenticated
using(user_id=(select auth.uid()) and exists(select 1 from public.announcements a
  where a.id=announcement_views.announcement_id and (select private.is_approved_member(a.class_id))))
with check(user_id=(select auth.uid()) and exists(select 1 from public.announcements a
  where a.id=announcement_views.announcement_id and (select private.is_approved_member(a.class_id))));

drop policy if exists "Approved class members read files" on storage.objects;
create policy "Approved class members read files" on storage.objects for select to authenticated
using(bucket_id='synnex-vault' and (select private.is_approved_member(((storage.foldername(name))[1])::uuid)));
drop policy if exists "Approved class members upload within quota" on storage.objects;
create policy "Approved class members upload within quota" on storage.objects for insert to authenticated
with check(bucket_id='synnex-vault' and (select private.can_upload_class_file(
  ((storage.foldername(name))[1])::uuid,coalesce((metadata->>'size')::bigint,0))));
drop policy if exists "Moderators delete files" on storage.objects;
create policy "Moderators delete files" on storage.objects for delete to authenticated
using(bucket_id='synnex-vault' and (select private.is_class_moderator(((storage.foldername(name))[1])::uuid)));

revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.is_approved_member(uuid) to authenticated;
grant execute on function private.is_class_moderator(uuid) to authenticated;
grant execute on function private.is_primary_class_rep(uuid) to authenticated;
grant execute on function private.is_class_member(uuid) to authenticated;
grant execute on function private.can_read_profile(uuid) to authenticated;
grant execute on function private.request_class_membership(text) to authenticated;
grant execute on function private.create_class_as_rep(text,text,text,text) to authenticated;
grant execute on function private.can_upload_class_file(uuid,bigint) to authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
grant execute on function public.request_class_membership(text) to authenticated;
grant execute on function public.create_class_as_rep(text,text,text,text) to authenticated;

revoke all on all tables in schema public from anon;
revoke references,trigger,truncate on all tables in schema public from authenticated;
grant select,insert,update,delete on all tables in schema public to authenticated;
revoke all on all sequences in schema public from anon,authenticated;
alter default privileges for role postgres in schema public revoke all on tables from anon,authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from public,anon,authenticated;
alter default privileges for role postgres in schema private revoke execute on functions from public,anon,authenticated;

alter table public.announcement_views enable row level security;
alter table public.announcements enable row level security;
alter table public.class_memberships enable row level security;
alter table public.classes enable row level security;
alter table public.deadlines enable row level security;
alter table public.departments enable row level security;
alter table public.discussion_replies enable row level security;
alter table public.discussions enable row level security;
alter table public.institutions enable row level security;
alter table public.profiles enable row level security;
alter table public.resources enable row level security;
commit;
