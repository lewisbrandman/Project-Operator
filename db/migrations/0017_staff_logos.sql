-- Operator's own team: they see every brand (the global view). Set from
-- OPERATOR_STAFF_EMAILS when they sign in.
alter table users add column if not exists is_staff boolean not null default false;

-- A directory entry's own web domain and logo, for the logo beside its name.
alter table directory_suppliers add column if not exists domain text;
alter table directory_suppliers add column if not exists logo text;
alter table capital_sources add column if not exists domain text;
alter table capital_sources add column if not exists logo text;
