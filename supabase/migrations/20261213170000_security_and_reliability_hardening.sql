-- SYNNEX security and reliability hardening.
-- Deploy the matching frontend RPC integration before applying this migration.

begin;

create or replace function public.is_approved_member(target_class uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.class_memberships
    where user_id = (select auth.uid())
      and class_id = target_class and status = 'approved'
  );
$$;

create or replace function public.is_class_moderator(target_class uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.class_memberships
    where class_id = target_class and user_id = (select auth.uid())
      and status = 'approved'
      and role in ('Founder', 'Class Representative', 'Assistant Class Representative')
  );
$$;

create or replace function public.is_primary_class_rep(target_class uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.class_memberships
    where class_id = target_class and user_id = (select auth.uid())
      and status = 'approved' and role in ('Founder', 'Class Representative')
  );
$$;

create or replace function public.is_class_member(target_class uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.class_memberships
    where class_id = target_class and user_id = (select auth.uid())
  );
$$;

create or replace function public.can_read_profile(target_user uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select target_user = (select auth.uid())
    or exists (
      select 1
      from public.class_memberships target_membership
      join public.class_memberships viewer_membership
        on viewer_membership.class_id = target_membership.class_id
      where target_membership.user_id = target_user
        and viewer_membership.user_id = (select auth.uid())
        and viewer_membership.status = 'approved'
        and (
          target_membership.status = 'approved'
          or public.is_class_moderator(target_membership.class_id)
        )
    );
$$;

-- An invite code is redeemed server-side; the class directory is not public
-- to every authenticated account.
create or replace function public.request_class_membership(p_invite_code text)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  caller_id uuid := auth.uid();
  matched_class public.classes%rowtype;
  new_membership_id uuid;
begin
  if caller_id is null then
    raise exception 'You must be signed in to request class access.';
  end if;
  if p_invite_code is null or length(trim(p_invite_code)) < 1
     or length(trim(p_invite_code)) > 64 then
    raise exception 'Enter a valid class invite code.';
  end if;

  select * into matched_class
  from public.classes
  where upper(invite_code) = upper(trim(p_invite_code));

  if not found then
    raise exception 'Invalid class invite code.';
  end if;

  insert into public.class_memberships (user_id, class_id, role, status)
  values (caller_id, matched_class.id, 'Student', 'pending')
  on conflict (user_id, class_id) do nothing
  returning id into new_membership_id;

  if new_membership_id is null then
    raise exception 'You already have an active or pending request for this class.'
      using errcode = '23505';
  end if;

  return jsonb_build_object(
    'class_id', matched_class.id,
    'class_name', matched_class.name,
    'status', 'pending'
  );
end;
$$;

-- Class, department, institution, initial membership and welcome post are
-- created atomically. The caller cannot choose a privileged role or status.
create or replace function public.create_class_as_rep(
  p_institution_name text,
  p_department_name text,
  p_class_name text,
  p_invite_code text
)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  caller_id uuid := auth.uid();
  caller_name text;
  institution_row public.institutions%rowtype;
  department_row public.departments%rowtype;
  class_row public.classes%rowtype;
begin
  if caller_id is null then
    raise exception 'You must be signed in to create a class.';
  end if;
  if coalesce(length(trim(p_institution_name)), 0) not between 2 and 120
     or coalesce(length(trim(p_department_name)), 0) not between 2 and 120
     or coalesce(length(trim(p_class_name)), 0) not between 2 and 120
     or coalesce(length(trim(p_invite_code)), 0) not between 3 and 32
     or upper(trim(p_invite_code)) !~ '^[A-Z0-9_-]+$' then
    raise exception 'Complete all class details. Invite codes must be 3-32 letters, numbers, hyphens or underscores.';
  end if;

  select * into institution_row
  from public.institutions
  where lower(name) = lower(trim(p_institution_name))
  limit 1;
  if not found then
    insert into public.institutions(name)
    values (trim(p_institution_name))
    on conflict (name) do update set name = excluded.name
    returning * into institution_row;
  end if;

  select * into department_row
  from public.departments
  where institution_id = institution_row.id
    and lower(name) = lower(trim(p_department_name))
  limit 1;
  if not found then
    insert into public.departments(institution_id, name)
    values (institution_row.id, trim(p_department_name))
    on conflict (institution_id, name) do update set name = excluded.name
    returning * into department_row;
  end if;

  insert into public.classes(department_id, name, invite_code)
  values (department_row.id, trim(p_class_name), upper(trim(p_invite_code)))
  returning * into class_row;

  select coalesce(
    (select full_name from public.profiles where id = caller_id),
    'Class Representative'
  ) into caller_name;

  insert into public.class_memberships(user_id, class_id, role, status)
  values (caller_id, class_row.id, 'Class Representative', 'approved');

  insert into public.announcements(class_id, title, body, author_name, tag)
  values (
    class_row.id,
    'Welcome to ' || class_row.name,
    institution_row.name || ' → ' || department_row.name || ' → ' || class_row.name
      || '. Share invite code ' || class_row.invite_code || ' with your classmates.',
    caller_name || ' (Class Representative)',
    'Pinned'
  );

  return jsonb_build_object(
    'class_id', class_row.id,
    'class_name', class_row.name,
    'invite_code', class_row.invite_code,
    'institution_name', institution_row.name,
    'department_name', department_row.name
  );
end;
$$;

-- Prevent changing the owner/class of a membership or self-promoting.
-- Assistants may approve students; only primary reps may change roles.
create or replace function public.guard_class_membership_updates()
returns trigger language plpgsql security invoker
set search_path = public, pg_temp
as $$
begin
  if new.user_id is distinct from old.user_id
     or new.class_id is distinct from old.class_id then
    raise exception 'A membership cannot be transferred between users or classes.';
  end if;
  if old.user_id = (select auth.uid())
     and new.role is distinct from old.role then
    raise exception 'You cannot change your own class role.';
  end if;
  if new.role = 'Founder' and old.role <> 'Founder' then
    raise exception 'Founder status is reserved and cannot be assigned from the client.';
  end if;
  if new.role is distinct from old.role
     and not public.is_primary_class_rep(old.class_id) then
    raise exception 'Only the primary Class Representative can change member roles.';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_class_membership_updates on public.class_memberships;
create trigger guard_class_membership_updates
before update on public.class_memberships
for each row execute function public.guard_class_membership_updates();

-- Enforce the 1 GiB class quota against actual Storage object sizes, not the
-- client-supplied resources.size_mb value. Advisory locking prevents races.
create or replace function public.can_upload_class_file(target_class uuid, target_size bigint)
returns boolean language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  current_bytes bigint;
  class_limit constant bigint := 1073741824;
begin
  if target_class is null or target_size is null or target_size <= 0
     or target_size > class_limit
     or not public.is_approved_member(target_class) then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(target_class::text, 0));

  select coalesce(sum((metadata->>'size')::bigint), 0)
    into current_bytes
  from storage.objects
  where bucket_id = 'synnex-vault'
    and (storage.foldername(name))[1] = target_class::text;

  return current_bytes + target_size <= class_limit;
