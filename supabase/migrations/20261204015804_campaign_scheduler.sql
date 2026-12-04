create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.tick_campaigns() returns void
language plpgsql security definer set search_path = public, extensions as $$
declare k text;
begin
  -- só chama a função se houver campanha agendada vencida ou em andamento
  if not exists (select 1 from campaigns where (status = 'scheduled' and scheduled_at <= now()) or status = 'running') then
    return;
  end if;
  select value into k from internal_settings where key = 'cron_key';
  perform net.http_post(
    url := 'https://utkdcbtjmkedpucjnbuz.supabase.co/functions/v1/campaign-run',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', k),
    body := '{}'::jsonb
  );
end $$;
revoke execute on function public.tick_campaigns() from public, anon, authenticated;

select cron.unschedule('mm-crm-campaigns') where exists (select 1 from cron.job where jobname = 'mm-crm-campaigns');
select cron.schedule('mm-crm-campaigns', '* * * * *', 'select public.tick_campaigns();');
