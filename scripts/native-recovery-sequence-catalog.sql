SELECT s.schemaname,s.sequencename,s.data_type,s.start_value,s.min_value,s.max_value,s.increment_by,s.cycle,s.cache_size,s.last_value,
 (SELECT coalesce(jsonb_agg(jsonb_build_array(tn.nspname,t.relname,a.attname,d.deptype) ORDER BY tn.nspname COLLATE "C",t.relname COLLATE "C",a.attname COLLATE "C",d.deptype),'[]'::jsonb)
 FROM pg_class c JOIN pg_namespace sn ON sn.oid=c.relnamespace
 JOIN pg_depend d ON d.classid='pg_class'::regclass AND d.objid=c.oid AND d.objsubid=0 AND d.refclassid='pg_class'::regclass AND d.refobjsubid>0 AND d.deptype IN ('a','i')
 JOIN pg_class t ON t.oid=d.refobjid JOIN pg_namespace tn ON tn.oid=t.relnamespace
 JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=d.refobjsubid
 WHERE c.relkind='S' AND sn.nspname=s.schemaname AND c.relname=s.sequencename) AS owned_by
 FROM pg_sequences s WHERE s.schemaname='public'
