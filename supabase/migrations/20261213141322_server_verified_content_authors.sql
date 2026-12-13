-- Enforce server-derived author labels for all class-authored content.
begin;
create or replace function private.sync_class_author_name()
returns trigger language plpgsql security invoker
set search_path = pg_catalog, public, private, auth, pg_temp
as $$
declare actor_id uuid:=auth.uid(); actor_name text; actor_role text;
begin
  if actor_id is null then raise exception 'An authenticated author is required.'; end if;
  select full_name into actor_name from public.profiles where id=actor_id;
  if actor_name is null or length(trim(actor_name))=0
    then raise exception 'A valid SYNNEX profile is required to publish.'; end if;
  if tg_table_name='announcements' then
    select role into actor_role from public.class_memberships
      where user_id=actor_id and class_id=new.class_id and status='approved'
        and role in ('Founder','Class Representative','Assistant Class Representative');
    if actor_role is null then raise exception 'Only an approved class moderator can publish announcements.'; end if;
    new.author_name:=actor_name||' ('||actor_role||')';
  else
    if not private.is_approved_member(new.class_id)
      then raise exception 'Only approved class members can publish discussions and replies.'; end if;
    new.author_name:=actor_name;
  end if;
  return new;
end;
$$;
drop trigger if exists sync_announcement_author_name on public.announcements;
create trigger sync_announcement_author_name before insert on public.announcements
for each row execute function private.sync_class_author_name();
drop trigger if exists sync_discussion_author_name on public.discussions;
create trigger sync_discussion_author_name before insert on public.discussions
for each row execute function private.sync_class_author_name();
drop trigger if exists sync_discussion_reply_author_name on public.discussion_replies;
create trigger sync_discussion_reply_author_name before insert on public.discussion_replies
for each row execute function private.sync_class_author_name();

create or replace function private.sync_resource_file_size()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public, storage, auth, pg_temp
as $$
declare actual_size bigint; actor_name text; actor_role text;
begin
  if new.file_path is null or split_part(new.file_path,'/',1)<>new.class_id::text
    then raise exception 'Resource file must be stored inside its class folder.'; end if;
  select (metadata->>'size')::bigint into actual_size from storage.objects
    where bucket_id='synnex-vault' and name=new.file_path;
  if actual_size is null or actual_size<=0
    then raise exception 'The uploaded file could not be verified in class storage.'; end if;
  select p.full_name,cm.role into actor_name,actor_role
    from public.profiles p join public.class_memberships cm on cm.user_id=p.id
    where p.id=auth.uid() and cm.class_id=new.class_id and cm.status='approved';
  if actor_name is null or actor_role is null
    then raise exception 'An approved class member profile is required to upload resources.'; end if;
  new.size_mb:=round(actual_size::numeric/1048576,2);
  new.uploaded_by:=actor_name||' ('||actor_role||')';
  return new;
end;
$$;
revoke all on function private.sync_class_author_name() from public,anon,authenticated;
revoke all on function private.sync_resource_file_size() from public,anon,authenticated;
commit;
