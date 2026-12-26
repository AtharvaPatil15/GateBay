#!/bin/sh
# Proves a backup can be restored, without touching the live database: dump, load into a scratch database,
# compare, drop the scratch. Usage: sh deploy/scripts/restore-drill.sh
set -eu
. deploy/scripts/lib.sh
file="$(sh deploy/scripts/backup.sh)"
scratch=gatebay_restore_drill
db dropdb -U postgres --if-exists --force "$scratch"
db createdb -U postgres "$scratch"
db pg_restore -U postgres -d "$scratch" --exit-on-error < "$file"
sql="SELECT 'tables', count(*)::text FROM pg_tables WHERE schemaname='public'
UNION ALL SELECT 'policies', count(*)::text FROM pg_policies
UNION ALL SELECT 'forced_rls', count(*)::text FROM pg_class WHERE relforcerowsecurity
UNION ALL SELECT 'definer_functions', count(*)::text FROM pg_proc WHERE prosecdef AND pronamespace='public'::regnamespace
UNION ALL SELECT 'table_grants', count(*)::text FROM information_schema.role_table_grants WHERE table_schema='public'
UNION ALL SELECT 'rows ' || table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
  FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'
ORDER BY 1"
live="$(db psql -U postgres -d gatebay -tAc "$sql")"
copy="$(db psql -U postgres -d "$scratch" -tAc "$sql")"
db dropdb -U postgres --force "$scratch"
echo "$copy"
if [ "$live" = "$copy" ]; then
  echo "DRILL PASSED: $file matches the live database"
else
  echo "DRILL DIFFERS (rows may have changed since the dump). Live:" >&2
  echo "$live" >&2
  exit 1
fi
