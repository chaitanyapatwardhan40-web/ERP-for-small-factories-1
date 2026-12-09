-- The database fence: row-level security as a second check under the application's own.
-- Work for one company runs in a transaction as the role kitwise_fenced with kitwise.org set to
-- that company's id (src/lib/db/fence.ts); every table with an org_id then shows and takes only
-- that company's rows. Everything else runs as the login role, which owns the tables and so is
-- not fenced. kitwise_fence_all() fences every table with an org_id; a later migration that adds
-- such a table calls it again.
CREATE OR REPLACE FUNCTION kitwise_org() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('kitwise.org', true), '')::uuid $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kitwise_fence_all() RETURNS void
  LANGUAGE plpgsql
  AS $$
DECLARE
  t record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kitwise_fenced') THEN
    BEGIN
      CREATE ROLE kitwise_fenced NOLOGIN;
    EXCEPTION WHEN insufficient_privilege OR duplicate_object THEN
      RAISE NOTICE 'kitwise_fenced not created: %', SQLERRM;
    END;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kitwise_fenced') THEN
    RETURN;
  END IF;
  BEGIN
    EXECUTE format('GRANT kitwise_fenced TO %I', current_user);
  EXCEPTION WHEN insufficient_privilege OR invalid_grant_operation THEN
    RAISE NOTICE 'kitwise_fenced not granted to %: %', current_user, SQLERRM;
  END;
  EXECUTE 'GRANT USAGE ON SCHEMA public TO kitwise_fenced';
  FOR t IN
    SELECT c.relname AS name, EXISTS (
      SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
    ) AS scoped
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
  LOOP
    IF t.scoped THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO kitwise_fenced', t.name);
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t.name);
      EXECUTE format('DROP POLICY IF EXISTS kitwise_fence ON %I', t.name);
      EXECUTE format('CREATE POLICY kitwise_fence ON %I TO kitwise_fenced USING (org_id = kitwise_org()) WITH CHECK (org_id = kitwise_org())', t.name);
    ELSIF t.name = 'orgs' THEN
      EXECUTE 'GRANT SELECT, UPDATE ON orgs TO kitwise_fenced';
      EXECUTE 'ALTER TABLE orgs ENABLE ROW LEVEL SECURITY';
      EXECUTE 'DROP POLICY IF EXISTS kitwise_fence ON orgs';
      EXECUTE 'CREATE POLICY kitwise_fence ON orgs TO kitwise_fenced USING (id = kitwise_org()) WITH CHECK (id = kitwise_org())';
    END IF;
  END LOOP;
END;
$$;
--> statement-breakpoint
SELECT kitwise_fence_all();
