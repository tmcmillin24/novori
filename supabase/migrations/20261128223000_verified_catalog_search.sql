-- Search verified editions by their published title or its unqualified form.
-- Use a new expression so previously deployed indexes keep their semantics.
create or replace function public.novori_catalog_title_alias(title text)
returns text language sql immutable strict parallel safe set search_path = pg_catalog
as $$
  select regexp_replace(
    btrim(regexp_replace(regexp_replace(lower(normalize(regexp_replace(title, '\s+\([^()]+\)\s*$', ''), NFKD)),
      U&'[\0300-\036f]', '', 'g'), '[^a-z0-9]+', ' ', 'g')),
    ' book ([0-9]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) of .+$', '')
$$;

create index if not exists book_api_cache_resolved_edition_title_alias_idx
  on public.book_api_cache (public.novori_catalog_title_alias(response_json #>> '{volumeInfo,title}'))
  where (provider = 'hardcover_series' and request_key like 'resolved-edition:v1:%')
     or (provider = 'isbndb' and request_key like 'book:v2:%');

create index if not exists book_editions_verified_title_alias_idx
  on public.book_editions (public.novori_catalog_title_alias(metadata #>> '{volumeInfo,title}'))
  where provider in ('isbndb', 'google_books') and detail_complete is true and isbn_13 is not null;

create or replace function public.novori_search_verified_catalog_editions(p_titles text[])
returns table(metadata jsonb) language sql stable set search_path = ''
as $$
  select editions.metadata from (
    select c.response_json::jsonb as metadata, case when c.provider = 'hardcover_series' then 0 else 1 end as priority,
      public.novori_catalog_title_alias(c.response_json #>> '{volumeInfo,title}') as title_key
    from public.book_api_cache as c
    where ((c.provider = 'hardcover_series' and c.request_key like 'resolved-edition:v1:%')
        or (c.provider = 'isbndb' and c.request_key like 'book:v2:%'))
      and c.stale_until > now()
      and public.novori_catalog_title_alias(c.response_json #>> '{volumeInfo,title}') = any(p_titles)
    union all
    select e.metadata::jsonb || jsonb_build_object('id', e.provider_book_id), case when e.provider = 'isbndb' then 2 else 3 end,
      public.novori_catalog_title_alias(e.metadata #>> '{volumeInfo,title}')
    from public.book_editions as e
    where e.provider in ('isbndb', 'google_books') and e.detail_complete is true and e.isbn_13 is not null
      and public.novori_catalog_title_alias(e.metadata #>> '{volumeInfo,title}') = any(p_titles)
  ) as editions
  where cardinality(p_titles) between 1 and 6
  order by array_position(p_titles, editions.title_key), editions.priority, editions.metadata->>'id'
  limit 24
$$;

revoke execute on function public.novori_search_verified_catalog_editions(text[]) from public, anon, authenticated;
grant execute on function public.novori_search_verified_catalog_editions(text[]) to service_role;
