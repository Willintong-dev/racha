-- =============================================================================
-- Racha · Registro automático desde los SMS del banco
--
-- El atajo de iOS manda cada SMS del banco a la Edge Function `ingest-sms` con un token
-- personal. Aquí vive ese token (solo su hash SHA-256: el token en claro lo ve el usuario una vez).
--
--   · create_sms_token()   → (usuario con sesión) crea o rota su token y lo devuelve en claro.
--   · revoke_sms_token()   → (usuario con sesión) lo borra: el atajo deja de funcionar.
--   · sms_token_use(hash)  → (solo la Edge Function, con service_role) dice de quién es el token y
--                            cuenta los usos: máximo 30 SMS cada 10 minutos por usuario.
--
-- Los movimientos se guardan en user_docs con id `sms_<hash del SMS>`: el mismo SMS dos veces
-- no crea dos movimientos, y si el usuario borra uno, reenviarlo no lo revive.
--
-- Requiere 0001_sync.sql. Cómo aplicarla: pega este archivo completo en Supabase → SQL Editor → Run.
-- Se puede ejecutar varias veces sin romper nada (idempotente).
-- =============================================================================

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.sms_tokens (
  user_id      uuid        primary key references auth.users (id) on delete cascade,
  -- sha256(token) en hex. El token en claro nunca se guarda.
  token_hash   text        not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  -- Límite de uso: ventana de 10 minutos
  window_start timestamptz,
  window_count int         not null default 0
);

comment on table public.sms_tokens is 'Token personal del atajo de iOS que manda los SMS del banco a ingest-sms (solo el hash).';

alter table public.sms_tokens enable row level security;

-- Nadie toca la tabla directamente salvo para ver su propio estado (sin el hash)
revoke all on public.sms_tokens from anon, authenticated;
grant select (user_id, created_at, last_used_at) on public.sms_tokens to authenticated;

drop policy if exists "sms_tokens: ver el mío" on public.sms_tokens;
create policy "sms_tokens: ver el mío" on public.sms_tokens
  for select to authenticated
  using (user_id = (select auth.uid()));

-- -----------------------------------------------------------------------------
-- Crear / rotar el token (el anterior deja de servir)
-- -----------------------------------------------------------------------------
create or replace function public.create_sms_token()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  tok text;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  tok := 'rch_' || encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.sms_tokens (user_id, token_hash)
  values (uid, encode(extensions.digest(tok, 'sha256'), 'hex'))
  on conflict (user_id) do update
    set token_hash = excluded.token_hash,
        created_at = now(),
        last_used_at = null,
        window_start = null,
        window_count = 0;
  return tok;
end;
$$;

revoke all on function public.create_sms_token() from public, anon;
grant execute on function public.create_sms_token() to authenticated;

-- -----------------------------------------------------------------------------
-- Borrar el token
-- -----------------------------------------------------------------------------
create or replace function public.revoke_sms_token()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.sms_tokens where user_id = auth.uid();
$$;

revoke all on function public.revoke_sms_token() from public, anon;
grant execute on function public.revoke_sms_token() to authenticated;

-- -----------------------------------------------------------------------------
-- Usar el token (solo la Edge Function). null = token desconocido.
-- -----------------------------------------------------------------------------
create or replace function public.sms_token_use(p_hash text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid;
  cnt int;
begin
  update public.sms_tokens t
  set last_used_at = now(),
      window_start = case when t.window_start is null or t.window_start < now() - interval '10 minutes' then now() else t.window_start end,
      window_count = case when t.window_start is null or t.window_start < now() - interval '10 minutes' then 1 else t.window_count + 1 end
  where t.token_hash = p_hash
  returning t.user_id, t.window_count into uid, cnt;

  if uid is null then
    return null;
  end if;
  if cnt > 30 then
    raise exception 'sms_rate_limited: máximo 30 SMS cada 10 minutos' using errcode = 'P0001';
  end if;
  return uid;
end;
$$;

revoke all on function public.sms_token_use(text) from public, anon, authenticated;
grant execute on function public.sms_token_use(text) to service_role;