end;
$$;

create or replace function public.sync_resource_file_size()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  actual_size bigint;
begin
  if new.file_path is null
     or split_part(new.file_path, '/', 1) <> new.class_id::text then
    raise exception 'Resource file must be stored inside its class folder.';
  end if;

  select (metadata->>'size')::bigint into actual_size
  from storage.objects
  where bucket_id = 'synnex-vault' and name = new.file_path;

  if actual_size is null or actual_size <= 0 then
    raise exception 'The uploaded file could not be verified in class storage.';
  end if;

  new.size_mb := round(actual_size::numeric / 1048576, 2);
  return new;
end;
$$;

drop trigger if exists sync_resource_file_size on public.resources;
create trigger sync_resource_file_size
before insert or update of class_id, file_path, size_mb on public.resources
for each row execute function public.sync_resource_file_size();

-- Replace overly broad membership and class write policies.
drop policy if exists "Request or create membership" on public.class_memberships;
create policy "Students request their own membership"
on public.class_memberships for insert to authenticated
with check (
  user_id = (select auth.uid())
  and role = 'Student'
  and status = 'pending'
);

drop policy if exists "Moderators update memberships" on public.class_memberships;
create policy "Moderators update other memberships"
on public.class_memberships for update to authenticated
using (
  (select public.is_class_moderator(class_id))
  and user_id <> (select auth.uid())
)
with check (
  (select public.is_class_moderator(class_id))
  and user_id <> (select auth.uid())
);

