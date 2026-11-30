-- Optional: makes the "পরে মনে করান" notification button reliable even when the app is closed.
-- Supabase > SQL Editor > paste > Run. (Safe to run more than once.)
create or replace function public.snooze_push(
  p_endpoint text, p_rid text, p_title text, p_body text, p_tag text, p_minutes int default 10)
returns void language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
  select user_id into v_user from push_subscriptions where endpoint = p_endpoint limit 1;
  if v_user is null then raise exception 'unknown endpoint'; end if;
  insert into push_schedule (user_id, rid, fire_at, title, body, tag)
  values (v_user, left(p_rid, 80),
          now() + make_interval(mins => greatest(1, least(coalesce(p_minutes, 10), 120))),
          left(p_title, 200), left(p_body, 500), left(p_tag, 120))
  on conflict do nothing;
end $$;
revoke all on function public.snooze_push(text,text,text,text,text,int) from public;
grant execute on function public.snooze_push(text,text,text,text,text,int) to anon, authenticated;
