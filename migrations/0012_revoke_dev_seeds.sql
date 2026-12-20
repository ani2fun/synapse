-- NO GRANT BELONGS IN A MIGRATION. 0002, 0005 and 0011 gave the dev realm's two users a place on
-- each allowlist, and a migration runs everywhere: production granted the same two names. Sign-in
-- there goes through GitHub, where both names belong to somebody, so each row was a grant to a
-- stranger who had only to sign in.
--
-- Matched by the note the seeds wrote, so a grant an admin made on purpose survives, whatever the
-- name. Development gets the rows back from dev-tools/seed-dev-grants.
delete from submission_allowlist     where note = 'dev realm seed';
delete from content_editor_allowlist where note = 'dev realm seed';
delete from listen_allowlist         where note = 'dev realm seed';