drop policy if exists "Moderators delete memberships" on public.class_memberships;
create policy "Moderators delete eligible memberships"
on public.class_memberships for delete to authenticated
using (
  (select public.is_class_moderator(class_id))
  and user_id <> (select auth.uid())
  and role <> 'Founder'
  and (
    (select public.is_primary_class_rep(class_id))
    or role = 'Student'
  )
);

drop policy if exists "Authenticated insert classes" on public.classes;
drop policy if exists "Authenticated read classes" on public.classes;
create policy "Members read their classes"
on public.classes for select to authenticated
using ((select public.is_class_member(id)));

drop policy if exists "Moderators update classes" on public.classes;
create policy "Moderators update their classes"
on public.classes for update to authenticated
using ((select public.is_class_moderator(id)))
with check ((select public.is_class_moderator(id)));

drop policy if exists "Authenticated insert institutions" on public.institutions;
drop policy if exists "Authenticated update institutions" on public.institutions;
drop policy if exists "Authenticated insert departments" on public.departments;
drop policy if exists "Authenticated update departments" on public.departments;

-- Keep profiles private to the owner and members of a shared approved class.
drop policy if exists "Authenticated read profiles" on public.profiles;
drop policy if exists "Users manage own profile" on public.profiles;
create policy "Users read permitted profiles"
on public.profiles for select to authenticated
using ((select public.can_read_profile(id)));

create policy "Users insert own profile"
on public.profiles for insert to authenticated
with check (id = (select auth.uid()));

create policy "Users update own profile"
on public.profiles for update to authenticated
using (id = (select auth.uid()))
with check (id = (select auth.uid()));

create policy "Users delete own profile"
on public.profiles for delete to authenticated
using (id = (select auth.uid()));

-- Apply real class-folder quota to Storage uploads.
drop policy if exists "Approved class members upload files" on storage.objects;
create policy "Approved class members upload within quota"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'synnex-vault'
  and public.can_upload_class_file(
    ((storage.foldername(name))[1])::uuid,
    coalesce((metadata->>'size')::bigint, 0)
  )
);

-- Remove public/anonymous direct access to privileged helper/RPC functions.
revoke all on function public.is_approved_member(uuid) from public, anon;
revoke all on function public.is_class_moderator(uuid) from public, anon;
revoke all on function public.is_primary_class_rep(uuid) from public, anon;
revoke all on function public.is_class_member(uuid) from public, anon;
revoke all on function public.can_read_profile(uuid) from public, anon;
revoke all on function public.request_class_membership(text) from public, anon;
revoke all on function public.create_class_as_rep(text, text, text, text) from public, anon;
revoke all on function public.can_upload_class_file(uuid, bigint) from public, anon;
revoke all on function public.guard_class_membership_updates() from public, anon;
revoke all on function public.sync_resource_file_size() from public, anon;

grant execute on function public.is_approved_member(uuid) to authenticated;
grant execute on function public.is_class_moderator(uuid) to authenticated;
grant execute on function public.is_primary_class_rep(uuid) to authenticated;
grant execute on function public.is_class_member(uuid) to authenticated;
grant execute on function public.can_read_profile(uuid) to authenticated;
grant execute on function public.request_class_membership(text) to authenticated;
grant execute on function public.create_class_as_rep(text, text, text, text) to authenticated;
grant execute on function public.can_upload_class_file(uuid, bigint) to authenticated;

-- Add indexes for all foreign keys flagged by the database advisor.
create index if not exists idx_announcement_views_user_id on public.announcement_views(user_id);
create index if not exists idx_class_memberships_class_id on public.class_memberships(class_id);
create index if not exists idx_classes_department_id on public.classes(department_id);
create index if not exists idx_deadlines_class_id on public.deadlines(class_id);
create index if not exists idx_discussion_replies_class_id on public.discussion_replies(class_id);
create index if not exists idx_discussion_replies_discussion_id on public.discussion_replies(discussion_id);
create index if not exists idx_discussions_class_id on public.discussions(class_id);
create index if not exists idx_resources_class_id on public.resources(class_id);

commit;
