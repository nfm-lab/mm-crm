alter table public.bot_settings add column if not exists human_pause_minutes int not null default 0;
