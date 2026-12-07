-- =====================================================================
-- PADRONIZAÇÃO DAS SUBSEDES — Portal BI GERAR
-- Cria a tabela public.subsede_mapa com a lista oficial.
-- Pode rodar de novo sem problema: ela só atualiza os nomes.
--
--   nome_original  = como o nome aparece nas bases
--   subsede        = nome padrão mostrado no portal
--   regional_meta  = grupo usado para comparar com as metas
-- =====================================================================

create table if not exists public.subsede_mapa (
  nome_original text primary key,
  subsede       text not null,
  regional_meta text not null
);

insert into public.subsede_mapa (nome_original, subsede, regional_meta) values
  ('Ambiente Digital',     'EAD Global',           'EAD Global'),
  ('EAD - SÃO PAULO',      'EAD Global',           'EAD Global'),
  ('EAD GLOBAL Estados',   'EAD Global',           'EAD Global'),
  ('Blumenau',             'Blumenau',             'Blumenau'),
  ('Campos Gerais',        'Campos Gerais',        'Campos Gerais'),
  ('Ponta Grossa',         'Campos Gerais',        'Campos Gerais'),
  ('Cascavel',             'Cascavel',             'Oeste do Paraná'),
  ('Foz do Iguaçu',        'Foz do Iguaçu',        'Oeste do Paraná'),
  ('Oeste do Paraná',      'Oeste do Paraná',      'Oeste do Paraná'),
  ('Chapecó',              'Chapecó',              'Chapecó'),
  ('Curitiba',             'Curitiba',             'Curitiba'),
  ('Polos Curitiba',       'Polos Curitiba',       'Curitiba'),
  ('Florianópolis',        'Grande Florianópolis', 'Grande Florianópolis'),
  ('Grande Florianópolis', 'Grande Florianópolis', 'Grande Florianópolis'),
  ('Grande Floripa',       'Grande Florianópolis', 'Grande Florianópolis'),
  ('Guarapuava',           'Guarapuava',           'Guarapuava'),
  ('Guarapuva',            'Guarapuava',           'Guarapuava'),
  ('Itajaí',               'Foz do Itajaí',        'Joinville e Itajaí'),
  ('Foz do Itajaí',        'Foz do Itajaí',        'Joinville e Itajaí'),
  ('Joinville',            'Joinville',            'Joinville e Itajaí'),
  ('Joinville e Itajai',   'Joinville e Itajaí',   'Joinville e Itajaí'),
  ('Joinville+Itajaí',     'Joinville e Itajaí',   'Joinville e Itajaí'),
  ('Londrina',             'Londrina',             'Londrina'),
  ('Maringá',              'Maringá',              'Maringá')
on conflict (nome_original) do update
  set subsede = excluded.subsede,
      regional_meta = excluded.regional_meta;

-- Cadeado: todo usuário logado lê; só admin altera.
alter table public.subsede_mapa enable row level security;

drop policy if exists "subsede_mapa_leitura" on public.subsede_mapa;
create policy "subsede_mapa_leitura" on public.subsede_mapa
  for select to authenticated using (true);

drop policy if exists "subsede_mapa_admin" on public.subsede_mapa;
create policy "subsede_mapa_admin" on public.subsede_mapa
  for all to authenticated
  using (public.is_portal_admin()) with check (public.is_portal_admin());

-- Função para usar depois nas regras de acesso (RLS) e no bot de leads.
create or replace function public.portal_subsede_padrao(nome text)
returns text language sql stable set search_path = public as $$
  select coalesce(
    (select m.subsede from public.subsede_mapa m
      where lower(m.nome_original) = lower(trim(nome)) limit 1),
    trim(nome));
$$;

-- Conferência: deve listar as 24 linhas.
select * from public.subsede_mapa order by regional_meta, subsede;
