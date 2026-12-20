-- One customer per person. A person can hold several customer records (a
-- second store, a second record made at the till, a guest checkout), often
-- under differently spelled names. Records are matched on keys made from their
-- email and phone with the brand's salt; the email and phone themselves are
-- never stored. Orders point at their person, and every customer figure
-- counts people.

alter table brands add column if not exists identity_salt text not null
  default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

create table if not exists customer_identities (
  brand_id     uuid not null references brands(id) on delete cascade,
  customer_ref text not null,          -- a shop's customer id, another system's id, or 'email:<key>' for a guest checkout
  source       text not null default 'shopify',
  email_key    text,                   -- HMAC of the normalised email with the brand's salt
  phone_key    text,                   -- HMAC of the phone in international form
  person_ref   text,                   -- the person: one of their records' customer_ref
  updated_at   timestamptz not null default now(),
  primary key (brand_id, customer_ref)
);
create index if not exists customer_identities_email_idx on customer_identities (brand_id, email_key) where email_key is not null;
create index if not exists customer_identities_phone_idx on customer_identities (brand_id, phone_key) where phone_key is not null;
create index if not exists customer_identities_person_idx on customer_identities (brand_id, person_ref);

alter table orders add column if not exists person_ref text;
update orders set person_ref = customer_ref where customer_ref is not null and person_ref is null;
create index if not exists orders_brand_person_idx on orders (brand_id, person_ref, created_at) where person_ref is not null;

-- A new or re-pointed order takes its record's person at once; the nightly
-- grouping re-points orders when records join.
create or replace function orders_set_person() returns trigger language plpgsql as $$
begin
  if new.customer_ref is null then
    new.person_ref := null;
  elsif tg_op = 'INSERT' or new.customer_ref is distinct from old.customer_ref then
    new.person_ref := coalesce(
      (select ci.person_ref from customer_identities ci where ci.brand_id = new.brand_id and ci.customer_ref = new.customer_ref),
      new.customer_ref);
  end if;
  return new;
end $$;

drop trigger if exists orders_person on orders;
create trigger orders_person before insert or update of customer_ref on orders
  for each row execute function orders_set_person();
