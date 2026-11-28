-- Look up titles in the existing server-verified edition records. The partial
-- index covers these rows only, so search does not scan or duplicate the cache.
create or replace function public.novori_series_search_title(title text)
returns text language sql immutable strict parallel safe set search_path = pg_catalog
as $$
  select regexp_replace(
    btrim(regexp_replace(regexp_replace(lower(normalize(title, NFKD)),
      U&'[\0300-\036f]', '', 'g'), '[^a-z0-9]+', ' ', 'g')),
    ' book ([0-9]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) of .+$', '')
$$;

create index if not exists book_api_cache_resolved_series_title_idx
  on public.book_api_cache (public.novori_series_search_title(response_json #>> '{volumeInfo,title}'))
  where provider = 'hardcover_series' and request_key like 'resolved-edition:v1:%';

create or replace function public.novori_search_cached_series_editions(p_titles text[])
returns table(metadata jsonb) language sql stable set search_path = ''
as $$
  select c.response_json::jsonb
  from public.book_api_cache as c
  where cardinality(p_titles) between 1 and 6
    and c.provider = 'hardcover_series' and c.request_key like 'resolved-edition:v1:%'
    and c.stale_until > now()
    and public.novori_series_search_title(c.response_json #>> '{volumeInfo,title}') = any(p_titles)
  order by array_position(p_titles, public.novori_series_search_title(c.response_json #>> '{volumeInfo,title}')),
    c.fetched_at desc
  limit 24
$$;

revoke execute on function public.novori_search_cached_series_editions(text[]) from public, anon, authenticated;
grant execute on function public.novori_search_cached_series_editions(text[]) to service_role;
